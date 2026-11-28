from __future__ import annotations

import json
import logging
import os
import re
from typing import Any, Dict, List, Optional
import httpx
from sqlalchemy.orm import Session

from ..models import (
    Alert,
    BOMItem,
    CustomerOrder,
    IncomingShipment,
    Material,
    OrderAllocation,
    Product,
    PurchaseOrder,
    Supplier,
)
from ..schemas import SimulationRequest
from .core import compute_material_health
from .po_engine import generate_po_recommendations
from .recalc import compute_supplier_metrics, compute_warehouse_transfers, get_system_config
from .simulator_engine import run_what_if_simulation

logger = logging.getLogger(__name__)


# ==============================================================================
# 12 Grounded Backend Agent Tool Functions
# ==============================================================================

def get_inventory_status(db: Session, material_id: Optional[str] = None) -> Dict[str, Any]:
    q = db.query(Material)
    if material_id:
        q = q.filter(Material.id == material_id.upper())
    mats = q.all()
    alloc_rows = db.query(OrderAllocation).all()
    demand_map: Dict[str, float] = {}
    for a in alloc_rows:
        demand_map[a.material_id] = demand_map.get(a.material_id, 0.0) + a.required_qty

    items = []
    for m in mats:
        net_avail = round(m.on_hand + m.incoming - m.allocated, 2)
        health = "HEALTHY"
        if m.on_hand <= 0 or net_avail < 0 or m.on_hand < m.safety_stock * 0.5:
            health = "CRITICAL"
        elif m.on_hand < m.safety_stock or net_avail < m.safety_stock * 0.5:
            health = "LOW_STOCK"
        elif m.on_hand > m.overstock_threshold and demand_map.get(m.id, 0.0) < m.on_hand * 0.4:
            health = "OVERSTOCKED"

        items.append(
            {
                "material_id": m.id,
                "name": m.name,
                "category": m.category,
                "unit": m.unit,
                "on_hand": m.on_hand,
                "incoming": m.incoming,
                "allocated": m.allocated,
                "net_availability": net_avail,
                "safety_stock": m.safety_stock,
                "total_demand": round(demand_map.get(m.id, 0.0), 2),
                "health": health,
                "supplier_id": m.supplier_id,
                "expected_incoming_date": m.expected_incoming_date.isoformat() if m.expected_incoming_date else None,
            }
        )
    return {"count": len(items), "materials": items}


def get_order_status(db: Session, order_id: Optional[str] = None) -> Dict[str, Any]:
    q = db.query(CustomerOrder).filter(CustomerOrder.status != "CANCELLED")
    if order_id:
        q = q.filter(CustomerOrder.id == order_id.upper())
    orders = q.order_by(CustomerOrder.crd.asc()).all()
    products = {p.id: p for p in db.query(Product).all()}
    res = []
    for o in orders:
        p = products.get(o.product_id)
        res.append(
            {
                "order_id": o.id,
                "customer_name": o.customer_name,
                "product_id": o.product_id,
                "product_name": p.name if p else o.product_id,
                "quantity": o.quantity,
                "crd": o.crd.isoformat(),
                "priority": o.priority_label,
                "status": o.status,
                "allocated_units": o.allocated_units,
                "shortage_units": o.shortage_units,
                "material_coverage_pct": o.material_coverage_pct,
                "projected_ship_date": o.projected_ship_date.isoformat() if o.projected_ship_date else "TBD (Uncertain)",
                "delay_days": o.delay_days,
                "risk_level": o.risk_level,
                "risk_reason": o.risk_reason,
                "recommended_action": o.recommended_action,
                "affected_materials": json.loads(o.affected_materials_json or "[]"),
            }
        )
    return {"count": len(res), "orders": res}


def get_material_requirements(db: Session, material_id: Optional[str] = None) -> Dict[str, Any]:
    q = db.query(OrderAllocation)
    if material_id:
        q = q.filter(OrderAllocation.material_id == material_id.upper())
    rows = q.all()
    materials = {m.id: m for m in db.query(Material).all()}
    orders = {o.id: o for o in db.query(CustomerOrder).all()}
    grouped: Dict[str, Dict] = {}
    for r in rows:
        m = materials.get(r.material_id)
        o = orders.get(r.order_id)
        entry = grouped.setdefault(
            r.material_id,
            {
                "material_id": r.material_id,
                "material_name": m.name if m else r.material_id,
                "unit": m.unit if m else "pcs",
                "total_required": 0.0,
                "total_allocated": 0.0,
                "total_shortage": 0.0,
                "affected_orders": [],
            },
        )
        entry["total_required"] = round(entry["total_required"] + r.required_qty, 2)
        entry["total_allocated"] = round(entry["total_allocated"] + r.allocated_qty, 2)
        entry["total_shortage"] = round(entry["total_shortage"] + r.shortage_qty, 2)
        entry["affected_orders"].append(
            {
                "order_id": r.order_id,
                "crd": o.crd.isoformat() if o else "",
                "required_qty": r.required_qty,
                "allocated_qty": r.allocated_qty,
                "shortage_qty": r.shortage_qty,
                "status": r.status,
            }
        )
    return {"requirements": list(grouped.values())}


