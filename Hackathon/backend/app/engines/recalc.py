from __future__ import annotations

import json
from datetime import date, datetime
from typing import Dict, List, Tuple
from sqlalchemy.orm import Session

from ..models import (
    AuditLog,
    BOMItem,
    CustomerOrder,
    IncomingShipment,
    Material,
    OrderAllocation,
    Product,
    Supplier,
    SupplierDeliveryHistory,
    SystemConfig,
    WarehouseStock,
)
from ..time_utils import utcnow_naive
from .core import (
    BomState,
    MatState,
    OrderState,
    ProdState,
    ShipState,
    SupplierState,
    compute_material_health,
    evaluate_all_orders,
)


def get_system_config(db: Session) -> SystemConfig:
    cfg = db.query(SystemConfig).filter(SystemConfig.id == 1).first()
    if not cfg:
        cfg = SystemConfig(
            id=1,
            watch_buffer_days=2,
            feed_stale_minutes=60,
            target_buffer_multiplier=1.0,
            feed_status="HEALTHY",
            last_feed_update=utcnow_naive(),
            reference_date=date(2026, 11, 27),
        )
        db.add(cfg)
        db.commit()
        db.refresh(cfg)
    return cfg


def compute_supplier_metrics(db: Session) -> Dict[str, Dict]:
    suppliers = db.query(Supplier).all()
    deliveries = db.query(SupplierDeliveryHistory).all()
    by_sup: Dict[str, List[SupplierDeliveryHistory]] = {}
    for d in deliveries:
        by_sup.setdefault(d.supplier_id, []).append(d)

    metrics: Dict[str, Dict] = {}
    for sup in suppliers:
        hist = by_sup.get(sup.id, [])
        total = len(hist)
        delivery_delays = [max((d.actual_date - d.promised_date).days, 0) for d in hist]
        on_time = sum(1 for delay in delivery_delays if delay == 0)
        late = total - on_time
        late_delays = [delay for delay in delivery_delays if delay > 0]
        reliability = round((on_time / total) * 100.0, 1) if total > 0 else None
        avg_delay = round(sum(late_delays) / len(late_delays), 1) if late_delays else None
        metrics[sup.id] = {
            "total_deliveries": total,
            "on_time_deliveries": on_time,
            "late_deliveries": late,
            "reliability_pct": reliability,
            "avg_delay_days": avg_delay,
        }
    return metrics


def build_snapshot_from_db(db: Session):
    cfg = get_system_config(db)
    sup_metrics = compute_supplier_metrics(db)

    suppliers: Dict[str, SupplierState] = {}
    for s in db.query(Supplier).all():
        m = sup_metrics.get(s.id, {})
        suppliers[s.id] = SupplierState(
            id=s.id,
            name=s.name,
            lead_time_days=s.lead_time_days,
            status=s.status,
            reliability_pct=m.get("reliability_pct", 100.0),
        )

    shipments: List[ShipState] = [
        ShipState(
            id=sh.id,
            supplier_id=sh.supplier_id,
            material_id=sh.material_id,
            quantity=sh.quantity,
            expected_date=sh.expected_date,
            original_date=sh.original_date,
            delay_days=sh.delay_days,
            status=sh.status,
        )
        for sh in db.query(IncomingShipment).all()
    ]

    materials: Dict[str, MatState] = {}
    for mat in db.query(Material).all():
        active_ships = [
            sh
            for sh in shipments
            if sh.material_id == mat.id
            and sh.status in ("IN_TRANSIT", "DELAYED")
            and (sh.supplier_id not in suppliers or suppliers[sh.supplier_id].status != "UNAVAILABLE")
        ]
        incoming_qty = round(sum(sh.quantity for sh in active_ships), 2)
        earliest_date = min(
            (sh.expected_date for sh in active_ships if sh.expected_date is not None),
            default=None,
        )
        materials[mat.id] = MatState(
            id=mat.id,
            name=mat.name,
            category=mat.category,
            unit=mat.unit,
            on_hand=mat.on_hand,
            safety_stock=mat.safety_stock,
            overstock_threshold=mat.overstock_threshold,
            unit_cost=mat.unit_cost,
            supplier_id=mat.supplier_id,
            alternative_supplier_id=mat.alternative_supplier_id,
            system_recorded_on_hand=mat.system_recorded_on_hand,
            incoming=incoming_qty,
            allocated=mat.allocated,
            expected_incoming_date=earliest_date,
        )

    products: Dict[str, ProdState] = {
        p.id: ProdState(
            id=p.id,
            name=p.name,
            production_duration_days=p.production_duration_days,
        )
        for p in db.query(Product).all()
    }

    bom_items: List[BomState] = [
        BomState(
            product_id=b.product_id,
            material_id=b.material_id,
            quantity_per_unit=b.quantity_per_unit,
        )
        for b in db.query(BOMItem).all()
    ]

    orders: List[OrderState] = [
        OrderState(
            id=o.id,
            customer_name=o.customer_name,
            product_id=o.product_id,
            quantity=o.quantity,
            order_date=o.order_date,
            crd=o.crd,
            priority=o.priority,
            priority_label=o.priority_label,
            status=o.status,
        )
        for o in db.query(CustomerOrder).all()
    ]

    return cfg, suppliers, shipments, materials, products, bom_items, orders


