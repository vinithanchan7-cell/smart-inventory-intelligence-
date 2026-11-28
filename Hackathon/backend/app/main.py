from __future__ import annotations

import json
import os
from statistics import mean
from contextlib import asynccontextmanager
from datetime import datetime, timedelta
from time import perf_counter
from typing import Dict, List, Optional
from uuid import uuid4
from dotenv import load_dotenv
from fastapi import Depends, FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.orm import Session

from .database import Base, SessionLocal, engine, get_db
from .engines.ai_agent import generate_role_briefing, run_ai_agent
from .engines.core import PRIORITY_MAP, compute_material_health, compute_time_aware_availability
from .engines.event_engine import process_event, sync_system_alerts
from .engines.po_engine import create_po_draft, generate_po_recommendations, transition_po_approval
from .engines.recalc import (
    build_snapshot_from_db,
    compute_supplier_metrics,
    compute_warehouse_transfers,
    get_system_config,
    recalculate_system,
    reset_allocations,
)
from .engines.simulator_engine import run_coplan_preview, run_what_if_simulation
from .models import (
    Alert,
    AgentInteraction,
    AuditLog,
    BOMItem,
    CustomerOrder,
    IncomingShipment,
    InventoryEvent,
    Material,
    OrderAllocation,
    Product,
    PurchaseOrder,
    StockMovement,
    Supplier,
    SupplierDeliveryHistory,
    SystemConfig,
    WarehouseStock,
)
from .schemas import (
    AgentChatRequest,
    AgentFeedbackRequest,
    AlertActionRequest,
    CoplanDecisionRequest,
    CoplanPreviewRequest,
    ConfigUpdateRequest,
    EventIngestRequest,
    MaterialAdjustRequest,
    MaterialCreate,
    MaterialUpdate,
    OrderCreate,
    OrderUpdate,
    POApprovalRequest,
    POCreateRequest,
    POUpdateRequest,
    ProductCreate,
    ProductUpdate,
    SimulationRequest,
    WarehouseTransferRequest,
)
from .seed import seed_database
from .time_utils import utcnow_naive

load_dotenv()


