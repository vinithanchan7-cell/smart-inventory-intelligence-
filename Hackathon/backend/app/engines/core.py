from __future__ import annotations

import json
import math
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Dict, List, Optional, Tuple


PRIORITY_MAP = {"CRITICAL": 4, "HIGH": 3, "MEDIUM": 2, "LOW": 1}


@dataclass
class MatState:
    id: str
    name: str
    category: str
    unit: str
    on_hand: float
    safety_stock: float
    overstock_threshold: float
    unit_cost: float
    supplier_id: Optional[str]
    alternative_supplier_id: Optional[str]
    system_recorded_on_hand: Optional[float] = None
    incoming: float = 0.0
    allocated: float = 0.0
    expected_incoming_date: Optional[date] = None


@dataclass
class ShipState:
    id: str
    supplier_id: str
    material_id: str
    quantity: float
    expected_date: Optional[date]
    original_date: Optional[date]
    delay_days: int
    status: str  # IN_TRANSIT, DELAYED, RECEIVED, CANCELLED


@dataclass
class SupplierState:
    id: str
    name: str
    lead_time_days: int
    status: str
    reliability_pct: float


@dataclass
class ProdState:
    id: str
    name: str
    production_duration_days: Optional[int]


@dataclass
class BomState:
    product_id: str
    material_id: str
    quantity_per_unit: float


@dataclass
class OrderState:
    id: str
    customer_name: str
    product_id: str
    quantity: int
    order_date: date
    crd: date
    priority: int
    priority_label: str
    status: str


@dataclass
class AllocationLine:
    order_id: str
    material_id: str
    required_qty: float
    allocated_on_hand: float
    allocated_incoming: float
    allocated_qty: float
    shortage_qty: float
    available_by_date: Optional[date]
    status: str
    reasoning: str


@dataclass
class OrderEvaluation:
    order_id: str
    allocated_units: float
    material_coverage_pct: float
    shortage_units: float
    material_availability_date: Optional[date]
    projected_ship_date: Optional[date]
    delay_days: int
    uncertainty_flag: bool
    uncertainty_reason: Optional[str]
    risk_level: str
    risk_reason: str
    recommended_action: str
    affected_materials: List[Dict] = field(default_factory=list)
    allocations: List[AllocationLine] = field(default_factory=list)


def compute_material_health(mat: MatState, total_demand: float = 0.0) -> str:
    net_avail = mat.on_hand + mat.incoming - mat.allocated
    if mat.on_hand <= 0 or net_avail < 0 or mat.on_hand < mat.safety_stock * 0.5:
        return "CRITICAL"
    if mat.on_hand < mat.safety_stock or net_avail < mat.safety_stock * 0.5:
        return "LOW_STOCK"
    if mat.on_hand > mat.overstock_threshold and total_demand < mat.on_hand * 0.4:
        return "OVERSTOCKED"
    return "HEALTHY"


def compute_time_aware_availability(
    mat: MatState,
    shipments: List[ShipState],
    suppliers: Dict[str, SupplierState],
    target_date: date,
) -> Dict:
    active_ships = [
        s
        for s in shipments
        if s.material_id == mat.id
        and s.status in ("IN_TRANSIT", "DELAYED")
        and (s.supplier_id not in suppliers or suppliers[s.supplier_id].status != "UNAVAILABLE")
    ]
    total_incoming = sum(s.quantity for s in active_ships)
    arriving_in_time = sum(
        s.quantity
        for s in active_ships
        if s.expected_date is not None and s.expected_date <= target_date
    )
    basic_net = round(mat.on_hand + total_incoming - mat.allocated, 2)
    time_aware_net = round(mat.on_hand + arriving_in_time - mat.allocated, 2)
    return {
        "on_hand": round(mat.on_hand, 2),
        "total_incoming": round(total_incoming, 2),
        "arriving_by_target": round(arriving_in_time, 2),
        "allocated": round(mat.allocated, 2),
        "basic_net_availability": basic_net,
        "time_aware_net_availability": time_aware_net,
        "target_date": target_date.isoformat(),
    }