def get_supplier_status(db: Session, supplier_id: Optional[str] = None) -> Dict[str, Any]:
    metrics = compute_supplier_metrics(db)
    q = db.query(Supplier)
    if supplier_id:
        q = q.filter(Supplier.id == supplier_id.upper())
    suppliers = q.all()
    shipments = db.query(IncomingShipment).filter(IncomingShipment.status.in_(["IN_TRANSIT", "DELAYED"])).all()
    orders = db.query(CustomerOrder).filter(CustomerOrder.risk_level.in_(["HIGH_RISK", "WATCH"]), CustomerOrder.status != "CANCELLED").all()
    mats = {m.id: m for m in db.query(Material).all()}

    res = []
    for s in suppliers:
        m = metrics.get(s.id, {})
        sup_shps = [sh for sh in shipments if sh.supplier_id == s.id]
        delayed_shps = [sh for sh in sup_shps if sh.status == "DELAYED"]
        sup_mat_ids = {mat.id for mat in mats.values() if mat.supplier_id == s.id}
        impacted_orders = []
        for o in orders:
            aff = json.loads(o.affected_materials_json or "[]")
            if any(item.get("material_id") in sup_mat_ids and item.get("shortage_qty", 0) > 0 for item in aff) or any(
                sh.material_id in [item.get("material_id") for item in aff] for sh in delayed_shps
            ):
                impacted_orders.append(o.id)

        res.append(
            {
                "supplier_id": s.id,
                "name": s.name,
                "status": s.status,
                "lead_time_days": s.lead_time_days,
                "reliability_pct": m.get("reliability_pct", 100.0),
                "total_deliveries": m.get("total_deliveries", 0),
                "late_deliveries": m.get("late_deliveries", 0),
                "pending_shipments": len(sup_shps),
                "delayed_shipments": len(delayed_shps),
                "impacted_at_risk_orders": impacted_orders,
            }
        )
    res.sort(key=lambda x: (-len(x["impacted_at_risk_orders"]), x["reliability_pct"]))
    return {"suppliers": res}


def calculate_order_risk(db: Session, order_id: Optional[str] = None) -> Dict[str, Any]:
    data = get_order_status(db, order_id)
    at_risk = [o for o in data["orders"] if o["risk_level"] in ("HIGH_RISK", "WATCH")]
    return {
        "total_active": len(data["orders"]),
        "high_risk_count": sum(1 for o in data["orders"] if o["risk_level"] == "HIGH_RISK"),
        "watch_count": sum(1 for o in data["orders"] if o["risk_level"] == "WATCH"),
        "on_track_count": sum(1 for o in data["orders"] if o["risk_level"] == "ON_TRACK"),
        "at_risk_orders": at_risk[:15],
    }


def get_critical_shortages(db: Session) -> Dict[str, Any]:
    inv = get_inventory_status(db)["materials"]
    reqs = {r["material_id"]: r for r in get_material_requirements(db)["requirements"]}
    critical = []
    for m in inv:
        r = reqs.get(m["material_id"], {})
        shortage = r.get("total_shortage", 0.0)
        if m["health"] in ("CRITICAL", "LOW_STOCK") or shortage > 0:
            critical.append(
                {
                    **m,
                    "uncovered_order_shortage": shortage,
                    "affected_orders": [ao["order_id"] for ao in r.get("affected_orders", []) if ao["shortage_qty"] > 0],
                }
            )
    critical.sort(key=lambda x: (-x["uncovered_order_shortage"], x["net_availability"]))
    return {"count": len(critical), "shortages": critical}