def recalculate_system(
    db: Session,
    actor_name: str = "System Engine",
    actor_role: str = "Allocation & Risk Engine",
    record_audit: bool = False,
) -> Dict:
    """
    Runs deterministic allocation + CRD delivery risk recalculation and persists results to SQLite.
    Also synchronizes proactive system alerts.
    """
    cfg, suppliers, shipments, materials, products, bom_items, orders = build_snapshot_from_db(db)

    evaluations, total_alloc_by_mat, total_demand_by_mat = evaluate_all_orders(
        orders=orders,
        products=products,
        bom_items=bom_items,
        materials=materials,
        shipments=shipments,
        suppliers=suppliers,
        reference_date=cfg.reference_date,
        watch_buffer_days=cfg.watch_buffer_days,
    )

    # Update materials incoming/allocated/expected_incoming_date
    db_materials = {m.id: m for m in db.query(Material).all()}
    for mat_id, m_state in materials.items():
        db_m = db_materials.get(mat_id)
        if db_m:
            db_m.incoming = m_state.incoming
            db_m.allocated = round(total_alloc_by_mat.get(mat_id, 0.0), 2)
            db_m.expected_incoming_date = m_state.expected_incoming_date

    # Replace OrderAllocation records cleanly
    db.query(OrderAllocation).delete()

    db_orders = {o.id: o for o in db.query(CustomerOrder).all()}
    summary_counts = {"ON_TRACK": 0, "WATCH": 0, "HIGH_RISK": 0}

    for order_id, ev in evaluations.items():
        db_o = db_orders.get(order_id)
        if not db_o:
            continue
        db_o.allocated_units = ev.allocated_units
        db_o.material_coverage_pct = ev.material_coverage_pct
        db_o.shortage_units = ev.shortage_units
        db_o.material_availability_date = ev.material_availability_date
        db_o.projected_ship_date = ev.projected_ship_date
        db_o.delay_days = ev.delay_days
        db_o.uncertainty_flag = ev.uncertainty_flag
        db_o.uncertainty_reason = ev.uncertainty_reason
        db_o.risk_level = ev.risk_level
        db_o.risk_reason = ev.risk_reason
        db_o.recommended_action = ev.recommended_action
        db_o.affected_materials_json = json.dumps(ev.affected_materials)

        if db_o.status not in ("CANCELLED", "COMPLETED"):
            if ev.allocated_units >= db_o.quantity:
                if db_o.status == "PARTIAL":
                    db_o.status = "OPEN"
            elif ev.allocated_units > 0:
                db_o.status = "PARTIAL"

        summary_counts[ev.risk_level] = summary_counts.get(ev.risk_level, 0) + 1

        for line in ev.allocations:
            db.add(
                OrderAllocation(
                    order_id=line.order_id,
                    material_id=line.material_id,
                    required_qty=line.required_qty,
                    allocated_on_hand=line.allocated_on_hand,
                    allocated_incoming=line.allocated_incoming,
                    allocated_qty=line.allocated_qty,
                    shortage_qty=line.shortage_qty,
                    available_by_date=line.available_by_date,
                    status=line.status,
                    reasoning=line.reasoning,
                )
            )

    if record_audit:
        db.add(
            AuditLog(
                action="ALLOCATION_AND_RISK_RECALCULATED",
                actor_name=actor_name,
                actor_role=actor_role,
                entity_type="System",
                entity_id="ENGINE",
                previous_value=None,
                new_value=json.dumps(summary_counts),
                description=(
                    f"Recalculated deterministic allocations & CRD risks across {len(evaluations)} active orders: "
                    f"{summary_counts['ON_TRACK']} on track, {summary_counts['WATCH']} watch, "
                    f"{summary_counts['HIGH_RISK']} high risk."
                ),
            )
        )

    db.commit()

    # Sync proactive alerts
    from .event_engine import sync_system_alerts

    sync_system_alerts(db)

    return {
        "orders_evaluated": len(evaluations),
        "risk_summary": summary_counts,
        "total_demand_by_material": total_demand_by_mat,
    }