def evaluate_all_orders(
    orders: List[OrderState],
    products: Dict[str, ProdState],
    bom_items: List[BomState],
    materials: Dict[str, MatState],
    shipments: List[ShipState],
    suppliers: Dict[str, SupplierState],
    reference_date: date,
    watch_buffer_days: int = 2,
) -> Tuple[Dict[str, OrderEvaluation], Dict[str, float], Dict[str, float]]:
    """
    Deterministic allocation and CRD delivery risk engine.
    Sort order:
      1. Earliest CRD first
      2. Higher business priority
      3. Earliest order creation date
      4. Order ID ascending (deterministic tie-breaker)
    Returns:
      - evaluations: map of order_id -> OrderEvaluation
      - total_allocated_by_mat: map of material_id -> allocated qty
      - total_demand_by_mat: map of material_id -> total BOM demand across active orders
    """
    bom_by_product: Dict[str, List[BomState]] = {}
    for b in bom_items:
        bom_by_product.setdefault(b.product_id, []).append(b)

    active_orders = [o for o in orders if o.status not in ("CANCELLED", "COMPLETED")]
    sorted_orders = sorted(
        active_orders,
        key=lambda o: (o.crd, -o.priority, o.order_date, o.id),
    )

    on_hand_pool: Dict[str, float] = {m_id: max(0.0, m.on_hand) for m_id, m in materials.items()}

    # Build remaining incoming shipment pools per material sorted by expected_date ASC
    ship_pools: Dict[str, List[Dict]] = {}
    for s in shipments:
        if s.status in ("IN_TRANSIT", "DELAYED") and s.quantity > 0:
            sup = suppliers.get(s.supplier_id)
            if sup and sup.status == "UNAVAILABLE":
                continue
            ship_pools.setdefault(s.material_id, []).append(
                {
                    "shipment": s,
                    "remaining": float(s.quantity),
                }
            )
    for m_id in ship_pools:
        ship_pools[m_id].sort(
            key=lambda x: (x["shipment"].expected_date or date.max, x["shipment"].id)
        )

    total_allocated_by_mat: Dict[str, float] = {m_id: 0.0 for m_id in materials}
    total_demand_by_mat: Dict[str, float] = {m_id: 0.0 for m_id in materials}
    evaluations: Dict[str, OrderEvaluation] = {}

    for o in sorted_orders:
        prod = products.get(o.product_id)
        reqs = bom_by_product.get(o.product_id, [])

        if not reqs or not prod:
            evaluations[o.id] = OrderEvaluation(
                order_id=o.id,
                allocated_units=0.0,
                material_coverage_pct=0.0,
                shortage_units=float(o.quantity),
                material_availability_date=None,
                projected_ship_date=None,
                delay_days=0,
                uncertainty_flag=True,
                uncertainty_reason="Missing product or Bill of Materials definition.",
                risk_level="HIGH_RISK",
                risk_reason="Product BOM is missing; cannot verify material coverage.",
                recommended_action="Define BOM components for product before scheduling.",
            )
            continue

        order_lines: List[AllocationLine] = []
        affected_mats: List[Dict] = []
        latest_mat_avail_date: Optional[date] = reference_date
        has_uncovered_shortage = False
        has_missing_timing = False
        has_delayed_input = False
        has_low_reliability_supplier = False
        has_discrepancy = False
        buildable_units_list: List[float] = []
        total_req_qty_sum = 0.0
        total_alloc_qty_sum = 0.0
        risk_reasons: List[str] = []

        for bom in reqs:
            mat = materials.get(bom.material_id)
            if not mat:
                has_uncovered_shortage = True
                has_missing_timing = True
                risk_reasons.append(f"Missing material master record {bom.material_id}")
                continue

            req_qty = round(float(o.quantity) * float(bom.quantity_per_unit), 4)
            total_req_qty_sum += req_qty
            total_demand_by_mat[mat.id] = total_demand_by_mat.get(mat.id, 0.0) + req_qty

            if mat.system_recorded_on_hand is not None and abs(mat.system_recorded_on_hand - mat.on_hand) > 0.01:
                has_discrepancy = True

            # 1. Allocate from on-hand pool
            avail_oh = on_hand_pool.get(mat.id, 0.0)
            alloc_oh = min(req_qty, avail_oh)
            on_hand_pool[mat.id] = round(avail_oh - alloc_oh, 4)

            remaining_need = round(req_qty - alloc_oh, 4)
            alloc_inc = 0.0
            mat_ready_date: Optional[date] = reference_date if alloc_oh >= req_qty else None
            used_ship_notes: List[str] = []

            # 2. Allocate from incoming shipment pool if needed
            if remaining_need > 0:
                for sp in ship_pools.get(mat.id, []):
                    if remaining_need <= 0:
                        break
                    if sp["remaining"] <= 0:
                        continue
                    take = min(remaining_need, sp["remaining"])
                    sp["remaining"] = round(sp["remaining"] - take, 4)
                    alloc_inc = round(alloc_inc + take, 4)
                    remaining_need = round(remaining_need - take, 4)
                    ship: ShipState = sp["shipment"]
                    if ship.delay_days > 0 or ship.status == "DELAYED":
                        has_delayed_input = True
                    if ship.expected_date is None:
                        has_missing_timing = True
                    else:
                        if mat_ready_date is None or ship.expected_date > mat_ready_date:
                            mat_ready_date = ship.expected_date
                    used_ship_notes.append(
                        f"{ship.id} ({take:g} {mat.unit}, ETA {ship.expected_date or 'TBD'})"
                    )

            alloc_total = round(alloc_oh + alloc_inc, 4)
            shortage = round(max(0.0, req_qty - alloc_total), 4)
            total_allocated_by_mat[mat.id] = round(total_allocated_by_mat.get(mat.id, 0.0) + alloc_total, 4)
            total_alloc_qty_sum += alloc_total

            if shortage > 0:
                has_uncovered_shortage = True
                mat_ready_date = None
                latest_mat_avail_date = None
                sup = suppliers.get(mat.supplier_id) if mat.supplier_id else None
                sup_msg = (
                    f"{sup.name} lead time {sup.lead_time_days}d"
                    if sup and sup.status != "UNAVAILABLE"
                    else "no active supplier ETA"
                )
                risk_reasons.append(
                    f"{mat.id} ({mat.name}) short {shortage:g} {mat.unit} ({sup_msg})"
                )
            else:
                if mat_ready_date is None:
                    has_missing_timing = True
                    latest_mat_avail_date = None
                elif latest_mat_avail_date is not None and mat_ready_date > latest_mat_avail_date:
                    latest_mat_avail_date = mat_ready_date

                if mat_ready_date and mat_ready_date > o.crd:
                    risk_reasons.append(
                        f"{mat.id} ({mat.name}) incoming arrives {mat_ready_date.isoformat()} after CRD {o.crd.isoformat()}"
                    )

            sup = suppliers.get(mat.supplier_id) if mat.supplier_id else None
            if sup and sup.reliability_pct < 82.0:
                has_low_reliability_supplier = True

            if shortage == 0 and alloc_inc == 0:
                line_status = "ALLOCATED"
                reasoning = f"Fully allocated {alloc_oh:g} {mat.unit} from on-hand stock."
            elif shortage == 0:
                line_status = "ALLOCATED"
                reasoning = (
                    f"Allocated {alloc_oh:g} {mat.unit} on-hand + {alloc_inc:g} {mat.unit} incoming "
                    f"({', '.join(used_ship_notes)})."
                )
            elif alloc_total > 0:
                line_status = "PARTIAL"
                reasoning = (
                    f"Partial allocation: {alloc_oh:g} on-hand, {alloc_inc:g} incoming; "
                    f"uncovered shortage of {shortage:g} {mat.unit}."
                )
            else:
                line_status = "SHORTAGE"
                reasoning = f"No available stock or incoming coverage for {req_qty:g} {mat.unit}."

            buildable_for_mat = math.floor(alloc_total / bom.quantity_per_unit) if bom.quantity_per_unit > 0 else 0
            buildable_units_list.append(float(buildable_for_mat))

            order_lines.append(
                AllocationLine(
                    order_id=o.id,
                    material_id=mat.id,
                    required_qty=req_qty,
                    allocated_on_hand=alloc_oh,
                    allocated_incoming=alloc_inc,
                    allocated_qty=alloc_total,
                    shortage_qty=shortage,
                    available_by_date=mat_ready_date,
                    status=line_status,
                    reasoning=reasoning,
                )
            )
            affected_mats.append(
                {
                    "material_id": mat.id,
                    "material_name": mat.name,
                    "unit": mat.unit,
                    "required_qty": req_qty,
                    "allocated_qty": alloc_total,
                    "shortage_qty": shortage,
                    "status": line_status,
                    "available_by_date": mat_ready_date.isoformat() if mat_ready_date else None,
                    "supplier_id": mat.supplier_id,
                }
            )

        allocated_units = min(buildable_units_list) if buildable_units_list else 0.0
        shortage_units = max(0.0, float(o.quantity) - allocated_units)
        coverage_pct = round((total_alloc_qty_sum / total_req_qty_sum * 100.0), 1) if total_req_qty_sum > 0 else 100.0

        uncertainty_flag = False
        uncertainty_reason = None
        projected_ship_date: Optional[date] = None
        delay_days = 0

        if prod.production_duration_days is None or prod.production_duration_days <= 0:
            uncertainty_flag = True
            uncertainty_reason = "Production duration is missing or unconfigured for this product."
        elif has_uncovered_shortage:
            uncertainty_flag = True
            uncertainty_reason = (
                "Uncovered material shortage prevents a deterministic ship date without new replenishment."
            )
        elif has_missing_timing or latest_mat_avail_date is None:
            uncertainty_flag = True
            uncertainty_reason = "Incoming supplier shipment timing is missing or unconfirmed."
        else:
            projected_ship_date = latest_mat_avail_date + timedelta(days=prod.production_duration_days)
            delay_days = max(0, (projected_ship_date - o.crd).days)

        # Risk classification
        if has_uncovered_shortage or (projected_ship_date is not None and projected_ship_date > o.crd):
            risk_level = "HIGH_RISK"
            if has_uncovered_shortage and not risk_reasons:
                risk_reasons.append("Uncovered raw material shortage blocks production.")
            elif projected_ship_date and projected_ship_date > o.crd:
                risk_reasons.append(
                    f"Projected ship date ({projected_ship_date.isoformat()}) exceeds CRD ({o.crd.isoformat()}) by {delay_days} day(s)."
                )
        elif (
            uncertainty_flag
            or has_delayed_input
            or has_low_reliability_supplier
            or has_discrepancy
            or (projected_ship_date is not None and (o.crd - projected_ship_date).days <= watch_buffer_days)
        ):
            risk_level = "WATCH"
            if projected_ship_date is not None and (o.crd - projected_ship_date).days <= watch_buffer_days:
                slack = (o.crd - projected_ship_date).days
                risk_reasons.append(f"Tight delivery buffer: only {slack} day(s) of slack before CRD.")
            if has_delayed_input:
                risk_reasons.append("Depends on a delayed incoming supplier shipment.")
            if has_low_reliability_supplier:
                risk_reasons.append("Relies on supplier with reliability below 82%.")
            if has_discrepancy:
                risk_reasons.append("Inventory count discrepancy detected on required material.")
        else:
            risk_level = "ON_TRACK"
            risk_reasons.append(
                f"100% material coverage; projected ship {projected_ship_date.isoformat() if projected_ship_date else 'on time'} meets CRD."
            )

        # Recommended action
        if has_uncovered_shortage:
            short_mats = [m["material_id"] for m in affected_mats if m["shortage_qty"] > 0]
            recommended_action = (
                f"Create/approve PO or check multi-warehouse transfer for {', '.join(short_mats)}."
            )
        elif risk_level == "HIGH_RISK":
            recommended_action = (
                "Expedite delayed incoming shipment or evaluate alternative supplier / priority re-sequencing."
            )
        elif risk_level == "WATCH":
            recommended_action = "Monitor supplier delivery milestone and verify cycle count buffer."
        else:
            recommended_action = "Proceed with scheduled production run."

        evaluations[o.id] = OrderEvaluation(
            order_id=o.id,
            allocated_units=allocated_units,
            material_coverage_pct=coverage_pct,
            shortage_units=shortage_units,
            material_availability_date=latest_mat_avail_date,
            projected_ship_date=projected_ship_date,
            delay_days=delay_days,
            uncertainty_flag=uncertainty_flag,
            uncertainty_reason=uncertainty_reason,
            risk_level=risk_level,
            risk_reason="; ".join(dict.fromkeys(risk_reasons)),
            recommended_action=recommended_action,
            affected_materials=affected_mats,
            allocations=order_lines,
        )

    return evaluations, total_allocated_by_mat, total_demand_by_mat