def get_alerts(db: Session) -> Dict[str, Any]:
    alerts = (
        db.query(Alert)
        .filter(Alert.status.in_(["ACTIVE", "ACKNOWLEDGED"]))
        .order_by(Alert.created_at.desc())
        .all()
    )
    return {
        "active_count": len(alerts),
        "alerts": [
            {
                "id": a.id,
                "type": a.alert_type,
                "severity": a.severity,
                "title": a.title,
                "description": a.description,
                "material_id": a.material_id,
                "order_id": a.order_id,
                "recommended_action": a.recommended_action,
            }
            for a in alerts[:20]
        ],
    }


def get_backlog_summary(db: Session) -> Dict[str, Any]:
    orders = db.query(CustomerOrder).filter(CustomerOrder.status != "CANCELLED").all()
    products = {p.id: p for p in db.query(Product).all()}
    total_units = sum(o.quantity for o in orders)
    shortage_units = sum(o.shortage_units for o in orders)
    backlog_value = sum(o.quantity * (products[o.product_id].unit_price if o.product_id in products else 0) for o in orders)
    return {
        "active_orders": len(orders),
        "total_units": total_units,
        "allocated_units": round(sum(o.allocated_units for o in orders), 1),
        "shortage_units": round(shortage_units, 1),
        "backlog_value_usd": round(backlog_value, 2),
        "high_risk_orders": sum(1 for o in orders if o.risk_level == "HIGH_RISK"),
        "watch_orders": sum(1 for o in orders if o.risk_level == "WATCH"),
        "on_track_orders": sum(1 for o in orders if o.risk_level == "ON_TRACK"),
    }


def recommend_purchase_order(db: Session) -> Dict[str, Any]:
    recs = generate_po_recommendations(db)
    drafts = db.query(PurchaseOrder).filter(PurchaseOrder.status.in_(["DRAFT", "PENDING_APPROVAL"])).all()
    return {
        "recommendation_count": len(recs),
        "recommendations": recs[:10],
        "pending_human_approvals": [
            {
                "po_id": po.id,
                "material_id": po.material_id,
                "supplier_id": po.supplier_id,
                "ordered_qty": po.ordered_qty,
                "total_cost": po.total_cost,
                "status": po.status,
            }
            for po in drafts
        ],
    }


def simulate_supplier_delay(db: Session, supplier_id: Optional[str] = None, delay_days: int = 3) -> Dict[str, Any]:
    if not supplier_id:
        sup_data = get_supplier_status(db)["suppliers"]
        supplier_id = sup_data[0]["supplier_id"] if sup_data else None
    req = SimulationRequest(scenario_type="SUPPLIER_DELAY", supplier_id=supplier_id, delay_days=delay_days)
    return run_what_if_simulation(db, req)


def simulate_demand_spike(db: Session, product_id: Optional[str] = None, extra_quantity: int = 20) -> Dict[str, Any]:
    if not product_id:
        first_p = db.query(Product).first()
        product_id = first_p.id if first_p else None
    req = SimulationRequest(scenario_type="DEMAND_SPIKE", product_id=product_id, extra_quantity=extra_quantity)
    return run_what_if_simulation(db, req)


