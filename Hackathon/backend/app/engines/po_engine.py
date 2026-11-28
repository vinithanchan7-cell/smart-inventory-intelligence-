from __future__ import annotations

import json
from datetime import date, datetime, timedelta
from typing import Dict, List
from sqlalchemy.orm import Session

from ..models import (
    AuditLog,
    BOMItem,
    CustomerOrder,
    IncomingShipment,
    Material,
    OrderAllocation,
    PurchaseOrder,
    Supplier,
)
from ..time_utils import utcnow_naive
from .recalc import get_system_config


def generate_po_recommendations(db: Session) -> List[Dict]:
    """
    Explainable replenishment formula:
      RECOMMENDED PURCHASE QUANTITY =
        MAX(0, REQUIRED DEMAND + TARGET BUFFER - USABLE AVAILABLE SUPPLY)
    where:
      - REQUIRED DEMAND = total BOM demand across active orders
      - TARGET BUFFER = safety_stock * target_buffer_multiplier
      - USABLE AVAILABLE SUPPLY = on_hand + incoming shipments and open POs arriving by the earliest shortage CRD
    """
    cfg = get_system_config(db)
    materials = db.query(Material).all()
    suppliers = {s.id: s for s in db.query(Supplier).all()}
    shipments = db.query(IncomingShipment).all()
    allocs = db.query(OrderAllocation).all()
    orders = {o.id: o for o in db.query(CustomerOrder).all()}

    demand_by_mat: Dict[str, float] = {}
    shortage_by_mat: Dict[str, float] = {}
    affected_orders_by_mat: Dict[str, List[str]] = {}
    earliest_shortage_crd: Dict[str, date] = {}

    for a in allocs:
        demand_by_mat[a.material_id] = demand_by_mat.get(a.material_id, 0.0) + a.required_qty
        if a.shortage_qty > 0:
            shortage_by_mat[a.material_id] = shortage_by_mat.get(a.material_id, 0.0) + a.shortage_qty
            affected_orders_by_mat.setdefault(a.material_id, [])
            if a.order_id not in affected_orders_by_mat[a.material_id]:
                affected_orders_by_mat[a.material_id].append(a.order_id)
            ord_obj = orders.get(a.order_id)
            if ord_obj:
                prev = earliest_shortage_crd.get(a.material_id)
                if prev is None or ord_obj.crd < prev:
                    earliest_shortage_crd[a.material_id] = ord_obj.crd

    # Approved POs create an incoming shipment, so count their quantity through the shipment only.
    approved_po_shipment_ids = set()
    linked_po_prefix = "Scheduled from approved "
    for shipment in shipments:
        if shipment.notes and shipment.notes.startswith(linked_po_prefix):
            linked_po_id = shipment.notes[len(linked_po_prefix):].split(" ", 1)[0]
            approved_po_shipment_ids.add(linked_po_id)

    open_po_qty: Dict[str, float] = {}
    for po in db.query(PurchaseOrder).filter(PurchaseOrder.status.in_(["PENDING_APPROVAL", "APPROVED"])).all():
        if po.status == "APPROVED" and po.id in approved_po_shipment_ids:
            continue
        cutoff_crd = earliest_shortage_crd.get(po.material_id)
        if cutoff_crd is not None and (po.expected_arrival is None or po.expected_arrival > cutoff_crd):
            continue
        open_po_qty[po.material_id] = open_po_qty.get(po.material_id, 0.0) + po.ordered_qty

    recommendations: List[Dict] = []
    for mat in materials:
        req_demand = round(demand_by_mat.get(mat.id, 0.0), 2)
        target_buffer = round(mat.safety_stock * cfg.target_buffer_multiplier, 2)
        shortage_qty = round(shortage_by_mat.get(mat.id, 0.0), 2)

        active_ships = [
            s
            for s in shipments
            if s.material_id == mat.id
            and s.status in ("IN_TRANSIT", "DELAYED")
            and (s.supplier_id not in suppliers or suppliers[s.supplier_id].status != "UNAVAILABLE")
        ]
        cutoff_crd = earliest_shortage_crd.get(mat.id)
        usable_incoming = sum(
            s.quantity
            for s in active_ships
            if cutoff_crd is None or (s.expected_date is not None and s.expected_date <= cutoff_crd)
        )
        usable_supply = round(mat.on_hand + usable_incoming + open_po_qty.get(mat.id, 0.0), 2)

        rec_qty = round(max(0.0, req_demand + target_buffer - usable_supply), 2)
        if rec_qty <= 0:
            continue

        sup = suppliers.get(mat.supplier_id) if mat.supplier_id else None
        if sup and sup.status == "UNAVAILABLE" and mat.alternative_supplier_id:
            sup = suppliers.get(mat.alternative_supplier_id)

        lead_days = sup.lead_time_days if sup else 7
        expected_arrival = cfg.reference_date + timedelta(days=lead_days)
        est_cost = round(rec_qty * mat.unit_cost, 2)
        affected_ords = affected_orders_by_mat.get(mat.id, [])

        formula_str = (
            f"MAX(0, Demand({req_demand:g}) + Buffer({target_buffer:g}) - "
            f"UsableSupply(OnHand {mat.on_hand:g} + TimelyIncoming {usable_incoming:g}"
            + (f" + OpenPO {open_po_qty.get(mat.id, 0.0):g}" if open_po_qty.get(mat.id, 0.0) > 0 else "")
            + f")) = {rec_qty:g} {mat.unit}"
        )

        explanation = (
            f"{mat.name} ({mat.id}) has {shortage_qty:g} {mat.unit} uncovered order shortage "
            f"and needs {target_buffer:g} {mat.unit} target safety buffer. "
            f"Ordering {rec_qty:g} {mat.unit} from {sup.name if sup else 'Default Supplier'} "
            f"(lead time {lead_days}d, ETA {expected_arrival.isoformat()}) covers demand and restores buffer."
        )

        recommendations.append(
            {
                "material_id": mat.id,
                "material_name": mat.name,
                "unit": mat.unit,
                "supplier_id": sup.id if sup else None,
                "supplier_name": sup.name if sup else "Unassigned",
                "shortage_qty": shortage_qty,
                "required_demand": req_demand,
                "target_buffer": target_buffer,
                "usable_supply": usable_supply,
                "recommended_qty": rec_qty,
                "unit_cost": mat.unit_cost,
                "estimated_total_cost": est_cost,
                "supplier_lead_time_days": lead_days,
                "expected_arrival": expected_arrival.isoformat(),
                "affected_orders": affected_ords,
                "formula_breakdown": formula_str,
                "explanation": explanation,
            }
        )

    recommendations.sort(key=lambda r: (-r["shortage_qty"], -r["estimated_total_cost"]))
    return recommendations


