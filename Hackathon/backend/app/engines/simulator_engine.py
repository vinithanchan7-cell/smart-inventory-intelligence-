from __future__ import annotations

import copy
import json
from datetime import timedelta
from typing import Dict, List
from sqlalchemy.orm import Session

from ..models import AuditLog, CustomerOrder, IncomingShipment, Material, Supplier
from ..schemas import CoplanPreviewRequest, SimulationRequest
from .core import ShipState, evaluate_all_orders
from .recalc import build_snapshot_from_db, recalculate_system


def run_what_if_simulation(db: Session, req: SimulationRequest) -> Dict:
    """
    Non-destructive What-If Simulator using the real deterministic allocation & risk engine.
    Only modifies the database if req.apply_changes is True.
    """
    cfg, suppliers, shipments, materials, products, bom_items, orders = build_snapshot_from_db(db)

    # Baseline evaluation (Before)
    base_evals, base_alloc, base_demand = evaluate_all_orders(
        orders=orders,
        products=products,
        bom_items=bom_items,
        materials=materials,
        shipments=shipments,
        suppliers=suppliers,
        reference_date=cfg.reference_date,
        watch_buffer_days=cfg.watch_buffer_days,
    )

    # Clone state for Scenario (After)
    sim_suppliers = copy.deepcopy(suppliers)
    sim_shipments = copy.deepcopy(shipments)
    sim_materials = copy.deepcopy(materials)
    sim_orders = copy.deepcopy(orders)

    scenario_summary = ""
    recommended_actions: List[str] = []

    if req.scenario_type == "SUPPLIER_DELAY":
        d_days = max(1, req.delay_days or 3)
        affected_shps = [
            s
            for s in sim_shipments
            if s.status in ("IN_TRANSIT", "DELAYED")
            and (not req.shipment_id or s.id == req.shipment_id)
            and (not req.supplier_id or s.supplier_id == req.supplier_id)
        ]
        for s in affected_shps:
            if s.expected_date:
                s.expected_date = s.expected_date + timedelta(days=d_days)
            s.delay_days += d_days
            s.status = "DELAYED"
        sup_name = sim_suppliers[req.supplier_id].name if req.supplier_id in sim_suppliers else "Selected Supplier"
        scenario_summary = (
            f"Simulated +{d_days} day(s) delay on {len(affected_shps)} shipment(s) from {sup_name}."
        )
        recommended_actions.append(
            f"Expedite delayed shipments or source interim stock from alternative suppliers to save impacted CRDs."
        )

    elif req.scenario_type == "DEMAND_SPIKE":
        extra_qty = max(1, req.extra_quantity or 15)
        if req.order_id:
            target = next((o for o in sim_orders if o.id == req.order_id), None)
            if target:
                target.quantity += extra_qty
                scenario_summary = (
                    f"Simulated demand spike of +{extra_qty} units on order {target.id} ({target.product_id})."
                )
        if not scenario_summary:
            prod_id = req.product_id or next(iter(products.keys()))
            crd_val = req.hypothetical_crd or (cfg.reference_date + timedelta(days=5))
            sim_orders.append(
                OrderState(
                    id="ORD-SIM-999",
                    customer_name="Simulated Rush Demand",
                    product_id=prod_id,
                    quantity=extra_qty,
                    order_date=cfg.reference_date,
                    crd=crd_val,
                    priority=4,
                    priority_label="CRITICAL",
                    status="OPEN",
                )
            )
            scenario_summary = (
                f"Added hypothetical CRITICAL rush order ORD-SIM-999 for {extra_qty}x {prod_id} with CRD {crd_val.isoformat()}."
            )
        recommended_actions.append(
            "Review newly uncovered BOM material shortages and raise urgent replenishment drafts."
        )

    elif req.scenario_type == "STOCK_REDUCTION":
        mat_id = req.material_id or next(iter(sim_materials.keys()))
        mat = sim_materials.get(mat_id)
        if mat:
            red = min(mat.on_hand, max(0.0, req.reduction_qty or 25.0))
            mat.on_hand = round(mat.on_hand - red, 2)
            scenario_summary = (
                f"Simulated stock loss/quarantine of -{red:g} {mat.unit} on {mat.id} ({mat.name}); "
                f"on-hand drops to {mat.on_hand:g} {mat.unit}."
            )
            recommended_actions.append(
                f"Verify physical cycle count for {mat.id} and check inter-warehouse transfer availability."
            )

    elif req.scenario_type == "SUPPLIER_FAILURE":
        sup_id = req.supplier_id or next(iter(sim_suppliers.keys()))
        sup = sim_suppliers.get(sup_id)
        if sup:
            sup.status = "UNAVAILABLE"
            scenario_summary = (
                f"Simulated complete supplier outage for {sup.name} ({sup.id}). All in-transit deliveries blocked."
            )
            recommended_actions.append(
                f"Activate alternative suppliers immediately for materials sourced from {sup.name}."
            )

    elif req.scenario_type == "ALTERNATIVE_SUPPLIER":
        mat_id = req.material_id
        alt_id = req.alternative_supplier_id
        mat = sim_materials.get(mat_id) if mat_id else None
        alt_sup = sim_suppliers.get(alt_id) if alt_id else None
        if mat and alt_sup:
            old_sup = sim_suppliers.get(mat.supplier_id) if mat.supplier_id else None
            # Re-route delayed shipments of this material to alternative supplier lead time
            rerouted = 0
            for s in sim_shipments:
                if s.material_id == mat.id and s.status in ("IN_TRANSIT", "DELAYED"):
                    s.supplier_id = alt_sup.id
                    s.expected_date = cfg.reference_date + timedelta(days=alt_sup.lead_time_days)
                    s.delay_days = 0
                    s.status = "IN_TRANSIT"
                    rerouted += 1
            if rerouted == 0:
                sim_shipments.append(
                    type(sim_shipments[0])(
                        id="SHP-SIM-ALT",
                        supplier_id=alt_sup.id,
                        material_id=mat.id,
                        quantity=max(mat.safety_stock, 100.0),
                        expected_date=cfg.reference_date + timedelta(days=alt_sup.lead_time_days),
                        original_date=cfg.reference_date + timedelta(days=alt_sup.lead_time_days),
                        delay_days=0,
                        status="IN_TRANSIT",
                    )
                )
            lead_diff = (old_sup.lead_time_days - alt_sup.lead_time_days) if old_sup else 0
            scenario_summary = (
                f"Switched {mat.id} ({mat.name}) to alternative supplier {alt_sup.name} "
                f"(lead time {alt_sup.lead_time_days}d, reliability {alt_sup.reliability_pct}%, "
                f"{'saves ' + str(lead_diff) + 'd lead time' if lead_diff > 0 else 'lead delta ' + str(-lead_diff) + 'd'})."
            )
            recommended_actions.append(
                f"Approve PO switch to {alt_sup.name} if cost premium is acceptable to recover CRD commitments."
            )

    sim_evals, sim_alloc, sim_demand = evaluate_all_orders(
        orders=sim_orders,
        products=products,
        bom_items=bom_items,
        materials=sim_materials,
        shipments=sim_shipments,
        suppliers=sim_suppliers,
        reference_date=cfg.reference_date,
        watch_buffer_days=cfg.watch_buffer_days,
    )

    # Optional apply changes permanently
    applied = False
    if req.apply_changes:
        if req.scenario_type == "SUPPLIER_DELAY":
            d_days = max(1, req.delay_days or 3)
            q = db.query(IncomingShipment).filter(IncomingShipment.status.in_(["IN_TRANSIT", "DELAYED"]))
            if req.shipment_id:
                q = q.filter(IncomingShipment.id == req.shipment_id)
            if req.supplier_id:
                q = q.filter(IncomingShipment.supplier_id == req.supplier_id)
            for s in q.all():
                s.expected_date = s.expected_date + timedelta(days=d_days)
                s.delay_days += d_days
                s.status = "DELAYED"
            applied = True
        elif req.scenario_type == "STOCK_REDUCTION" and req.material_id:
            db_m = db.query(Material).filter(Material.id == req.material_id).first()
            if db_m:
                red = min(db_m.on_hand, max(0.0, req.reduction_qty or 25.0))
                db_m.on_hand = round(db_m.on_hand - red, 2)
                applied = True
        elif req.scenario_type == "SUPPLIER_FAILURE" and req.supplier_id:
            db_s = db.query(Supplier).filter(Supplier.id == req.supplier_id).first()
            if db_s:
                db_s.status = "UNAVAILABLE"
                applied = True

        if applied:
            db.commit()
            recalculate_system(db, actor_name=req.actor_name, actor_role=req.actor_role, record_audit=True)

    # Record simulation audit log
    simulation_audit = AuditLog(
        action="WHAT_IF_SIMULATION_APPLIED" if applied else "WHAT_IF_SIMULATION_RUN",
        actor_name=req.actor_name,
        actor_role=req.actor_role,
        entity_type="Simulation",
        entity_id=req.scenario_type,
        previous_value=None,
        new_value=scenario_summary,
        description=scenario_summary,
    )
    db.add(simulation_audit)
    db.commit()

    def _count_risk(ev_map):
        counts = {"ON_TRACK": 0, "WATCH": 0, "HIGH_RISK": 0}
        for e in ev_map.values():
            counts[e.risk_level] = counts.get(e.risk_level, 0) + 1
        return counts

    before_counts = _count_risk(base_evals)
    after_counts = _count_risk(sim_evals)

    # Compare impacted orders
    impacted_orders = []
    for oid, after_ev in sim_evals.items():
        before_ev = base_evals.get(oid)
        before_risk = before_ev.risk_level if before_ev else "NEW"
        before_ship = before_ev.projected_ship_date.isoformat() if before_ev and before_ev.projected_ship_date else "TBD"
        after_ship = after_ev.projected_ship_date.isoformat() if after_ev.projected_ship_date else "TBD"
        if (
            not before_ev
            or before_risk != after_ev.risk_level
            or before_ship != after_ship
            or abs((before_ev.shortage_units if before_ev else 0) - after_ev.shortage_units) > 0.01
        ):
            ord_obj = next((o for o in sim_orders if o.id == oid), None)
            blocking_materials = []
            if ord_obj:
                blocking_materials = [
                    {
                        "material_id": material["material_id"],
                        "material_name": material["material_name"],
                        "shortage_qty": material["shortage_qty"],
                        "unit": material["unit"],
                    }
                    for material in after_ev.affected_materials
                    if material["shortage_qty"] > 0
                    or (
                        material["available_by_date"]
                        and material["available_by_date"] > ord_obj.crd.isoformat()
                    )
                ]
            ship_delta_days = (
                (after_ev.projected_ship_date - before_ev.projected_ship_date).days
                if before_ev and before_ev.projected_ship_date and after_ev.projected_ship_date
                else None
            )
            impacted_orders.append(
                {
                    "order_id": oid,
                    "customer_name": ord_obj.customer_name if ord_obj else "Simulated",
                    "crd": ord_obj.crd.isoformat() if ord_obj else "",
                    "before_risk": before_risk,
                    "after_risk": after_ev.risk_level,
                    "before_ship_date": before_ship,
                    "after_ship_date": after_ship,
                    "before_shortage_units": before_ev.shortage_units if before_ev else 0,
                    "after_shortage_units": after_ev.shortage_units,
                    "ship_delta_days": ship_delta_days,
                    "blocking_materials": blocking_materials,
                    "reason": after_ev.risk_reason,
                }
            )

    # Material net availability comparison
    material_impacts = []
    for mid, m_after in sim_materials.items():
        m_before = materials[mid]
        b_inc = sum(
            s.quantity
            for s in shipments
            if s.material_id == mid
            and s.status in ("IN_TRANSIT", "DELAYED")
            and (s.supplier_id not in suppliers or suppliers[s.supplier_id].status != "UNAVAILABLE")
        )
        a_inc = sum(
            s.quantity
            for s in sim_shipments
            if s.material_id == mid
            and s.status in ("IN_TRANSIT", "DELAYED")
            and (s.supplier_id not in sim_suppliers or sim_suppliers[s.supplier_id].status != "UNAVAILABLE")
        )
        b_net = round(m_before.on_hand + b_inc - base_alloc.get(mid, 0.0), 2)
        a_net = round(m_after.on_hand + a_inc - sim_alloc.get(mid, 0.0), 2)
        b_dem = round(base_demand.get(mid, 0.0), 2)
        a_dem = round(sim_demand.get(mid, 0.0), 2)
        if b_net != a_net or b_dem != a_dem or m_before.on_hand != m_after.on_hand:
            material_impacts.append(
                {
                    "material_id": mid,
                    "material_name": m_after.name,
                    "unit": m_after.unit,
                    "before_net": b_net,
                    "after_net": a_net,
                    "before_demand": b_dem,
                    "after_demand": a_dem,
                    "delta_net": round(a_net - b_net, 2),
                }
            )

    shipment_impacts = []
    baseline_shipments = {shipment.id: shipment for shipment in shipments}
    for shipment in sim_shipments:
        before_shipment = baseline_shipments.get(shipment.id)
        before_supplier = suppliers.get(before_shipment.supplier_id) if before_shipment else None
        after_supplier = sim_suppliers.get(shipment.supplier_id)
        newly_blocked = bool(
            before_shipment
            and before_shipment.status in ("IN_TRANSIT", "DELAYED")
            and before_supplier
            and before_supplier.status != "UNAVAILABLE"
            and after_supplier
            and after_supplier.status == "UNAVAILABLE"
        )
        supplier_changed = bool(
            before_shipment and before_shipment.supplier_id != shipment.supplier_id
        )
        date_changed = bool(
            before_shipment and before_shipment.expected_date != shipment.expected_date
        )
        status_changed = bool(
            before_shipment and before_shipment.status != shipment.status
        )
        delay_changed = bool(
            before_shipment and before_shipment.delay_days != shipment.delay_days
        )
        if not (
            before_shipment is None
            or supplier_changed
            or date_changed
            or status_changed
            or delay_changed
            or newly_blocked
        ):
            continue

        material = sim_materials.get(shipment.material_id)
        if newly_blocked:
            impact_type = "BLOCKED"
        elif before_shipment is None:
            impact_type = "NEW"
        elif supplier_changed:
            impact_type = "REROUTED"
        elif date_changed or shipment.status == "DELAYED":
            impact_type = "DELAYED"
        else:
            impact_type = "UPDATED"

        shipment_impacts.append(
            {
                "shipment_id": shipment.id,
                "material_id": shipment.material_id,
                "material_name": material.name if material else shipment.material_id,
                "unit": material.unit if material else "",
                "quantity": shipment.quantity,
                "before_supplier_id": before_shipment.supplier_id if before_shipment else None,
                "before_supplier_name": before_supplier.name if before_supplier else None,
                "after_supplier_id": shipment.supplier_id,
                "after_supplier_name": after_supplier.name if after_supplier else shipment.supplier_id,
                "before_expected_date": (
                    before_shipment.expected_date.isoformat()
                    if before_shipment and before_shipment.expected_date
                    else None
                ),
                "after_expected_date": (
                    shipment.expected_date.isoformat() if shipment.expected_date else None
                ),
                "before_status": before_shipment.status if before_shipment else None,
                "after_status": shipment.status,
                "before_delay_days": before_shipment.delay_days if before_shipment else 0,
                "after_delay_days": shipment.delay_days,
                "impact": impact_type,
                "blocked": newly_blocked,
            }
        )

    risk_delta = after_counts["HIGH_RISK"] - before_counts["HIGH_RISK"]
    ai_narrative = (
        f"{scenario_summary} High-risk orders changed from {before_counts['HIGH_RISK']} to "
        f"{after_counts['HIGH_RISK']} ({risk_delta:+d}), with {len(impacted_orders)} order(s) "
        f"showing altered risk, ship date, or material shortage profiles."
    )

    return {
        "scenario_type": req.scenario_type,
        "applied_to_live_db": applied,
        "audit_id": simulation_audit.id,
        "scenario_summary": scenario_summary,
        "ai_explanation": ai_narrative,
        "before_risk_counts": before_counts,
        "after_risk_counts": after_counts,
        "impacted_orders": impacted_orders,
        "material_impacts": material_impacts,
        "shipment_impacts": shipment_impacts,
        "recommended_actions": recommended_actions,
    }