def generate_role_briefing(db: Session, role: str) -> Dict[str, Any]:
    backlog = get_backlog_summary(db)
    risks = calculate_order_risk(db)
    shortages = get_critical_shortages(db)
    suppliers = get_supplier_status(db)["suppliers"]
    po_recs = recommend_purchase_order(db)
    transfers = compute_warehouse_transfers(db)
    inv_all = get_inventory_status(db)["materials"]
    cfg = get_system_config(db)

    high_risk_list = [o for o in risks["at_risk_orders"] if o["risk_level"] == "HIGH_RISK"]
    watch_list = [o for o in risks["at_risk_orders"] if o["risk_level"] == "WATCH"]
    delayed_sups = [s for s in suppliers if s["delayed_shipments"] > 0 or s["reliability_pct"] < 85]

    norm_role = role.strip().lower()
    if "procurement" in norm_role:
        headline = (
            f"Procurement Focus: {len(shortages['shortages'])} materials constrained, "
            f"{len(po_recs['recommendations'])} replenishment recommendations, "
            f"{len(po_recs['pending_human_approvals'])} POs awaiting human approval."
        )
        bullets = [
            f"Top Critical Purchase: {po_recs['recommendations'][0]['material_id']} ({po_recs['recommendations'][0]['material_name']}) — recommend {po_recs['recommendations'][0]['recommended_qty']:g} {po_recs['recommendations'][0]['unit']} (${po_recs['recommendations'][0]['estimated_total_cost']:,.2f}) from {po_recs['recommendations'][0]['supplier_name']}."
            if po_recs["recommendations"]
            else "All active order material demand is currently covered.",
            f"Supplier Risk Leader: {suppliers[0]['name']} ({suppliers[0]['supplier_id']}) at {suppliers[0]['reliability_pct']}% reliability with {suppliers[0]['delayed_shipments']} delayed shipment(s), impacting {len(suppliers[0]['impacted_at_risk_orders'])} order(s)."
            if suppliers
            else "No active suppliers found.",
            f"Internal Warehouse Transfers: {len(transfers)} feasible inter-plant transfer(s) identified that can resolve shortages faster than external POs."
            if transfers
            else "No excess inter-warehouse stock available to offset current shortages.",
            f"Pending Approval Queue: {len(po_recs['pending_human_approvals'])} PO draft(s) require explicit manager sign-off (no autonomous supplier emails sent).",
        ]
        priorities = [
            f"Review & approve PO recommendation for {r['material_id']} (${r['estimated_total_cost']:,.0f})"
            for r in po_recs["recommendations"][:3]
        ]
    elif "factory" in norm_role:
        total_value = sum(m["on_hand"] * db.query(Material).get(m["material_id"]).unit_cost for m in inv_all)
        crit_count = sum(1 for m in inv_all if m["health"] == "CRITICAL")
        low_count = sum(1 for m in inv_all if m["health"] == "LOW_STOCK")
        otd_rate = round((backlog["on_track_orders"] / max(1, backlog["active_orders"])) * 100, 1)
        headline = (
            f"Plant Executive Snapshot: {otd_rate}% on-track CRD rate across {backlog['active_orders']} active orders "
            f"(${backlog['backlog_value_usd']:,.0f} backlog); {crit_count} critical & {low_count} low-stock materials."
        )
        bullets = [
            f"Inventory Health: {len(inv_all) - crit_count - low_count} healthy/overstocked vs {crit_count} critical and {low_count} low-stock SKUs (Feed status: {cfg.feed_status}).",
            f"Delivery Exposure: {backlog['high_risk_orders']} HIGH RISK and {backlog['watch_orders']} WATCH orders represent {backlog['shortage_units']:g} unallocated product units.",
            f"Supply Chain Bottleneck: {len(delayed_sups)} supplier(s) showing delays or <85% historical on-time performance.",
            f"Capital & Cost Impact: ${sum(r['estimated_total_cost'] for r in po_recs['recommendations']):,.2f} in recommended replenishment needed to restore safety buffers.",
        ]
        priorities = [
            f"Authorize urgent replenishment for {len(po_recs['recommendations'])} constrained materials",
            f"Protect {len(high_risk_list)} HIGH RISK customer commitments via re-allocation or transfers",
            "Resolve active stock discrepancy and quarantined telemetry alerts",
        ]
    else:  # Production Planner (default)
        headline = (
            f"Production Schedule Alert: {backlog['high_risk_orders']} orders at HIGH RISK and "
            f"{backlog['watch_orders']} on WATCH out of {backlog['active_orders']} active backlog orders."
        )
        top_ord = high_risk_list[0] if high_risk_list else (watch_list[0] if watch_list else None)
        bullets = [
            f"Highest Urgency Order: {top_ord['order_id']} ({top_ord['customer_name']}, CRD {top_ord['crd']}) — {top_ord['risk_reason']}"
            if top_ord
            else "All scheduled orders currently have 100% material coverage.",
            f"Material Bottlenecks: {', '.join(s['material_id'] + ' (-' + str(s['uncovered_order_shortage']) + ')' for s in shortages['shortages'][:4]) or 'None'}.",
            f"Allocation Coverage: {backlog['allocated_units']:g} of {backlog['total_units']:g} ordered units are covered by on-hand and timely incoming stock.",
            f"Quick Mitigation: {len(transfers)} internal warehouse transfer(s) can immediately unblock production lines."
            if transfers
            else "Run What-If Simulator before locking revised production dates for delayed orders.",
        ]
        priorities = [
            f"Re-sequence or unblock {o['order_id']} (CRD {o['crd']})" for o in high_risk_list[:3]
        ]

    return {
        "role": role,
        "headline": headline,
        "bullets": bullets,
        "top_priorities": priorities,
        "metrics": {
            "active_orders": backlog["active_orders"],
            "high_risk_orders": backlog["high_risk_orders"],
            "watch_orders": backlog["watch_orders"],
            "on_track_orders": backlog["on_track_orders"],
            "critical_shortages": len(shortages["shortages"]),
            "po_recommendations": len(po_recs["recommendations"]),
            "pending_approvals": len(po_recs["pending_human_approvals"]),
        },
    }