def create_po_draft(
    db: Session,
    material_id: str,
    supplier_id: str,
    ordered_qty: float,
    expected_arrival: date | None,
    status: str,
    affected_orders: List[str],
    explanation: str,
    actor_name: str,
    actor_role: str,
    formula_breakdown: str = "",
) -> PurchaseOrder:
    mat = db.query(Material).filter(Material.id == material_id).first()
    sup = db.query(Supplier).filter(Supplier.id == supplier_id).first()
    if not mat:
        raise ValueError(f"Material {material_id} not found")
    if not sup:
        raise ValueError(f"Supplier {supplier_id} not found")
    if status in ("APPROVED",):
        raise ValueError("PO cannot be created directly as APPROVED; human approval workflow is required.")

    cfg = get_system_config(db)
    if expected_arrival is None:
        expected_arrival = cfg.reference_date + timedelta(days=sup.lead_time_days)

    existing_ids = [r[0] for r in db.query(PurchaseOrder.id).all()]
    nums = [int(pid.split("-")[1]) for pid in existing_ids if "-" in pid and pid.split("-")[1].isdigit()]
    next_num = max(nums, default=1000) + 1
    po_id = f"PO-{next_num}"

    po = PurchaseOrder(
        id=po_id,
        material_id=mat.id,
        supplier_id=sup.id,
        recommended_qty=ordered_qty,
        ordered_qty=ordered_qty,
        unit_cost=mat.unit_cost,
        total_cost=round(ordered_qty * mat.unit_cost, 2),
        expected_arrival=expected_arrival,
        status=status if status in ("RECOMMENDATION", "DRAFT", "PENDING_APPROVAL") else "DRAFT",
        affected_orders_json=json.dumps(affected_orders),
        explanation=explanation or f"Replenishment draft for {mat.name} via {sup.name}.",
        formula_breakdown=formula_breakdown,
        created_by=f"{actor_name} ({actor_role})",
    )
    db.add(po)
    db.add(
        AuditLog(
            action="PO_DRAFT_CREATED",
            actor_name=actor_name,
            actor_role=actor_role,
            entity_type="PurchaseOrder",
            entity_id=po_id,
            previous_value=None,
            new_value=f"{ordered_qty:g} {mat.unit} of {mat.id} (${po.total_cost:,.2f}) [{po.status}]",
            description=f"Created purchase order draft {po_id} for {mat.name} from {sup.name}. No external supplier email sent.",
        )
    )
    db.commit()
    db.refresh(po)
    return po