def run_coplan_preview(db: Session, req: CoplanPreviewRequest) -> Dict:
    cfg, suppliers, shipments, materials, products, bom_items, orders = build_snapshot_from_db(db)
    target_order = next((order for order in orders if order.id == req.order_id), None)
    material = materials.get(req.material_id)
    supplier = suppliers.get(req.supplier_id)

    if not target_order or target_order.status in ("CANCELLED", "COMPLETED"):
        raise ValueError(f"Active order {req.order_id} was not found")
    if not material:
        raise ValueError(f"Material {req.material_id} was not found")
    if not supplier:
        raise ValueError(f"Supplier {req.supplier_id} was not found")
    if not any(
        bom.product_id == target_order.product_id and bom.material_id == req.material_id
        for bom in bom_items
    ):
        raise ValueError(f"Material {req.material_id} is not in order {req.order_id}'s product BOM")
    if req.supplier_id not in (material.supplier_id, material.alternative_supplier_id):
        raise ValueError(f"Supplier {req.supplier_id} is not configured for material {req.material_id}")
    if supplier.status == "UNAVAILABLE":
        raise ValueError(f"Supplier {req.supplier_id} is unavailable")

    baseline_evaluations, baseline_allocations, _ = evaluate_all_orders(
        orders=orders,
        products=products,
        bom_items=bom_items,
        materials=materials,
        shipments=shipments,
        suppliers=suppliers,
        reference_date=cfg.reference_date,
        watch_buffer_days=cfg.watch_buffer_days,
    )
    simulated_shipments = list(shipments)
    expected_arrival = cfg.reference_date + timedelta(days=supplier.lead_time_days)
    if req.quantity > 0:
        simulated_shipments.append(
            ShipState(
                id=f"SIM-COPLAN-{req.order_id}-{req.material_id}",
                supplier_id=supplier.id,
                material_id=material.id,
                quantity=req.quantity,
                expected_date=expected_arrival,
                original_date=expected_arrival,
                delay_days=0,
                status="IN_TRANSIT",
            )
        )

    simulated_evaluations, simulated_allocations, _ = evaluate_all_orders(
        orders=orders,
        products=products,
        bom_items=bom_items,
        materials=materials,
        shipments=simulated_shipments,
        suppliers=suppliers,
        reference_date=cfg.reference_date,
        watch_buffer_days=cfg.watch_buffer_days,
    )
    before = baseline_evaluations[req.order_id]
    after = simulated_evaluations[req.order_id]
    before_material = next(
        (line for line in before.allocations if line.material_id == req.material_id), None
    )
    after_material = next(
        (line for line in after.allocations if line.material_id == req.material_id), None
    )
    baseline_ship_date = before.projected_ship_date.isoformat() if before.projected_ship_date else None
    simulated_ship_date = after.projected_ship_date.isoformat() if after.projected_ship_date else None

    def active_incoming(shipment_states):
        return sum(
            shipment.quantity
            for shipment in shipment_states
            if shipment.material_id == req.material_id
            and shipment.status in ("IN_TRANSIT", "DELAYED")
            and (
                shipment.supplier_id not in suppliers
                or suppliers[shipment.supplier_id].status != "UNAVAILABLE"
            )
        )

    before_net = round(
        material.on_hand
        + active_incoming(shipments)
        - baseline_allocations.get(req.material_id, 0.0),
        2,
    )
    after_net = round(
        material.on_hand
        + active_incoming(simulated_shipments)
        - simulated_allocations.get(req.material_id, 0.0),
        2,
    )

    changed_orders = []
    protected_orders = []
    for order in orders:
        baseline = baseline_evaluations.get(order.id)
        simulated = simulated_evaluations.get(order.id)
        if not baseline or not simulated:
            continue
        order_before_ship = baseline.projected_ship_date.isoformat() if baseline.projected_ship_date else None
        order_after_ship = simulated.projected_ship_date.isoformat() if simulated.projected_ship_date else None
        if (
            baseline.risk_level != simulated.risk_level
            or order_before_ship != order_after_ship
            or abs(baseline.shortage_units - simulated.shortage_units) > 0.01
        ):
            changed_orders.append(
                {
                    "order_id": order.id,
                    "customer_name": order.customer_name,
                    "before_risk": baseline.risk_level,
                    "after_risk": simulated.risk_level,
                    "before_ship_date": order_before_ship,
                    "after_ship_date": order_after_ship,
                }
            )
        if baseline.risk_level == "HIGH_RISK" and simulated.risk_level != "HIGH_RISK":
            protected_orders.append(order.id)

    audit_id = None
    if req.record_simulation:
        audit = AuditLog(
            action="AI_COPLAN_SIMULATION",
            actor_name=req.actor_name,
            actor_role=req.actor_role,
            entity_type="CustomerOrder",
            entity_id=req.order_id,
            previous_value=None,
            new_value=(
                f"material={req.material_id}, quantity={req.quantity:g} {material.unit}, "
                f"supplier={supplier.id}, ETA={expected_arrival.isoformat()}"
            ),
            description=(
                f"Simulated a proposed purchase for {req.order_id}. "
                "No inventory, order, supplier, or purchase-order records were changed."
            ),
        )
        db.add(audit)
        db.commit()
        audit_id = audit.id

    return {
        "order": {
            "id": target_order.id,
            "customer_name": target_order.customer_name,
            "product_id": target_order.product_id,
            "crd": target_order.crd.isoformat(),
        },
        "material": {
            "id": material.id,
            "name": material.name,
            "unit": material.unit,
            "on_hand": material.on_hand,
            "incoming": active_incoming(shipments),
            "allocated": baseline_allocations.get(req.material_id, 0.0),
            "net_before": before_net,
            "net_after": after_net,
            "unit_cost": material.unit_cost,
            "shortage_before": before_material.shortage_qty if before_material else 0.0,
            "shortage_after": after_material.shortage_qty if after_material else 0.0,
        },
        "supplier": {
            "id": supplier.id,
            "name": supplier.name,
            "status": supplier.status,
            "lead_time_days": supplier.lead_time_days,
            "reliability_pct": supplier.reliability_pct,
        },
        "quantity": req.quantity,
        "expected_arrival": expected_arrival.isoformat(),
        "baseline": {
            "risk_level": before.risk_level,
            "risk_reason": before.risk_reason,
            "material_availability_date": (
                before.material_availability_date.isoformat()
                if before.material_availability_date
                else None
            ),
            "projected_ship_date": baseline_ship_date,
            "delay_days": before.delay_days,
        },
        "simulated": {
            "risk_level": after.risk_level,
            "risk_reason": after.risk_reason,
            "material_availability_date": (
                after.material_availability_date.isoformat()
                if after.material_availability_date
                else None
            ),
            "projected_ship_date": simulated_ship_date,
            "delay_days": after.delay_days,
            "crd_protected": (
                after.projected_ship_date is not None
                and after.projected_ship_date <= target_order.crd
                and after.risk_level != "HIGH_RISK"
            ),
        },
        "changed_orders": changed_orders,
        "protected_order_ids": protected_orders,
        "audit_id": audit_id,
    }