# ==============================================================================
# Grounded AI Agent Orchestrator (LLM Optional + Full Deterministic Tool Engine)
# ==============================================================================

def _build_deterministic_response(db: Session, message: str, role: str) -> Dict[str, Any]:
    q = message.lower().strip()
    tools_used: List[str] = []
    evidence_cards: List[Dict[str, Any]] = []
    actions: List[Dict[str, Any]] = []
    answer_lines: List[str] = []

    # Check if user asked about a specific order ID (e.g. ORD-101)
    ord_match = re.search(r"\b(ord-\d+)\b", q, re.IGNORECASE)
    mat_match = re.search(r"\b(mat-\d+)\b", q, re.IGNORECASE)

    if ord_match:
        oid = ord_match.group(1).upper()
        tools_used.append("get_order_status")
        res = get_order_status(db, oid)
        if not res["orders"]:
            answer_lines.append(f"Order **{oid}** was not found in active customer orders (it may be cancelled or does not exist).")
        else:
            o = res["orders"][0]
            answer_lines.append(
                f"### Order Analysis: {o['order_id']} ({o['customer_name']})\n"
                f"- **Product:** {o['product_name']} (`{o['product_id']}`) × **{o['quantity']}** units\n"
                f"- **Customer Request Date (CRD):** `{o['crd']}` | **Priority:** `{o['priority']}`\n"
                f"- **Allocation:** {o['allocated_units']:g} / {o['quantity']} units covered (**{o['material_coverage_pct']}%** BOM coverage, **{o['shortage_units']:g}** unit shortage)\n"
                f"- **Projected Ship Date:** `{o['projected_ship_date']}` | **Risk Level:** **{o['risk_level']}**\n"
                f"- **Root Cause:** {o['risk_reason']}"
            )
            short_mats = [m for m in o["affected_materials"] if m["shortage_qty"] > 0]
            if short_mats:
                evidence_cards.append({"title": f"Blocking Materials for {oid}", "items": short_mats})
                tools_used.append("recommend_purchase_order")
                recs = recommend_purchase_order(db)["recommendations"]
                for sm in short_mats:
                    rec = next((r for r in recs if r["material_id"] == sm["material_id"]), None)
                    if rec:
                        actions.append(
                            {
                                "type": "CREATE_PO_DRAFT",
                                "label": f"Draft PO: {rec['recommended_qty']:g} {rec['unit']} of {rec['material_id']} (${rec['estimated_total_cost']:,.2f})",
                                "payload": {
                                    "material_id": rec["material_id"],
                                    "supplier_id": rec["supplier_id"],
                                    "ordered_qty": rec["recommended_qty"],
                                    "affected_orders": rec["affected_orders"],
                                    "explanation": rec["explanation"],
                                },
                            }
                        )
            else:
                evidence_cards.append({"title": f"BOM Allocation Breakdown for {oid}", "items": o["affected_materials"]})

    elif mat_match or "steel" in q or "copper" in q or "aluminum" in q or "servo" in q or "chip" in q:
        tools_used.append("get_inventory_status")
        tools_used.append("get_material_requirements")
        inv = get_inventory_status(db)["materials"]
        target_mats = []
        if mat_match:
            mid = mat_match.group(1).upper()
            target_mats = [m for m in inv if m["material_id"] == mid]
        else:
            kw = next((k for k in ["steel", "copper", "aluminum", "servo", "chip", "plastic", "resin"] if k in q), "")
            target_mats = [m for m in inv if kw in m["name"].lower() or kw in m["category"].lower()]

        if not target_mats:
            answer_lines.append("No matching raw material was found in the current inventory catalog.")
        else:
            reqs = {r["material_id"]: r for r in get_material_requirements(db)["requirements"]}
            answer_lines.append("### Material Impact & Requirement Analysis")
            for m in target_mats[:4]:
                r = reqs.get(m["material_id"], {})
                aff_ords = r.get("affected_orders", [])
                short_ords = [ao["order_id"] for ao in aff_ords if ao["shortage_qty"] > 0]
                answer_lines.append(
                    f"- **{m['material_id']} — {m['name']}** (`{m['health']}`): On-Hand **{m['on_hand']:g}**, "
                    f"Incoming **{m['incoming']:g}**, Allocated **{m['allocated']:g}**, Net Availability **{m['net_availability']:g} {m['unit']}**.\n"
                    f"  - Total BOM Demand: **{r.get('total_required', 0):g} {m['unit']}** | Uncovered Shortage: **{r.get('total_shortage', 0):g} {m['unit']}**\n"
                    f"  - Impacted Shortage Orders: {', '.join(short_ords) if short_ords else 'None (fully covered)'}"
                )
            evidence_cards.append({"title": "Affected Material Positions", "items": target_mats[:4]})

    elif "delay" in q and ("what" in q or "if" in q or "simulate" in q or "day" in q):
        days_match = re.search(r"(\d+)\s*day", q)
        d_days = int(days_match.group(1)) if days_match else 3
        tools_used.append("simulate_supplier_delay")
        sim = simulate_supplier_delay(db, delay_days=d_days)
        answer_lines.append(
            f"### Simulated Supplier Delay (+{d_days} Days)\n"
            f"- **Scenario:** {sim['scenario_summary']}\n"
            f"- **Order Risk Shift:** HIGH RISK `{sim['before_risk_counts']['HIGH_RISK']}` → `{sim['after_risk_counts']['HIGH_RISK']}`, "
            f"WATCH `{sim['before_risk_counts']['WATCH']}` → `{sim['after_risk_counts']['WATCH']}`, "
            f"ON TRACK `{sim['before_risk_counts']['ON_TRACK']}` → `{sim['after_risk_counts']['ON_TRACK']}`\n"
            f"- **Impacted Orders:** {len(sim['impacted_orders'])} order(s) affected."
        )
        if sim["impacted_orders"]:
            evidence_cards.append({"title": f"Top Orders Impacted by +{d_days}d Delay", "items": sim["impacted_orders"][:6]})

    elif "supplier" in q and ("biggest" in q or "risk" in q or "worst" in q or "delay" in q or "status" in q):
        tools_used.append("get_supplier_status")
        sups = get_supplier_status(db)["suppliers"]
        top = sups[0] if sups else None
        answer_lines.append("### Supplier Risk & Reliability Ranking")
        if top:
            answer_lines.append(
                f"The largest delivery risk currently comes from **{top['name']} (`{top['supplier_id']}`)** "
                f"with **{top['reliability_pct']}%** historical on-time reliability ({top['late_deliveries']} late of {top['total_deliveries']} deliveries), "
                f"**{top['delayed_shipments']}** active delayed shipment(s), impacting **{len(top['impacted_at_risk_orders'])}** order(s): "
                f"{', '.join(top['impacted_at_risk_orders'][:8]) or 'None'}."
            )
        evidence_cards.append({"title": "Supplier Scorecard", "items": sups})

    elif "purchase" in q or "buy" in q or "po " in q or "replenish" in q or "saved" in q:
        tools_used.append("recommend_purchase_order")
        tools_used.append("get_critical_shortages")
        po_data = recommend_purchase_order(db)
        recs = po_data["recommendations"]
        answer_lines.append("### Today's Grounded Purchase Order Recommendations")
        if not recs:
            answer_lines.append("No uncovered demand or safety stock deficits require new purchase orders right now.")
        else:
            answer_lines.append(
                f"Based on uncovered BOM demand, target safety stock buffers, and timely incoming supply, "
                f"there are **{len(recs)}** recommended replenishment orders totaling **${sum(r['estimated_total_cost'] for r in recs):,.2f}**:"
            )
            for r in recs[:6]:
                answer_lines.append(
                    f"- **{r['material_id']} ({r['material_name']})**: Recommend **{r['recommended_qty']:g} {r['unit']}** "
                    f"from **{r['supplier_name']}** (${r['estimated_total_cost']:,.2f}, ETA `{r['expected_arrival']}`) — "
                    f"protects {', '.join(r['affected_orders'][:5]) or 'safety stock'}."
                )
                actions.append(
                    {
                        "type": "CREATE_PO_DRAFT",
                        "label": f"Draft PO for {r['material_id']} ({r['recommended_qty']:g} {r['unit']})",
                        "payload": {
                            "material_id": r["material_id"],
                            "supplier_id": r["supplier_id"],
                            "ordered_qty": r["recommended_qty"],
                            "affected_orders": r["affected_orders"],
                            "explanation": r["explanation"],
                        },
                    }
                )
            evidence_cards.append({"title": "Replenishment Calculations", "items": recs[:6]})

    elif "briefing" in q or "summarize" in q or "summary" in q or "situation" in q or "top 5" in q or "action" in q:
        target_role = role
        if "procurement" in q:
            target_role = "Procurement Manager"
        elif "production" in q:
            target_role = "Production Planner"
        elif "factory" in q:
            target_role = "Factory Manager"
        tools_used.append("generate_role_briefing")
        tools_used.append("get_alerts")
        brief = generate_role_briefing(db, target_role)
        answer_lines.append(f"### {target_role} Operational Briefing\n**{brief['headline']}**")
        for b in brief["bullets"]:
            answer_lines.append(f"- {b}")
        answer_lines.append("\n**Top Recommended Actions (Human Approval Required for POs):**")
        for idx, p in enumerate(brief["top_priorities"], 1):
            answer_lines.append(f"{idx}. {p}")
        evidence_cards.append({"title": "Live KPI Snapshot", "items": [brief["metrics"]]})

    elif "backlog" in q:
        tools_used.append("get_backlog_summary")
        tools_used.append("calculate_order_risk")
        b = get_backlog_summary(db)
        answer_lines.append(
            f"### Current Order Backlog Summary\n"
            f"- **Active Orders:** {b['active_orders']} ({b['total_units']:,} total ordered units, **${b['backlog_value_usd']:,.2f}** total value)\n"
            f"- **Allocated vs Shortage:** {b['allocated_units']:g} units covered | **{b['shortage_units']:g}** units uncovered\n"
            f"- **Risk Breakdown:** **{b['high_risk_orders']} HIGH RISK** | **{b['watch_orders']} WATCH** | **{b['on_track_orders']} ON TRACK**"
        )
        evidence_cards.append({"title": "Backlog Metrics", "items": [b]})

    elif "low" in q or "shortage" in q or "critical" in q:
        tools_used.append("get_critical_shortages")
        cs = get_critical_shortages(db)
        answer_lines.append(f"### Critical & Low-Stock Raw Materials ({cs['count']} Flagged)")
        for m in cs["shortages"][:8]:
            answer_lines.append(
                f"- **{m['material_id']} — {m['name']}** (`{m['health']}`): On-Hand `{m['on_hand']:g}`, "
                f"Net Avail `{m['net_availability']:g} {m['unit']}`, Safety `{m['safety_stock']:g}`, "
                f"Uncovered Order Shortage `{m['uncovered_order_shortage']:g}`."
            )
        evidence_cards.append({"title": "Critical Shortage Table", "items": cs["shortages"][:8]})

    else:
        # Default: Which orders are at risk of missing CRD?
        tools_used.append("calculate_order_risk")
        tools_used.append("get_critical_shortages")
        risks = calculate_order_risk(db)
        high_risk = [o for o in risks["at_risk_orders"] if o["risk_level"] == "HIGH_RISK"]
        answer_lines.append(
            f"### CRD Delivery Risk Overview\n"
            f"Out of **{risks['total_active']}** active orders, **{risks['high_risk_count']}** are **HIGH RISK** "
            f"and **{risks['watch_count']}** are on **WATCH** ({risks['on_track_count']} ON TRACK)."
        )
        for o in high_risk[:6]:
            answer_lines.append(
                f"- **{o['order_id']}** ({o['customer_name']}, CRD `{o['crd']}`, Priority `{o['priority']}`): "
                f"Projected ship `{o['projected_ship_date']}` — {o['risk_reason']}"
            )
        evidence_cards.append({"title": "Orders At Risk of Missing CRD", "items": risks["at_risk_orders"][:8]})

    answer_lines.append(
        "\n> *Note: All quantities, dates, and recommendations are computed directly from live database allocations. "
        "No purchase orders or supplier emails are executed without explicit human approval.*"
    )

    return {
        "mode": "DETERMINISTIC_GROUNDED_ENGINE",
        "answer": "\n".join(answer_lines),
        "tools_used": tools_used,
        "evidence_cards": evidence_cards,
        "recommended_actions": actions,
        "assumptions": [
            "Analysis uses the latest persisted operational database snapshot.",
            "Supplier lead times and reliability are historical estimates, not live commitments.",
            "No external action occurs until a human reviews and approves it.",
        ],
        "method_summary": [
            "Parsed the operational intent and entity identifiers.",
            f"Executed {len(tools_used)} data-grounded tool{'' if len(tools_used) == 1 else 's'}.",
            f"Returned {len(evidence_cards)} evidence section(s) and {len(actions)} proposed action(s).",
        ],
        "human_controls": [
            "Review evidence",
            "Request an alternative",
            "Edit a purchase-order draft",
            "Approve or reject",
        ],
    }