def _feed_health_status(
    configured_status: str,
    last_update: Optional[datetime],
    stale_threshold_minutes: int,
    now: Optional[datetime] = None,
) -> tuple[str, int]:
    stale_minutes = int(((now or utcnow_naive()) - last_update).total_seconds() // 60) if last_update else 0
    effective_status = configured_status
    if effective_status == "HEALTHY" and stale_minutes > stale_threshold_minutes:
        effective_status = "DEGRADED"
    return effective_status, stale_minutes


@asynccontextmanager
async def lifespan(app: FastAPI):
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        seed_database(db, force=False)
    finally:
        db.close()
    yield


app = FastAPI(
    title="StockWise AI — Smart Inventory Intelligence API",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health_check():
    return {
        "status": "ok",
        "service": "StockWise AI",
        "llm_configured": bool(os.getenv("OPENAI_API_KEY") or os.getenv("GEMINI_API_KEY")),
    }


# ==============================================================================
# Executive Overview Dashboard
# ==============================================================================

@app.get("/api/dashboard")
def get_dashboard(role: str = "Production Planner", db: Session = Depends(get_db)):
    cfg, suppliers, shipments, materials, products, bom_items, orders = build_snapshot_from_db(db)
    active_orders = [
        o for o in db.query(CustomerOrder).all()
        if o.status not in ("CANCELLED", "COMPLETED")
    ]
    all_mats = db.query(Material).all()
    allocs = db.query(OrderAllocation).all()

    demand_map: Dict[str, float] = {}
    shortage_map: Dict[str, float] = {}
    for a in allocs:
        demand_map[a.material_id] = demand_map.get(a.material_id, 0.0) + a.required_qty
        shortage_map[a.material_id] = shortage_map.get(a.material_id, 0.0) + a.shortage_qty

    high_risk = sum(1 for o in active_orders if o.risk_level == "HIGH_RISK")
    watch_cnt = sum(1 for o in active_orders if o.risk_level == "WATCH")
    on_track = sum(1 for o in active_orders if o.risk_level == "ON_TRACK")

    mat_levels = []
    critical_mats = 0
    low_mats = 0
    healthy_mats = 0
    overstocked_mats = 0
    total_stock_value = 0.0

    for m in all_mats:
        ms = materials[m.id]
        dem = round(demand_map.get(m.id, 0.0), 1)
        health = compute_material_health(ms, dem)
        if health == "CRITICAL":
            critical_mats += 1
        elif health == "LOW_STOCK":
            low_mats += 1
        elif health == "OVERSTOCKED":
            overstocked_mats += 1
        else:
            healthy_mats += 1

        total_stock_value += m.on_hand * m.unit_cost
        mat_levels.append(
            {
                "material_id": m.id,
                "name": m.name,
                "on_hand": m.on_hand,
                "incoming": m.incoming,
                "allocated": m.allocated,
                "net_availability": round(m.on_hand + m.incoming - m.allocated, 1),
                "safety_stock": m.safety_stock,
                "demand": dem,
                "shortage": round(shortage_map.get(m.id, 0.0), 1),
                "unit": m.unit,
                "coverage_pct": round((m.on_hand + m.incoming - m.allocated) / dem * 100.0, 1) if dem > 0 else None,
                "health": health,
            }
        )

    pending_po_count = db.query(PurchaseOrder).filter(PurchaseOrder.status.in_(["DRAFT", "PENDING_APPROVAL"])).count()
    delayed_shipments = db.query(IncomingShipment).filter(IncomingShipment.status == "DELAYED").count()
    materials_with_available_stock = sum(1 for material in mat_levels if material["net_availability"] > 0)
    materials_with_shortages = sum(1 for material in mat_levels if material["shortage"] > 0)
    sup_metrics = compute_supplier_metrics(db)
    supplier_delivery_count = sum(metrics["total_deliveries"] for metrics in sup_metrics.values())
    supplier_on_time_count = sum(metrics["on_time_deliveries"] for metrics in sup_metrics.values())
    supplier_on_time_pct = (
        round(supplier_on_time_count / supplier_delivery_count * 100.0, 1)
        if supplier_delivery_count
        else None
    )

    # Feed health check (stale threshold)
    effective_feed_status, stale_minutes = _feed_health_status(
        cfg.feed_status, cfg.last_feed_update, cfg.feed_stale_minutes
    )

    # Backlog trend by CRD date
    trend_map: Dict[str, Dict] = {}
    for o in sorted(active_orders, key=lambda x: x.crd):
        key = o.crd.strftime("%b %d")
        bucket = trend_map.setdefault(
            key,
            {
                "date": key,
                "total_units": 0,
                "at_risk_units": 0,
                "on_track_units": 0,
                "total_orders": 0,
                "at_risk_orders": 0,
                "watch_orders": 0,
                "on_track_orders": 0,
            },
        )
        bucket["total_orders"] += 1
        bucket["total_units"] += o.quantity
        if o.risk_level == "HIGH_RISK":
            bucket["at_risk_orders"] += 1
            bucket["at_risk_units"] += o.quantity
        elif o.risk_level == "WATCH":
            bucket["watch_orders"] += 1
            bucket["at_risk_units"] += o.quantity
        else:
            bucket["on_track_orders"] += 1
            bucket["on_track_units"] += o.quantity

    supplier_chart = [
        {
            "supplier_id": s.id,
            "name": s.name.split(" ")[0] + " " + (s.name.split(" ")[1] if len(s.name.split(" ")) > 1 else ""),
            "full_name": s.name,
            "reliability_pct": sup_metrics[s.id]["reliability_pct"],
            "on_time": sup_metrics[s.id]["on_time_deliveries"],
            "late": sup_metrics[s.id]["late_deliveries"],
        }
        for s in db.query(Supplier).all()
    ]

    critical_shortage_chart = sorted(
        [m for m in mat_levels if m["shortage"] > 0 or m["health"] in ("CRITICAL", "LOW_STOCK")],
        key=lambda x: (-x["shortage"], x["net_availability"]),
    )[:8]

    briefing = generate_role_briefing(db, role)
    alerts = (
        db.query(Alert)
        .filter(Alert.status.in_(["ACTIVE", "ACKNOWLEDGED"]))
        .order_by(Alert.created_at.desc())
        .limit(6)
        .all()
    )
    events = db.query(InventoryEvent).order_by(InventoryEvent.processed_at.desc()).limit(8).all()

    return {
        "kpis": {
            "total_active_orders": len(active_orders),
            "orders_high_risk": high_risk,
            "orders_watch": watch_cnt,
            "orders_on_track": on_track,
            "critical_raw_materials": critical_mats,
            "low_stock_materials": low_mats,
            "total_stock_value": round(total_stock_value, 2),
            "materials_with_available_stock": materials_with_available_stock,
            "materials_with_uncovered_shortages": materials_with_shortages,
            "supplier_on_time_pct": supplier_on_time_pct,
            "open_purchase_orders": pending_po_count,
            "pending_po_approvals": pending_po_count,
            "supplier_delays": delayed_shipments,
            "feed_health": effective_feed_status,
            "feed_last_update_mins": stale_minutes,
        },
        "inventory_health_summary": {
            "healthy": healthy_mats,
            "low_stock": low_mats,
            "critical": critical_mats,
            "overstocked": overstocked_mats,
            "total": len(all_mats),
        },
        "charts": {
            "orders_by_risk": [
                {"name": "On Track", "value": on_track, "color": "#10b981"},
                {"name": "Watch", "value": watch_cnt, "color": "#f59e0b"},
                {"name": "High Risk", "value": high_risk, "color": "#ef4444"},
            ],
            "inventory_levels": sorted(mat_levels, key=lambda item: item["material_id"]),
            "demand_vs_availability": sorted(
                (item for item in mat_levels if item["demand"] > 0),
                key=lambda item: (item["coverage_pct"], item["material_id"]),
            )[:10],
            "backlog_trend": list(trend_map.values())[:10],
            "supplier_reliability": supplier_chart,
            "critical_shortages": critical_shortage_chart,
        },
        "briefing": briefing,
        "critical_alerts": [
            {
                "id": a.id,
                "alert_type": a.alert_type,
                "severity": a.severity,
                "title": a.title,
                "description": a.description,
                "status": a.status,
                "material_id": a.material_id,
                "order_id": a.order_id,
                "recommended_action": a.recommended_action,
                "created_at": a.created_at.isoformat(),
            }
            for a in alerts
        ],
        "recent_events": [
            {
                "id": e.id,
                "event_id": e.event_id,
                "event_type": e.event_type,
                "material_id": e.material_id,
                "order_id": e.order_id,
                "status": e.status,
                "error_message": e.error_message,
                "processed_at": e.processed_at.isoformat(),
            }
            for e in events
        ],
    }


# ==============================================================================
# Inventory Intelligence & Multi-Warehouse Transfers
# ==============================================================================

@app.get("/api/materials")
def list_materials(
    search: str = "",
    category: str = "",
    health: str = "",
    db: Session = Depends(get_db),
):
    cfg, suppliers, shipments, mat_states, _, _, _ = build_snapshot_from_db(db)
    allocs = db.query(OrderAllocation).all()
    demand_map: Dict[str, float] = {}
    shortage_map: Dict[str, float] = {}
    for a in allocs:
        demand_map[a.material_id] = demand_map.get(a.material_id, 0.0) + a.required_qty
        shortage_map[a.material_id] = shortage_map.get(a.material_id, 0.0) + a.shortage_qty

    sup_names = {s.id: s.name for s in db.query(Supplier).all()}
    result = []
    for m in db.query(Material).order_by(Material.id.asc()).all():
        ms = mat_states[m.id]
        dem = round(demand_map.get(m.id, 0.0), 2)
        h_status = compute_material_health(ms, dem)
        net_avail = round(m.on_hand + m.incoming - m.allocated, 2)
        time_7d = compute_time_aware_availability(
            ms, shipments, suppliers, cfg.reference_date + timedelta(days=7)
        )
        has_discrepancy = (
            m.system_recorded_on_hand is not None and abs(m.system_recorded_on_hand - m.on_hand) > 0.01
        )
        item = {
            "id": m.id,
            "name": m.name,
            "category": m.category,
            "unit": m.unit,
            "on_hand": m.on_hand,
            "incoming": m.incoming,
            "allocated": m.allocated,
            "net_availability": net_avail,
            "time_aware_7d_availability": time_7d["time_aware_net_availability"],
            "safety_stock": m.safety_stock,
            "overstock_threshold": m.overstock_threshold,
            "unit_cost": m.unit_cost,
            "stock_value": round(m.on_hand * m.unit_cost, 2),
            "supplier_id": m.supplier_id,
            "supplier_name": sup_names.get(m.supplier_id, "Unassigned"),
            "alternative_supplier_id": m.alternative_supplier_id,
            "expected_incoming_date": m.expected_incoming_date.isoformat() if m.expected_incoming_date else None,
            "health": h_status,
            "total_demand": dem,
            "uncovered_shortage": round(shortage_map.get(m.id, 0.0), 2),
            "has_discrepancy": has_discrepancy,
            "system_recorded_on_hand": m.system_recorded_on_hand,
            "discrepancy_notes": m.discrepancy_notes,
        }
        if search and search.lower() not in (item["id"] + " " + item["name"] + " " + item["category"]).lower():
            continue
        if category and item["category"].lower() != category.lower():
            continue
        if health and item["health"].lower() != health.lower():
            continue
        result.append(item)
    return {"materials": result, "transfers": compute_warehouse_transfers(db)}


@app.get("/api/materials/{material_id}")
def get_material_detail(material_id: str, db: Session = Depends(get_db)):
    m = db.query(Material).filter(Material.id == material_id).first()
    if not m:
        raise HTTPException(status_code=404, detail="Material not found")
    cfg, suppliers, shipments, mat_states, _, _, _ = build_snapshot_from_db(db)
    ms = mat_states[m.id]
    allocs = db.query(OrderAllocation).filter(OrderAllocation.material_id == m.id).all()
    dem = round(sum(a.required_qty for a in allocs), 2)
    wh_stocks = db.query(WarehouseStock).filter(WarehouseStock.material_id == m.id).all()
    movements = (
        db.query(StockMovement)
        .filter(StockMovement.material_id == m.id)
        .order_by(StockMovement.created_at.desc())
        .limit(20)
        .all()
    )
    mat_shipments = db.query(IncomingShipment).filter(IncomingShipment.material_id == m.id).all()
    return {
        "material": {
            "id": m.id,
            "name": m.name,
            "category": m.category,
            "unit": m.unit,
            "on_hand": m.on_hand,
            "incoming": m.incoming,
            "allocated": m.allocated,
            "net_availability": round(m.on_hand + m.incoming - m.allocated, 2),
            "time_aware_7d": compute_time_aware_availability(ms, shipments, suppliers, cfg.reference_date + timedelta(days=7)),
            "time_aware_14d": compute_time_aware_availability(ms, shipments, suppliers, cfg.reference_date + timedelta(days=14)),
            "safety_stock": m.safety_stock,
            "overstock_threshold": m.overstock_threshold,
            "unit_cost": m.unit_cost,
            "supplier_id": m.supplier_id,
            "alternative_supplier_id": m.alternative_supplier_id,
            "expected_incoming_date": m.expected_incoming_date.isoformat() if m.expected_incoming_date else None,
            "health": compute_material_health(ms, dem),
            "system_recorded_on_hand": m.system_recorded_on_hand,
            "discrepancy_notes": m.discrepancy_notes,
        },
        "warehouses": [
            {
                "warehouse_id": w.warehouse_id,
                "warehouse_name": w.warehouse_name,
                "on_hand": w.on_hand,
                "safety_stock": w.safety_stock,
                "transfer_time_days": w.transfer_time_days,
            }
            for w in wh_stocks
        ],
        "movements": [
            {
                "id": mv.id,
                "warehouse_id": mv.warehouse_id,
                "movement_type": mv.movement_type,
                "quantity_delta": mv.quantity_delta,
                "previous_on_hand": mv.previous_on_hand,
                "new_on_hand": mv.new_on_hand,
                "reference_id": mv.reference_id,
                "notes": mv.notes,
                "created_at": mv.created_at.isoformat(),
            }
            for mv in movements
        ],
        "shipments": [
            {
                "id": s.id,
                "supplier_id": s.supplier_id,
                "quantity": s.quantity,
                "expected_date": s.expected_date.isoformat(),
                "original_date": s.original_date.isoformat(),
                "delay_days": s.delay_days,
                "status": s.status,
                "notes": s.notes,
            }
            for s in mat_shipments
        ],
        "order_allocations": [
            {
                "order_id": a.order_id,
                "required_qty": a.required_qty,
                "allocated_qty": a.allocated_qty,
                "shortage_qty": a.shortage_qty,
                "status": a.status,
                "reasoning": a.reasoning,
            }
            for a in allocs
        ],
    }


@app.post("/api/materials")
def create_material(req: MaterialCreate, db: Session = Depends(get_db)):
    if req.id:
        mid = req.id.upper()
        if db.query(Material).filter(Material.id == mid).first():
            raise HTTPException(status_code=400, detail=f"Material {mid} already exists")
    else:
        ids = [r[0] for r in db.query(Material.id).all()]
        nums = [int(i.split("-")[1]) for i in ids if "-" in i and i.split("-")[1].isdigit()]
        mid = f"MAT-{max(nums, default=0) + 1:03d}"

    mat = Material(
        id=mid,
        name=req.name,
        category=req.category,
        unit=req.unit,
        on_hand=req.on_hand,
        safety_stock=req.safety_stock,
        overstock_threshold=req.overstock_threshold,
        unit_cost=req.unit_cost,
        supplier_id=req.supplier_id,
        alternative_supplier_id=req.alternative_supplier_id,
        system_recorded_on_hand=req.on_hand,
    )
    db.add(mat)
    db.add(WarehouseStock(warehouse_id="WH-MAIN", warehouse_name="Main Assembly Plant", material_id=mid, on_hand=req.on_hand, safety_stock=req.safety_stock, transfer_time_days=0))
    db.add(AuditLog(action="MATERIAL_CREATED", actor_name="User", actor_role="Inventory Admin", entity_type="Material", entity_id=mid, new_value=f"{req.name} ({req.on_hand} {req.unit})", description=f"Added new raw material {mid} - {req.name}."))
    db.commit()
    recalculate_system(db)
    return {"id": mid, "status": "created"}


@app.put("/api/materials/{material_id}")
def update_material(material_id: str, req: MaterialUpdate, db: Session = Depends(get_db)):
    mat = db.query(Material).filter(Material.id == material_id).first()
    if not mat:
        raise HTTPException(status_code=404, detail="Material not found")
    prev = f"on_hand={mat.on_hand}, safety={mat.safety_stock}, cost={mat.unit_cost}"
    for field, val in req.model_dump(exclude_unset=True).items():
        setattr(mat, field, val)
    db.add(AuditLog(action="MATERIAL_UPDATED", actor_name="User", actor_role="Inventory Admin", entity_type="Material", entity_id=material_id, previous_value=prev, new_value=f"on_hand={mat.on_hand}, safety={mat.safety_stock}, cost={mat.unit_cost}", description=f"Updated material master record {material_id}."))
    db.commit()
    recalculate_system(db)
    return {"id": material_id, "status": "updated"}


@app.post("/api/materials/{material_id}/adjust")
def adjust_material_stock(material_id: str, req: MaterialAdjustRequest, db: Session = Depends(get_db)):
    mat = db.query(Material).filter(Material.id == material_id).first()
    if not mat:
        raise HTTPException(status_code=404, detail="Material not found")
    new_val = round(mat.on_hand + req.delta, 2)
    if new_val < 0:
        raise HTTPException(status_code=400, detail=f"Negative stock validation failed: resulting on-hand would be {new_val} {mat.unit}.")
    prev_val = mat.on_hand
    mat.on_hand = new_val
    mat.system_recorded_on_hand = new_val
    mat.discrepancy_notes = None

    wh = db.query(WarehouseStock).filter(WarehouseStock.material_id == material_id, WarehouseStock.warehouse_id == req.warehouse_id).first()
    if wh:
        wh.on_hand = max(0.0, round(wh.on_hand + req.delta, 2))

    db.add(StockMovement(material_id=material_id, warehouse_id=req.warehouse_id, movement_type="ADJUSTMENT", quantity_delta=req.delta, previous_on_hand=prev_val, new_on_hand=new_val, reference_id="MANUAL-ADJ", notes=req.reason))
    db.add(AuditLog(action="STOCK_ADJUSTED", actor_name=req.actor_name, actor_role=req.actor_role, entity_type="Material", entity_id=material_id, previous_value=str(prev_val), new_value=str(new_val), description=f"Manual stock adjustment ({req.delta:+g} {mat.unit}): {req.reason}"))
    db.commit()
    recalculate_system(db, actor_name=req.actor_name, actor_role=req.actor_role)
    return {"id": material_id, "previous_on_hand": prev_val, "new_on_hand": new_val}


@app.delete("/api/materials/{material_id}")
def delete_material(material_id: str, db: Session = Depends(get_db)):
    mat = db.query(Material).filter(Material.id == material_id).first()
    if not mat:
        raise HTTPException(status_code=404, detail="Material not found")
    bom_refs = db.query(BOMItem).filter(BOMItem.material_id == material_id).count()
    if bom_refs > 0:
        raise HTTPException(status_code=400, detail=f"Cannot delete {material_id}: referenced by {bom_refs} product BOM(s).")
    po_refs = db.query(PurchaseOrder).filter(PurchaseOrder.material_id == material_id, PurchaseOrder.status.in_(["PENDING_APPROVAL", "APPROVED"])).count()
    if po_refs > 0:
        raise HTTPException(status_code=400, detail=f"Cannot delete {material_id}: active purchase orders exist.")
    db.delete(mat)
    db.add(AuditLog(action="MATERIAL_DELETED", actor_name="User", actor_role="Inventory Admin", entity_type="Material", entity_id=material_id, previous_value=mat.name, new_value="DELETED", description=f"Deleted unreferenced material {material_id}."))
    db.commit()
    return {"status": "deleted"}


@app.get("/api/warehouses/transfers")
def list_warehouse_transfers(db: Session = Depends(get_db)):
    return {"transfers": compute_warehouse_transfers(db)}


@app.post("/api/warehouses/transfer")
def execute_warehouse_transfer(req: WarehouseTransferRequest, db: Session = Depends(get_db)):
    src = db.query(WarehouseStock).filter(WarehouseStock.material_id == req.material_id, WarehouseStock.warehouse_id == req.from_warehouse).first()
    dst = db.query(WarehouseStock).filter(WarehouseStock.material_id == req.material_id, WarehouseStock.warehouse_id == req.to_warehouse).first()
    mat = db.query(Material).filter(Material.id == req.material_id).first()
    if not src or not dst or not mat:
        raise HTTPException(status_code=404, detail="Warehouse stock record or material not found")
    if src.on_hand < req.quantity:
        raise HTTPException(status_code=400, detail=f"Insufficient stock at {src.warehouse_name} ({src.on_hand} available).")
    src.on_hand = round(src.on_hand - req.quantity, 2)
    dst.on_hand = round(dst.on_hand + req.quantity, 2)
    prev_oh = mat.on_hand
    if req.from_warehouse == "WH-MAIN":
        mat.on_hand = src.on_hand
    elif req.to_warehouse == "WH-MAIN":
        mat.on_hand = dst.on_hand
    if req.from_warehouse == "WH-MAIN" or req.to_warehouse == "WH-MAIN":
        mat.system_recorded_on_hand = mat.on_hand
        mat.discrepancy_notes = None
    db.add(StockMovement(material_id=mat.id, warehouse_id=req.to_warehouse, movement_type="TRANSFER", quantity_delta=req.quantity, previous_on_hand=prev_oh, new_on_hand=mat.on_hand, reference_id=f"XFER-{req.from_warehouse}", notes=f"Internal transfer of {req.quantity:g} {mat.unit} from {src.warehouse_name} to {dst.warehouse_name}"))
    db.add(AuditLog(action="WAREHOUSE_TRANSFER", actor_name=req.actor_name, actor_role=req.actor_role, entity_type="Material", entity_id=mat.id, previous_value=f"{req.from_warehouse}: {src.on_hand + req.quantity}", new_value=f"{req.to_warehouse}: +{req.quantity}", description=f"Transferred {req.quantity:g} {mat.unit} of {mat.id} from {req.from_warehouse} to {req.to_warehouse}."))
    db.commit()
    recalculate_system(db, actor_name=req.actor_name, actor_role=req.actor_role)
    return {"status": "transferred", "material_id": mat.id, "new_main_on_hand": mat.on_hand}


# ==============================================================================
# Products & Bill of Materials (BOM)
# ==============================================================================

@app.get("/api/products")
def list_products(db: Session = Depends(get_db)):
    products = db.query(Product).order_by(Product.id.asc()).all()
    mats = {m.id: m for m in db.query(Material).all()}
    orders = [
        o for o in db.query(CustomerOrder).all()
        if o.status not in ("CANCELLED", "COMPLETED")
    ]
    bom_all = db.query(BOMItem).all()
    allocs = db.query(OrderAllocation).all()

    shortage_by_mat: Dict[str, float] = {}
    for a in allocs:
        shortage_by_mat[a.material_id] = shortage_by_mat.get(a.material_id, 0.0) + a.shortage_qty

    res = []
    for p in products:
        p_boms = [b for b in bom_all if b.product_id == p.id]
        p_orders = [o for o in orders if o.product_id == p.id]
        total_ordered_units = sum(o.quantity for o in p_orders)
        bom_cost = 0.0
        components = []
        for b in p_boms:
            m = mats.get(b.material_id)
            req_total = round(total_ordered_units * b.quantity_per_unit, 2)
            unit_c = m.unit_cost if m else 0.0
            bom_cost += unit_c * b.quantity_per_unit
            components.append(
                {
                    "material_id": b.material_id,
                    "material_name": m.name if m else b.material_id,
                    "unit": m.unit if m else "pcs",
                    "quantity_per_unit": b.quantity_per_unit,
                    "total_order_demand": req_total,
                    "material_on_hand": m.on_hand if m else 0.0,
                    "material_shortage": round(shortage_by_mat.get(b.material_id, 0.0), 2),
                    "component_cost_per_unit": round(unit_c * b.quantity_per_unit, 2),
                }
            )
        res.append(
            {
                "id": p.id,
                "name": p.name,
                "sku": p.sku,
                "category": p.category,
                "production_duration_days": p.production_duration_days,
                "unit_price": p.unit_price,
                "bom_material_cost": round(bom_cost, 2),
                "description": p.description,
                "active_order_count": len(p_orders),
                "total_ordered_units": total_ordered_units,
                "bom_items": components,
            }
        )
    return {"products": res}


@app.post("/api/products")
def create_product(req: ProductCreate, db: Session = Depends(get_db)):
    if req.id:
        pid = req.id.upper()
    else:
        ids = [r[0] for r in db.query(Product.id).all()]
        nums = [int(i.split("-")[1]) for i in ids if "-" in i and i.split("-")[1].isdigit()]
        pid = f"PRD-{max(nums, default=0) + 1:03d}"

    prod = Product(
        id=pid,
        name=req.name,
        sku=req.sku,
        category=req.category,
        production_duration_days=req.production_duration_days,
        unit_price=req.unit_price,
        description=req.description,
    )
    db.add(prod)
    db.flush()
    for b in req.bom_items:
        db.add(BOMItem(product_id=pid, material_id=b.material_id, quantity_per_unit=b.quantity_per_unit))
    db.add(AuditLog(action="PRODUCT_CREATED", actor_name="User", actor_role="Engineering", entity_type="Product", entity_id=pid, new_value=req.name, description=f"Created product {pid} with {len(req.bom_items)} BOM components."))
    db.commit()
    recalculate_system(db)
    return {"id": pid, "status": "created"}


@app.put("/api/products/{product_id}")
def update_product(product_id: str, req: ProductUpdate, db: Session = Depends(get_db)):
    prod = db.query(Product).filter(Product.id == product_id).first()
    if not prod:
        raise HTTPException(status_code=404, detail="Product not found")
    for field in ("name", "sku", "category", "production_duration_days", "unit_price", "description"):
        val = getattr(req, field)
        if val is not None:
            setattr(prod, field, val)
    if req.bom_items is not None:
        db.query(BOMItem).filter(BOMItem.product_id == product_id).delete()
        for b in req.bom_items:
            db.add(BOMItem(product_id=product_id, material_id=b.material_id, quantity_per_unit=b.quantity_per_unit))
    db.add(AuditLog(action="BOM_UPDATED", actor_name="User", actor_role="Engineering", entity_type="Product", entity_id=product_id, new_value=f"{len(req.bom_items) if req.bom_items is not None else 'unchanged'} components", description=f"Updated product & BOM definition for {product_id}."))
    db.commit()
    recalculate_system(db, actor_name="Engineering", actor_role="BOM Update", record_audit=True)
    return {"id": product_id, "status": "updated"}


# ==============================================================================
# Customer Orders & Backlog
# ==============================================================================

@app.get("/api/orders")
def list_orders(
    search: str = "",
    risk_level: str = "",
    status: str = "",
    db: Session = Depends(get_db),
):
    products = {p.id: p for p in db.query(Product).all()}
    orders = db.query(CustomerOrder).order_by(CustomerOrder.crd.asc(), CustomerOrder.priority.desc()).all()
    res = []
    for o in orders:
        p = products.get(o.product_id)
        item = {
            "id": o.id,
            "customer_name": o.customer_name,
            "product_id": o.product_id,
            "product_name": p.name if p else o.product_id,
            "production_duration_days": p.production_duration_days if p else None,
            "quantity": o.quantity,
            "order_date": o.order_date.isoformat(),
            "crd": o.crd.isoformat(),
            "priority": o.priority,
            "priority_label": o.priority_label,
            "status": o.status,
            "allocated_units": o.allocated_units,
            "material_coverage_pct": o.material_coverage_pct,
            "shortage_units": o.shortage_units,
            "material_availability_date": o.material_availability_date.isoformat() if o.material_availability_date else None,
            "projected_ship_date": o.projected_ship_date.isoformat() if o.projected_ship_date else None,
            "delay_days": o.delay_days,
            "uncertainty_flag": o.uncertainty_flag,
            "uncertainty_reason": o.uncertainty_reason,
            "risk_level": o.risk_level,
            "risk_reason": o.risk_reason,
            "recommended_action": o.recommended_action,
            "affected_materials": json.loads(o.affected_materials_json or "[]"),
        }
        if search and search.lower() not in (item["id"] + " " + item["customer_name"] + " " + item["product_name"]).lower():
            continue
        if risk_level and item["risk_level"].lower() != risk_level.lower():
            continue
        if status and item["status"].lower() != status.lower():
            continue
        res.append(item)
    return {"orders": res}


@app.get("/api/orders/{order_id}")
def get_order_detail(order_id: str, db: Session = Depends(get_db)):
    o = db.query(CustomerOrder).filter(CustomerOrder.id == order_id).first()
    if not o:
        raise HTTPException(status_code=404, detail="Order not found")
    p = db.query(Product).filter(Product.id == o.product_id).first()
    allocs = db.query(OrderAllocation).filter(OrderAllocation.order_id == order_id).all()
    mats = {m.id: m for m in db.query(Material).all()}
    return {
        "order": {
            "id": o.id,
            "customer_name": o.customer_name,
            "product_id": o.product_id,
            "product_name": p.name if p else o.product_id,
            "production_duration_days": p.production_duration_days if p else None,
            "quantity": o.quantity,
            "order_date": o.order_date.isoformat(),
            "crd": o.crd.isoformat(),
            "priority_label": o.priority_label,
            "status": o.status,
            "allocated_units": o.allocated_units,
            "material_coverage_pct": o.material_coverage_pct,
            "shortage_units": o.shortage_units,
            "material_availability_date": o.material_availability_date.isoformat() if o.material_availability_date else None,
            "projected_ship_date": o.projected_ship_date.isoformat() if o.projected_ship_date else None,
            "delay_days": o.delay_days,
            "uncertainty_flag": o.uncertainty_flag,
            "uncertainty_reason": o.uncertainty_reason,
            "risk_level": o.risk_level,
            "risk_reason": o.risk_reason,
            "recommended_action": o.recommended_action,
        },
        "allocations": [
            {
                "material_id": a.material_id,
                "material_name": mats[a.material_id].name if a.material_id in mats else a.material_id,
                "unit": mats[a.material_id].unit if a.material_id in mats else "pcs",
                "required_qty": a.required_qty,
                "allocated_on_hand": a.allocated_on_hand,
                "allocated_incoming": a.allocated_incoming,
                "allocated_qty": a.allocated_qty,
                "shortage_qty": a.shortage_qty,
                "available_by_date": a.available_by_date.isoformat() if a.available_by_date else None,
                "status": a.status,
                "reasoning": a.reasoning,
            }
            for a in allocs
        ],
    }


@app.post("/api/orders")
def create_order(req: OrderCreate, db: Session = Depends(get_db)):
    if not db.query(Product).filter(Product.id == req.product_id).first():
        raise HTTPException(status_code=404, detail="Product not found")
    cfg = get_system_config(db)
    if req.id:
        oid = req.id.upper()
    else:
        ids = [r[0] for r in db.query(CustomerOrder.id).all()]
        nums = [int(i.split("-")[1]) for i in ids if "-" in i and i.split("-")[1].isdigit()]
        oid = f"ORD-{max(nums, default=100) + 1}"

    prio_lbl = req.priority_label.upper()
    ord_obj = CustomerOrder(
        id=oid,
        customer_name=req.customer_name,
        product_id=req.product_id,
        quantity=req.quantity,
        order_date=req.order_date or cfg.reference_date,
        crd=req.crd,
        priority=PRIORITY_MAP.get(prio_lbl, 2),
        priority_label=prio_lbl,
        status="OPEN",
    )
    db.add(ord_obj)
    db.add(AuditLog(action="ORDER_CREATED", actor_name=req.actor_name, actor_role=req.actor_role, entity_type="CustomerOrder", entity_id=oid, new_value=f"{req.quantity}x {req.product_id} (CRD {req.crd})", description=f"Created customer order {oid} for {req.customer_name}."))
    db.commit()
    recalculate_system(db, actor_name=req.actor_name, actor_role=req.actor_role)
    return {"id": oid, "status": "created"}


@app.put("/api/orders/{order_id}")
def update_order(order_id: str, req: OrderUpdate, db: Session = Depends(get_db)):
    o = db.query(CustomerOrder).filter(CustomerOrder.id == order_id).first()
    if not o:
        raise HTTPException(status_code=404, detail="Order not found")
    prev = f"qty={o.quantity}, crd={o.crd}, priority={o.priority_label}"
    if req.customer_name is not None:
        o.customer_name = req.customer_name
    if req.product_id is not None:
        o.product_id = req.product_id
    if req.quantity is not None:
        o.quantity = req.quantity
    if req.crd is not None:
        o.crd = req.crd
    if req.priority_label is not None:
        o.priority_label = req.priority_label.upper()
        o.priority = PRIORITY_MAP.get(o.priority_label, 2)
    if req.status is not None:
        o.status = req.status.upper()
    db.add(AuditLog(action="ORDER_UPDATED", actor_name=req.actor_name, actor_role=req.actor_role, entity_type="CustomerOrder", entity_id=order_id, previous_value=prev, new_value=f"qty={o.quantity}, crd={o.crd}, priority={o.priority_label}", description=f"Modified order {order_id}."))
    db.commit()
    recalculate_system(db, actor_name=req.actor_name, actor_role=req.actor_role)
    return {"id": order_id, "status": "updated"}


@app.post("/api/orders/{order_id}/cancel")
def cancel_order(order_id: str, db: Session = Depends(get_db)):
    o = db.query(CustomerOrder).filter(CustomerOrder.id == order_id).first()
    if not o:
        raise HTTPException(status_code=404, detail="Order not found")
    prev = o.status
    o.status = "CANCELLED"
    o.risk_level = "ON_TRACK"
    o.risk_reason = "Order cancelled; material allocations released."
    db.add(AuditLog(action="ORDER_CANCELLED", actor_name="Varun Raj", actor_role="Production Planner", entity_type="CustomerOrder", entity_id=order_id, previous_value=prev, new_value="CANCELLED", description=f"Cancelled {order_id} and freed allocated materials."))
    db.commit()
    recalculate_system(db, actor_name="Varun Raj", actor_role="Production Planner")
    return {"id": order_id, "status": "CANCELLED"}


# ==============================================================================
# Allocation Center
# ==============================================================================

@app.get("/api/allocations")
def get_allocations(db: Session = Depends(get_db)):
    orders = {o.id: o for o in db.query(CustomerOrder).all()}
    mats = {m.id: m for m in db.query(Material).all()}
    prods = {p.id: p for p in db.query(Product).all()}
    rows = db.query(OrderAllocation).all()
    items = []
    for idx, a in enumerate(rows):
        o = orders.get(a.order_id)
        m = mats.get(a.material_id)
        p = prods.get(o.product_id) if o else None
        items.append(
            {
                "id": a.id,
                "order_id": a.order_id,
                "customer_name": o.customer_name if o else "",
                "product_name": p.name if p else "",
                "crd": o.crd.isoformat() if o else "",
                "order_date": o.order_date.isoformat() if o else "",
                "priority": o.priority if o else 0,
                "priority_label": o.priority_label if o else "",
                "material_id": a.material_id,
                "material_name": m.name if m else a.material_id,
                "unit": m.unit if m else "pcs",
                "material_on_hand": m.on_hand if m else 0,
                "material_incoming": m.incoming if m else 0,
                "required_qty": a.required_qty,
                "allocated_on_hand": a.allocated_on_hand,
                "allocated_incoming": a.allocated_incoming,
                "allocated_qty": a.allocated_qty,
                "shortage_qty": a.shortage_qty,
                "available_by_date": a.available_by_date.isoformat() if a.available_by_date else None,
                "status": a.status,
                "reasoning": a.reasoning,
            }
        )
    items.sort(key=lambda x: (x["crd"], -x["priority"], x["order_date"], x["order_id"]))
    return {
        "rule": "1) Earliest CRD first -> 2) Highest Business Priority -> 3) Earliest Order Date -> 4) Deterministic Order ID. No double-allocation or negative pool allocation permitted.",
        "allocations": items,
    }


@app.post("/api/allocations/run")
def execute_allocation_run(db: Session = Depends(get_db)):
    res = recalculate_system(db, actor_name="Varun Raj", actor_role="Production Planner", record_audit=True)
    return {"status": "completed", **res}


@app.post("/api/allocations/reset")
def execute_allocation_reset(db: Session = Depends(get_db)):
    return reset_allocations(db, actor_name="Varun Raj", actor_role="Production Planner")


# ==============================================================================
# Suppliers
# ==============================================================================

@app.get("/api/suppliers")
def list_suppliers(db: Session = Depends(get_db)):
    metrics = compute_supplier_metrics(db)
    mats = db.query(Material).all()
    shps = db.query(IncomingShipment).all()
    res = []
    for s in db.query(Supplier).order_by(Supplier.id.asc()).all():
        m = metrics.get(s.id, {})
        sup_mats = [mt for mt in mats if mt.supplier_id == s.id]
        pending = [sh for sh in shps if sh.supplier_id == s.id and sh.status in ("IN_TRANSIT", "DELAYED")]
        res.append(
            {
                "id": s.id,
                "name": s.name,
                "contact_name": s.contact_name,
                "email": s.email,
                "phone": s.phone,
                "location": s.location,
                "lead_time_days": s.lead_time_days,
                "status": s.status,
                "notes": s.notes,
                "reliability_pct": m.get("reliability_pct"),
                "total_deliveries": m.get("total_deliveries", 0),
                "on_time_deliveries": m.get("on_time_deliveries", 0),
                "late_deliveries": m.get("late_deliveries", 0),
                "avg_delay_days": m.get("avg_delay_days"),
                "materials_supplied": [{"id": mt.id, "name": mt.name} for mt in sup_mats],
                "pending_deliveries": len(pending),
                "delayed_deliveries": sum(1 for sh in pending if sh.status == "DELAYED"),
            }
        )
    return {"suppliers": res}


@app.get("/api/suppliers/{supplier_id}")
def get_supplier_detail(supplier_id: str, db: Session = Depends(get_db)):
    s = db.query(Supplier).filter(Supplier.id == supplier_id).first()
    if not s:
        raise HTTPException(status_code=404, detail="Supplier not found")
    metrics = compute_supplier_metrics(db).get(s.id, {})
    history = db.query(SupplierDeliveryHistory).filter(SupplierDeliveryHistory.supplier_id == s.id).order_by(SupplierDeliveryHistory.promised_date.desc()).all()
    shipments = db.query(IncomingShipment).filter(IncomingShipment.supplier_id == s.id).all()
    mats = db.query(Material).filter(Material.supplier_id == s.id).all()
    return {
        "supplier": {
            "id": s.id,
            "name": s.name,
            "contact_name": s.contact_name,
            "email": s.email,
            "phone": s.phone,
            "location": s.location,
            "lead_time_days": s.lead_time_days,
            "status": s.status,
            "notes": s.notes,
            **metrics,
        },
        "materials": [{"id": m.id, "name": m.name, "on_hand": m.on_hand, "safety_stock": m.safety_stock, "unit": m.unit} for m in mats],
        "pending_shipments": [
            {
                "id": sh.id,
                "material_id": sh.material_id,
                "quantity": sh.quantity,
                "expected_date": sh.expected_date.isoformat(),
                "original_date": sh.original_date.isoformat(),
                "delay_days": sh.delay_days,
                "status": sh.status,
                "notes": sh.notes,
            }
            for sh in shipments
        ],
        "delivery_history": [
            {
                "id": h.id,
                "material_id": h.material_id,
                "promised_date": h.promised_date.isoformat(),
                "actual_date": h.actual_date.isoformat(),
                "quantity": h.quantity,
                "status": "LATE" if h.actual_date > h.promised_date else "ON_TIME",
                "delay_days": max((h.actual_date - h.promised_date).days, 0),
            }
            for h in history
        ],
    }


# ==============================================================================
# Purchase Orders & Human-in-the-Loop Approval
# ==============================================================================

@app.get("/api/purchase-orders")
def list_purchase_orders(db: Session = Depends(get_db)):
    mats = {m.id: m for m in db.query(Material).all()}
    sups = {s.id: s for s in db.query(Supplier).all()}
    pos = db.query(PurchaseOrder).order_by(PurchaseOrder.created_at.desc()).all()
    return {
        "purchase_orders": [
            {
                "id": po.id,
                "material_id": po.material_id,
                "material_name": mats[po.material_id].name if po.material_id in mats else po.material_id,
                "unit": mats[po.material_id].unit if po.material_id in mats else "pcs",
                "supplier_id": po.supplier_id,
                "supplier_name": sups[po.supplier_id].name if po.supplier_id in sups else po.supplier_id,
                "recommended_qty": po.recommended_qty,
                "ordered_qty": po.ordered_qty,
                "unit_cost": po.unit_cost,
                "total_cost": po.total_cost,
                "expected_arrival": po.expected_arrival.isoformat(),
                "status": po.status,
                "affected_orders": json.loads(po.affected_orders_json or "[]"),
                "explanation": po.explanation,
                "formula_breakdown": po.formula_breakdown,
                "created_by": po.created_by,
                "approved_by": po.approved_by,
                "approved_at": po.approved_at.isoformat() if po.approved_at else None,
                "rejection_reason": po.rejection_reason,
                "created_at": po.created_at.isoformat(),
            }
            for po in pos
        ],
        "recommendations": generate_po_recommendations(db),
    }


@app.post("/api/purchase-orders")
def create_po(req: POCreateRequest, db: Session = Depends(get_db)):
    try:
        po = create_po_draft(
            db=db,
            material_id=req.material_id,
            supplier_id=req.supplier_id,
            ordered_qty=req.ordered_qty,
            expected_arrival=req.expected_arrival,
            status=req.status,
            affected_orders=req.affected_orders,
            explanation=req.explanation,
            actor_name=req.actor_name,
            actor_role=req.actor_role,
        )
        return {"id": po.id, "status": po.status}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.put("/api/purchase-orders/{po_id}")
def edit_po(po_id: str, req: POUpdateRequest, db: Session = Depends(get_db)):
    po = db.query(PurchaseOrder).filter(PurchaseOrder.id == po_id).first()
    if not po:
        raise HTTPException(status_code=404, detail="Purchase order not found")
    if po.status in ("APPROVED", "REJECTED", "CANCELLED"):
        raise HTTPException(status_code=400, detail=f"Cannot edit PO in status {po.status}")
    prev = f"qty={po.ordered_qty}, supplier={po.supplier_id}, eta={po.expected_arrival}"
    if req.ordered_qty is not None:
        po.ordered_qty = req.ordered_qty
        po.total_cost = round(po.ordered_qty * po.unit_cost, 2)
    if req.supplier_id is not None:
        po.supplier_id = req.supplier_id
    if req.expected_arrival is not None:
        po.expected_arrival = req.expected_arrival
    if req.status is not None and req.status in ("RECOMMENDATION", "DRAFT", "PENDING_APPROVAL"):
        po.status = req.status
    db.add(AuditLog(action="PO_EDITED", actor_name=req.actor_name, actor_role=req.actor_role, entity_type="PurchaseOrder", entity_id=po.id, previous_value=prev, new_value=f"qty={po.ordered_qty}, supplier={po.supplier_id}, eta={po.expected_arrival}", description=f"Edited PO draft {po.id}."))
    db.commit()
    return {"id": po.id, "status": po.status, "total_cost": po.total_cost}


@app.post("/api/purchase-orders/{po_id}/{decision}")
def decide_po(po_id: str, decision: str, req: POApprovalRequest, db: Session = Depends(get_db)):
    dec_map = {"submit": "SUBMIT", "approve": "APPROVE", "reject": "REJECT", "cancel": "CANCEL"}
    dec = dec_map.get(decision.lower())
    if not dec:
        raise HTTPException(status_code=400, detail="Unsupported PO decision")
    try:
        po = transition_po_approval(
            db=db,
            po_id=po_id,
            decision=dec,
            actor_name=req.actor_name,
            actor_role=req.actor_role,
            confirmed=req.confirmed,
            reason=req.reason,
        )
        if dec == "APPROVE":
            recalculate_system(db, actor_name=req.actor_name, actor_role=req.actor_role)
        return {"id": po.id, "status": po.status, "approved_by": po.approved_by}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


# ==============================================================================
# Events, Feed Health & Proactive Alerts
# ==============================================================================

@app.get("/api/events")
def list_events(db: Session = Depends(get_db)):
    cfg = get_system_config(db)
    events = db.query(InventoryEvent).order_by(InventoryEvent.processed_at.desc()).limit(100).all()
    eff_status, stale_mins = _feed_health_status(
        cfg.feed_status, cfg.last_feed_update, cfg.feed_stale_minutes
    )
    return {
        "feed_health": {
            "status": eff_status,
            "configured_status": cfg.feed_status,
            "last_successful_update": cfg.last_feed_update.isoformat() if cfg.last_feed_update else None,
            "minutes_since_update": stale_mins,
            "stale_threshold_minutes": cfg.feed_stale_minutes,
            "events_processed": sum(1 for e in events if e.status == "PROCESSED"),
            "duplicate_events": sum(1 for e in events if e.status == "DUPLICATE"),
            "malformed_events": sum(1 for e in events if e.status in ("MALFORMED", "QUARANTINED")),
            "failed_events": sum(1 for e in events if e.status == "FAILED"),
        },
        "events": [
            {
                "id": e.id,
                "event_id": e.event_id,
                "event_type": e.event_type,
                "material_id": e.material_id,
                "order_id": e.order_id,
                "supplier_id": e.supplier_id,
                "quantity": e.quantity,
                "payload": json.loads(e.payload_json or "{}"),
                "status": e.status,
                "error_message": e.error_message,
                "timestamp": e.timestamp.isoformat(),
                "processed_at": e.processed_at.isoformat(),
            }
            for e in events
        ],
    }


@app.post("/api/events/ingest")
def ingest_event(payload: dict, db: Session = Depends(get_db)):
    ev = process_event(db, payload)
    return {
        "id": ev.id,
        "event_id": ev.event_id,
        "status": ev.status,
        "error_message": ev.error_message,
        "processed_at": ev.processed_at.isoformat(),
    }


@app.post("/api/events/{event_db_id}/replay")
def replay_event(event_db_id: int, db: Session = Depends(get_db)):
    old = db.query(InventoryEvent).filter(InventoryEvent.id == event_db_id).first()
    if not old:
        raise HTTPException(status_code=404, detail="Event not found")
    payload = json.loads(old.payload_json or "{}")
    # Replaying runs through the exact idempotent processor (duplicates remain protected!)
    ev = process_event(db, payload, actor_name="Event Replay", actor_role="Operations Engineer")
    return {"replayed_from": old.event_id, "result_status": ev.status, "error_message": ev.error_message}


@app.post("/api/events/feed/simulate-failure")
def simulate_feed_failure(db: Session = Depends(get_db)):
    ev = process_event(
        db,
        {
            "event_id": f"EVT-FAIL-{int(utcnow_naive().timestamp())}",
            "event_type": "FEED_FAILURE",
            "timestamp": utcnow_naive().isoformat(),
        },
        actor_name="Feed Monitor",
        actor_role="System Demo",
    )
    return {"status": "FAILED", "event_id": ev.event_id}


@app.post("/api/events/feed/recover")
def simulate_feed_recovery(db: Session = Depends(get_db)):
    ev = process_event(
        db,
        {
            "event_id": f"EVT-REC-{int(utcnow_naive().timestamp())}",
            "event_type": "FEED_RECOVERY",
            "timestamp": utcnow_naive().isoformat(),
        },
        actor_name="Feed Monitor",
        actor_role="System Demo",
    )
    return {"status": "HEALTHY", "event_id": ev.event_id}


@app.get("/api/alerts")
def list_alerts(severity: str = "", status: str = "", db: Session = Depends(get_db)):
    q = db.query(Alert)
    if severity:
        q = q.filter(Alert.severity == severity.upper())
    if status:
        q = q.filter(Alert.status == status.upper())
    alerts = q.order_by(Alert.created_at.desc()).all()
    return {
        "alerts": [
            {
                "id": a.id,
                "alert_type": a.alert_type,
                "severity": a.severity,
                "title": a.title,
                "description": a.description,
                "material_id": a.material_id,
                "order_id": a.order_id,
                "supplier_id": a.supplier_id,
                "event_id": a.event_id,
                "recommended_action": a.recommended_action,
                "status": a.status,
                "acknowledged_by": a.acknowledged_by,
                "resolved_by": a.resolved_by,
                "created_at": a.created_at.isoformat(),
            }
            for a in alerts
        ]
    }


@app.post("/api/alerts/{alert_id}/acknowledge")
def acknowledge_alert(alert_id: str, req: AlertActionRequest, db: Session = Depends(get_db)):
    a = db.query(Alert).filter(Alert.id == alert_id).first()
    if not a:
        raise HTTPException(status_code=404, detail="Alert not found")
    prev = a.status
    a.status = "ACKNOWLEDGED"
    a.acknowledged_by = f"{req.actor_name} ({req.actor_role})"
    db.add(AuditLog(action="ALERT_ACKNOWLEDGED", actor_name=req.actor_name, actor_role=req.actor_role, entity_type="Alert", entity_id=alert_id, previous_value=prev, new_value="ACKNOWLEDGED", description=f"Acknowledged alert {alert_id}: {a.title}"))
    db.commit()
    return {"id": alert_id, "status": a.status}


@app.post("/api/alerts/{alert_id}/resolve")
def resolve_alert(alert_id: str, req: AlertActionRequest, db: Session = Depends(get_db)):
    a = db.query(Alert).filter(Alert.id == alert_id).first()
    if not a:
        raise HTTPException(status_code=404, detail="Alert not found")
    prev = a.status
    a.status = "RESOLVED"
    a.resolved_by = f"{req.actor_name} ({req.actor_role})"
    db.add(AuditLog(action="ALERT_RESOLVED", actor_name=req.actor_name, actor_role=req.actor_role, entity_type="Alert", entity_id=alert_id, previous_value=prev, new_value="RESOLVED", description=f"Resolved alert {alert_id}: {a.title}"))
    db.commit()
    return {"id": alert_id, "status": a.status}


# ==============================================================================
# What-If Simulation & AI Agent
# ==============================================================================

@app.post("/api/simulate")
def simulate_scenario(req: SimulationRequest, db: Session = Depends(get_db)):
    return run_what_if_simulation(db, req)


@app.post("/api/agent/coplan/preview")
def coplan_preview(req: CoplanPreviewRequest, db: Session = Depends(get_db)):
    try:
        return run_coplan_preview(db, req)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/agent/coplan/decision")
def record_coplan_decision(req: CoplanDecisionRequest, db: Session = Depends(get_db)):
    order = db.query(CustomerOrder).filter(CustomerOrder.id == req.order_id).first()
    if not order:
        raise HTTPException(status_code=404, detail="Order not found")
    audit = AuditLog(
        action=f"AI_COPLAN_{req.decision}",
        actor_name=req.actor_name,
        actor_role=req.actor_role,
        entity_type="CustomerOrder",
        entity_id=req.order_id,
        previous_value=None,
        new_value=req.details or None,
        description=(
            f"Planner {req.decision.lower()} the AI Co-Planning proposal for {req.order_id}. "
            "No purchase order or live inventory change was made."
        ),
    )
    db.add(audit)
    db.commit()
    return {"status": "recorded", "audit_id": audit.id}


@app.post("/api/agent/chat")
def agent_chat(req: AgentChatRequest, db: Session = Depends(get_db)):
    started_at = perf_counter()
    response = run_ai_agent(db, req.message, req.role, req.history)
    response_time_ms = round((perf_counter() - started_at) * 1000)
    interaction_id = str(uuid4())

    response["interaction_id"] = interaction_id
    response["interaction_mode"] = req.interaction_mode
    if req.interaction_mode == "ANSWER":
        response["evidence_cards"] = []
        response["recommended_actions"] = []
        response["assumptions"] = []
        response["method_summary"] = []
        response["human_controls"] = []
        response["tools_used"] = []
    elif req.interaction_mode == "PLAN":
        response["plan_steps"] = [
            action["label"] for action in response.get("recommended_actions", [])
        ] or ["Review the cited evidence", "Choose and confirm the next operational step"]
    else:
        response["plan_steps"] = []

    db.add(AgentInteraction(
        id=interaction_id,
        role=req.role,
        interaction_mode=req.interaction_mode,
        response_time_ms=response_time_ms,
    ))
    db.commit()
    return response


@app.post("/api/agent/feedback")
def agent_feedback(req: AgentFeedbackRequest, db: Session = Depends(get_db)):
    interaction = db.query(AgentInteraction).filter(
        AgentInteraction.id == req.interaction_id
    ).first()
    if not interaction:
        raise HTTPException(status_code=404, detail="Agent interaction not found.")
    if interaction.feedback_submitted_at:
        raise HTTPException(status_code=409, detail="Feedback has already been submitted for this interaction.")

    interaction.helpful = req.helpful
    interaction.task_success = req.task_success
    interaction.trust_rating = req.trust_rating
    interaction.control_rating = req.control_rating
    interaction.effort_rating = req.effort_rating
    interaction.feedback_submitted_at = utcnow_naive()
    db.add(AuditLog(
        action="AGENT_INTERACTION_FEEDBACK",
        actor_name=req.actor_name,
        actor_role=req.actor_role,
        entity_type="AIInteraction",
        entity_id=interaction.id,
        new_value="HELPFUL" if req.helpful else "NOT_HELPFUL",
        description=f"Feedback recorded for {interaction.interaction_mode} interaction.",
    ))
    db.commit()
    return {"status": "recorded"}


@app.get("/api/agent/evaluation")
def agent_evaluation(db: Session = Depends(get_db)):
    interactions = db.query(AgentInteraction).all()

    def summarize(rows: List[AgentInteraction]):
        feedback = [row for row in rows if row.feedback_submitted_at]
        successes = [row for row in feedback if row.task_success is not None]
        trust = [row.trust_rating for row in feedback if row.trust_rating is not None]
        control = [row.control_rating for row in feedback if row.control_rating is not None]
        effort = [row.effort_rating for row in feedback if row.effort_rating is not None]
        helpful_count = sum(row.helpful is True for row in feedback)
        task_success_count = sum(row.task_success is True for row in successes)
        return {
            "sample_count": len(rows),
            "feedback_count": len(feedback),
            "helpful_rate_pct": round(helpful_count * 100 / len(feedback), 1) if feedback else None,
            "task_success_rate_pct": round(task_success_count * 100 / len(successes), 1) if successes else None,
            "avg_trust_rating": round(mean(trust), 2) if trust else None,
            "avg_control_rating": round(mean(control), 2) if control else None,
            "avg_effort_rating": round(mean(effort), 2) if effort else None,
            "avg_response_time_ms": round(mean([row.response_time_ms for row in rows])) if rows else None,
        }

    baseline = [row for row in interactions if row.interaction_mode == "ANSWER"]
    hai = [row for row in interactions if row.interaction_mode in ("GUIDED", "PLAN")]
    return {
        "baseline": summarize(baseline),
        "hai": summarize(hai),
        "note": "User-reported feedback only. Empty metrics mean no responses have been recorded yet.",
    }


@app.get("/api/agent/briefing")
def get_briefing(role: str = "Production Planner", db: Session = Depends(get_db)):
    return generate_role_briefing(db, role)


# ==============================================================================
# Audit Trail & Settings / Data Management
# ==============================================================================

@app.get("/api/audit-logs")
def list_audit_logs(action: str = "", entity_type: str = "", db: Session = Depends(get_db)):
    q = db.query(AuditLog)
    if action:
        q = q.filter(AuditLog.action.ilike(f"%{action}%"))
    if entity_type:
        q = q.filter(AuditLog.entity_type == entity_type)
    logs = q.order_by(AuditLog.timestamp.desc(), AuditLog.id.desc()).limit(200).all()
    return {
        "logs": [
            {
                "id": l.id,
                "timestamp": l.timestamp.isoformat(),
                "action": l.action,
                "actor_name": l.actor_name,
                "actor_role": l.actor_role,
                "entity_type": l.entity_type,
                "entity_id": l.entity_id,
                "previous_value": l.previous_value,
                "new_value": l.new_value,
                "description": l.description,
            }
            for l in logs
        ]
    }


@app.get("/api/config")
def get_config(db: Session = Depends(get_db)):
    cfg = get_system_config(db)
    feed_status, feed_minutes_since_update = _feed_health_status(
        cfg.feed_status, cfg.last_feed_update, cfg.feed_stale_minutes
    )
    return {
        "watch_buffer_days": cfg.watch_buffer_days,
        "feed_stale_minutes": cfg.feed_stale_minutes,
        "target_buffer_multiplier": cfg.target_buffer_multiplier,
        "feed_status": feed_status,
        "configured_feed_status": cfg.feed_status,
        "feed_minutes_since_update": feed_minutes_since_update,
        "last_feed_update": cfg.last_feed_update.isoformat(),
        "reference_date": cfg.reference_date.isoformat(),
        "llm_configured": bool(os.getenv("OPENAI_API_KEY") or os.getenv("GEMINI_API_KEY")),
        "llm_provider": "OpenAI" if os.getenv("OPENAI_API_KEY") else ("Google Gemini" if os.getenv("GEMINI_API_KEY") else "Deterministic Grounded Fallback"),
    }


@app.put("/api/config")
def update_config(req: ConfigUpdateRequest, db: Session = Depends(get_db)):
    cfg = get_system_config(db)
    if req.watch_buffer_days is not None:
        cfg.watch_buffer_days = req.watch_buffer_days
    if req.feed_stale_minutes is not None:
        cfg.feed_stale_minutes = req.feed_stale_minutes
    if req.target_buffer_multiplier is not None:
        cfg.target_buffer_multiplier = req.target_buffer_multiplier
    db.add(AuditLog(action="CONFIG_UPDATED", actor_name=req.actor_name, actor_role=req.actor_role, entity_type="SystemConfig", entity_id="1", new_value=f"watch={cfg.watch_buffer_days}d, stale={cfg.feed_stale_minutes}m, buf={cfg.target_buffer_multiplier}x", description="Updated risk & replenishment threshold parameters."))
    db.commit()
    recalculate_system(db, actor_name=req.actor_name, actor_role=req.actor_role)
    return {"status": "updated"}


@app.post("/api/system/reset-demo")
def reset_demo_data(db: Session = Depends(get_db)):
    seed_database(db, force=True)
    return {"status": "reset_complete", "message": "Demo manufacturing dataset restored to initial baseline."}