def transition_po_approval(
    db: Session,
    po_id: str,
    decision: str,  # APPROVE, REJECT, CANCEL, SUBMIT
    actor_name: str,
    actor_role: str,
    confirmed: bool = True,
    reason: str | None = None,
) -> PurchaseOrder:
    po = db.query(PurchaseOrder).filter(PurchaseOrder.id == po_id).first()
    if not po:
        raise ValueError(f"PurchaseOrder {po_id} not found")
    if not confirmed:
        raise ValueError("Explicit human confirmation is required for PO approval actions.")

    prev_status = po.status
    if decision == "SUBMIT":
        if po.status not in ("RECOMMENDATION", "DRAFT"):
            raise ValueError(f"Cannot submit PO from status {po.status}")
        po.status = "PENDING_APPROVAL"
        action = "PO_SUBMITTED_FOR_APPROVAL"
        desc = f"Submitted {po_id} for human approval."
    elif decision == "APPROVE":
        if po.status not in ("RECOMMENDATION", "DRAFT", "PENDING_APPROVAL"):
            raise ValueError(f"Cannot approve PO from status {po.status}")
        po.status = "APPROVED"
        po.approved_by = f"{actor_name} ({actor_role})"
        po.approved_at = utcnow_naive()
        action = "PO_APPROVED"
        desc = (
            f"Explicitly approved {po_id} ({po.ordered_qty:g} units of {po.material_id}, "
            f"${po.total_cost:,.2f}). Approval recorded in audit trail; no external email sent."
        )
        # Create simulated incoming shipment reflecting approved PO (internal simulation record)
        cfg = get_system_config(db)
        existing_shps = [r[0] for r in db.query(IncomingShipment.id).all()]
        s_nums = [int(s.split("-")[1]) for s in existing_shps if "-" in s and s.split("-")[1].isdigit()]
        next_shp = f"SHP-{max(s_nums, default=200) + 1}"
        db.add(
            IncomingShipment(
                id=next_shp,
                supplier_id=po.supplier_id,
                material_id=po.material_id,
                quantity=po.ordered_qty,
                expected_date=po.expected_arrival,
                original_date=po.expected_arrival,
                delay_days=0,
                status="IN_TRANSIT",
                notes=f"Scheduled from approved {po.id} (internal planning record; external ERP dispatch held).",
            )
        )
    elif decision == "REJECT":
        if po.status in ("APPROVED", "CANCELLED"):
            raise ValueError(f"Cannot reject PO in status {po.status}")
        po.status = "REJECTED"
        po.rejection_reason = reason or "Rejected during procurement review."
        action = "PO_REJECTED"
        desc = f"Rejected {po_id}. Reason: {po.rejection_reason}"
    elif decision == "CANCEL":
        if po.status == "APPROVED":
            raise ValueError("Cannot cancel an already approved PO via quick action.")
        po.status = "CANCELLED"
        action = "PO_CANCELLED"
        desc = f"Cancelled {po_id}."
    else:
        raise ValueError(f"Unsupported PO decision: {decision}")

    db.add(
        AuditLog(
            action=action,
            actor_name=actor_name,
            actor_role=actor_role,
            entity_type="PurchaseOrder",
            entity_id=po.id,
            previous_value=prev_status,
            new_value=po.status,
            description=desc,
        )
    )
    db.commit()
    db.refresh(po)
    return po