def _resolve_followup_entity(message: str, history: List[Dict[str, str]] | None) -> Optional[str]:
    if not history or re.search(r"\b(?:ord|mat)-\d+\b", message, re.IGNORECASE):
        return None
    if not re.search(
        r"\b(?:it|its|that|this|them|those|same|one|former|latter|again|next)\b|"
        r"\b(?:what about|tell me more|how can we fix|why is)\b",
        message,
        re.IGNORECASE,
    ):
        return None

    previous_user_turn = next(
        (turn for turn in reversed(history) if turn.get("role") == "user"),
        None,
    )
    if not previous_user_turn:
        return None
    match = re.search(r"\b(?:ord|mat)-\d+\b", previous_user_turn.get("content", ""), re.IGNORECASE)
    return match.group(0).upper() if match else None


def run_ai_agent(db: Session, message: str, role: str, history: List[Dict[str, str]] | None = None) -> Dict[str, Any]:
    """
    Runs the grounded AI Inventory Agent.
    1. Always gathers structured live backend context via deterministic tool calls.
    2. If OPENAI_API_KEY or GEMINI_API_KEY is configured, enhances explanation using the LLM grounded strictly in the retrieved backend JSON.
    3. Otherwise (or on API error), returns the complete deterministic grounded response so the agent works reliably with zero keys.
    """
    followup_entity = _resolve_followup_entity(message, history)
    if followup_entity:
        message = f"{message}\n[Follow-up context entity: {followup_entity}]"

    det = _build_deterministic_response(db, message, role)
    if followup_entity:
        det["method_summary"].insert(
            0,
            f"Resolved this follow-up using the previous user turn's entity: {followup_entity}.",
        )

    openai_key = os.getenv("OPENAI_API_KEY", "").strip()
    gemini_key = os.getenv("GEMINI_API_KEY", "").strip()

    if not openai_key and not gemini_key:
        return det

    # Gather compact live context for LLM grounding
    context_bundle = {
        "role": role,
        "backlog": get_backlog_summary(db),
        "critical_shortages": get_critical_shortages(db)["shortages"][:8],
        "at_risk_orders": calculate_order_risk(db)["at_risk_orders"][:10],
        "po_recommendations": recommend_purchase_order(db)["recommendations"][:6],
        "supplier_scorecard": get_supplier_status(db)["suppliers"],
        "deterministic_tool_findings": det["answer"],
    }

    system_prompt = (
        "You are StockWise AI, an industrial manufacturing inventory intelligence assistant. "
        "Answer ONLY using the provided live backend JSON context. Never invent quantities, dates, IDs, or supplier metrics. "
        "If data is missing, state it explicitly. Never claim to have sent supplier emails or approved POs autonomously. "
        f"Current user demo role: {role}."
    )
    user_prompt = f"User question: {message}\n\nGrounded Backend Data:\n{json.dumps(context_bundle, default=str)}"

    try:
        if openai_key:
            model = os.getenv("OPENAI_MODEL", "gpt-4o-mini")
            resp = httpx.post(
                "https://api.openai.com/v1/chat/completions",
                headers={"Authorization": f"Bearer {openai_key}", "Content-Type": "application/json"},
                json={
                    "model": model,
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": user_prompt},
                    ],
                    "temperature": 0.1,
                },
                timeout=20.0,
            )
            resp.raise_for_status()
            llm_text = resp.json()["choices"][0]["message"]["content"]
            det["answer"] = llm_text
            det["mode"] = f"LLM_GROUNDED ({model})"
            return det

        if gemini_key:
            model = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")
            resp = httpx.post(
                f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={gemini_key}",
                json={
                    "contents": [{"parts": [{"text": f"{system_prompt}\n\n{user_prompt}"}]}],
                    "generationConfig": {"temperature": 0.1},
                },
                timeout=20.0,
            )
            resp.raise_for_status()
            llm_text = resp.json()["candidates"][0]["content"]["parts"][0]["text"]
            det["answer"] = llm_text
            det["mode"] = f"LLM_GROUNDED ({model})"
            return det
    except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError) as exc:
        logger.warning(
            "LLM provider request failed; using deterministic grounded fallback (%s)",
            type(exc).__name__,
        )
        det["mode"] = "DETERMINISTIC_GROUNDED_FALLBACK"
        return det

    return det