def reset_allocations(db: Session, actor_name: str, actor_role: str) -> Dict:
    db.query(OrderAllocation).delete()
    for m in db.query(Material).all():
        m.allocated = 0.0
    for o in db.query(CustomerOrder).all():
        if o.status not in ("CANCELLED", "COMPLETED"):
            o.allocated_units = 0.0
            o.material_coverage_pct = 0.0
            o.shortage_units = float(o.quantity)
            o.material_availability_date = None
            o.projected_ship_date = None
            o.delay_days = 0
            o.uncertainty_flag = True
            o.uncertainty_reason = "Allocations were reset; run allocation engine to recalculate."
            o.risk_level = "WATCH"
            o.risk_reason = "Allocations have not been executed since reset."
            o.recommended_action = "Execute allocation engine."
    db.add(
        AuditLog(
            action="ALLOCATIONS_RESET",
            actor_name=actor_name,
            actor_role=actor_role,
            entity_type="AllocationEngine",
            entity_id="ALL",
            previous_value="Allocated",
            new_value="Reset to 0",
            description="All material allocations were reset to zero pending recalculation.",
        )
    )
    db.commit()
    return {"status": "reset", "message": "Allocations reset. Execute allocation engine to re-allocate."}


def compute_warehouse_transfers(db: Session) -> List[Dict]:
    """
    Detects shortages at Main Plant (WH-MAIN) where another warehouse (WH-NORTH, WH-WEST)
    has excess stock above its own safety stock, and recommends internal transfers before external POs.
    """
    materials = {m.id: m for m in db.query(Material).all()}
    wh_rows = db.query(WarehouseStock).all()
    by_mat: Dict[str, List[WarehouseStock]] = {}
    for r in wh_rows:
        by_mat.setdefault(r.material_id, []).append(r)

    # Calculate uncovered shortage per material from OrderAllocation
    allocs = db.query(OrderAllocation).filter(OrderAllocation.shortage_qty > 0).all()
    shortage_by_mat: Dict[str, float] = {}
    orders_by_mat: Dict[str, List[str]] = {}
    for a in allocs:
        shortage_by_mat[a.material_id] = shortage_by_mat.get(a.material_id, 0.0) + a.shortage_qty
        orders_by_mat.setdefault(a.material_id, [])
        if a.order_id not in orders_by_mat[a.material_id]:
            orders_by_mat[a.material_id].append(a.order_id)

    recommendations: List[Dict] = []
    for mat_id, mat in materials.items():
        rows = by_mat.get(mat_id, [])
        main_row = next((r for r in rows if r.warehouse_id == "WH-MAIN"), None)
        uncovered = shortage_by_mat.get(mat_id, 0.0)
        main_deficit = max(uncovered, max(0.0, mat.safety_stock - mat.on_hand))
        if main_deficit <= 0 or not main_row:
            continue

        for other in rows:
            if other.warehouse_id == "WH-MAIN":
                continue
            excess = round(other.on_hand - other.safety_stock, 2)
            if excess > 0:
                transfer_qty = round(min(excess, main_deficit), 2)
                if transfer_qty > 0:
                    recommendations.append(
                        {
                            "material_id": mat_id,
                            "material_name": mat.name,
                            "unit": mat.unit,
                            "from_warehouse_id": other.warehouse_id,
                            "from_warehouse_name": other.warehouse_name,
                            "to_warehouse_id": "WH-MAIN",
                            "to_warehouse_name": main_row.warehouse_name,
                            "available_excess": excess,
                            "recommended_transfer_qty": transfer_qty,
                            "estimated_transfer_days": other.transfer_time_days,
                            "affected_orders": orders_by_mat.get(mat_id, []),
                            "estimated_cost_savings": round(transfer_qty * mat.unit_cost * 0.15, 2),
                            "reason": (
                                f"{other.warehouse_name} holds {other.on_hand:g} {mat.unit} "
                                f"({excess:g} above safety stock). Transferring {transfer_qty:g} {mat.unit} "
                                f"in {other.transfer_time_days}d avoids external lead-time delay."
                            ),
                        }
                    )
    return recommendations
