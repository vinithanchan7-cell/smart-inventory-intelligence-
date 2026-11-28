from __future__ import annotations

import json
import math
from datetime import date, timedelta
from typing import Any, Optional
from uuid import uuid4
from sqlalchemy.orm import Session

from ..models import (
    Alert,
    AuditLog,
    CustomerOrder,
    IncomingShipment,
    InventoryEvent,
    Material,
    Product,
    StockMovement,
    SupplierDeliveryHistory,
    WarehouseStock,
)
from ..time_utils import parse_iso_utc_naive, utcnow_naive
from .core import PRIORITY_MAP
from .recalc import get_system_config, recalculate_system

SUPPORTED_EVENT_TYPES = {
    "ORDER_CREATED",
    "STOCK_UPDATED",
    "STOCK_RECEIVED",
    "STOCK_CONSUMPTION",
    "STOCK_DISCREPANCY",
    "SUPPLIER_DELIVERY",
    "SUPPLIER_DELAY",
    "ORDER_CANCELLED",
    "STOCK_ADJUSTED",
    "DEMAND_SPIKE",
    "FEED_FAILURE",
    "FEED_RECOVERY",
}
EVENT_TYPE_ALIASES = {
    "INVENTORY_CONSUMPTION": "STOCK_CONSUMPTION",
    "SUPPLIER_DELIVERED": "SUPPLIER_DELIVERY",
}


def _next_alert_id(db: Session) -> str:
    ids = [r[0] for r in db.query(Alert.id).all()]
    nums = [int(i.split("-")[1]) for i in ids if "-" in i and i.split("-")[1].isdigit()]
    return f"ALT-{max(nums, default=0) + 1:03d}"


def _upsert_alert(
    db: Session,
    dedupe_key: str,
    alert_type: str,
    severity: str,
    title: str,
    description: str,
    recommended_action: str,
    material_id: Optional[str] = None,
    order_id: Optional[str] = None,
    supplier_id: Optional[str] = None,
    event_id: Optional[str] = None,
) -> None:
    existing = (
        db.query(Alert)
        .filter(Alert.dedupe_key == dedupe_key, Alert.status.in_(["ACTIVE", "ACKNOWLEDGED"]))
        .first()
    )
    if existing:
        existing.severity = severity
        existing.title = title
        existing.description = description
        existing.recommended_action = recommended_action
        existing.updated_at = utcnow_naive()
        return

    db.add(
        Alert(
            id=_next_alert_id(db),
            alert_type=alert_type,
            severity=severity,
            title=title,
            description=description,
            material_id=material_id,
            order_id=order_id,
            supplier_id=supplier_id,
            event_id=event_id,
            recommended_action=recommended_action,
            status="ACTIVE",
            dedupe_key=dedupe_key,
        )
    )
    db.flush()


def sync_system_alerts(db: Session) -> None:
    """Synchronizes proactive alerts directly from live database state."""
    cfg = get_system_config(db)
    active_dedupe_keys = set()

    # 1. Material stock alerts (Critical, Low Stock, Negative, Overstock, Discrepancy)
    for mat in db.query(Material).all():
        net_avail = mat.on_hand + mat.incoming - mat.allocated
        if mat.on_hand < 0:
            dk = f"NEG_STOCK:{mat.id}"
            active_dedupe_keys.add(dk)
            _upsert_alert(
                db,
                dk,
                "NEGATIVE_STOCK",
                "CRITICAL",
                f"Negative stock anomaly on {mat.id} ({mat.name})",
                f"Recorded on-hand is {mat.on_hand:g} {mat.unit}. Immediate cycle count required.",
                f"Perform physical audit and post STOCK_ADJUSTED for {mat.id}.",
                material_id=mat.id,
            )
        elif mat.on_hand < mat.safety_stock * 0.5 or net_avail < 0:
            dk = f"CRIT_SHORTAGE:{mat.id}"
            active_dedupe_keys.add(dk)
            _upsert_alert(
                db,
                dk,
                "CRITICAL_SHORTAGE",
                "CRITICAL",
                f"Critical stock shortage: {mat.name} ({mat.id})",
                f"On-hand: {mat.on_hand:g} {mat.unit}, Allocated: {mat.allocated:g}, Net Availability: {net_avail:g} {mat.unit} (Safety stock: {mat.safety_stock:g}).",
                f"Generate & approve PO for {mat.id} or initiate warehouse transfer.",
                material_id=mat.id,
            )
        elif mat.on_hand < mat.safety_stock:
            dk = f"LOW_STOCK:{mat.id}"
            active_dedupe_keys.add(dk)
            _upsert_alert(
                db,
                dk,
                "LOW_STOCK",
                "HIGH",
                f"Low stock warning: {mat.name} ({mat.id})",
                f"On-hand ({mat.on_hand:g} {mat.unit}) is below safety stock threshold ({mat.safety_stock:g} {mat.unit}).",
                f"Schedule replenishment review for {mat.id}.",
                material_id=mat.id,
            )
        elif mat.on_hand > mat.overstock_threshold and mat.allocated < mat.on_hand * 0.3:
            dk = f"OVERSTOCK:{mat.id}"
            active_dedupe_keys.add(dk)
            _upsert_alert(
                db,
                dk,
                "OVERSTOCK",
                "LOW",
                f"Overstock detected: {mat.name} ({mat.id})",
                f"On-hand ({mat.on_hand:g} {mat.unit}) exceeds overstock threshold ({mat.overstock_threshold:g}) with low allocation ({mat.allocated:g}).",
                f"Defer incoming replenishment for {mat.id} to reduce carrying cost.",
                material_id=mat.id,
            )

        if mat.system_recorded_on_hand is not None and abs(mat.system_recorded_on_hand - mat.on_hand) > 0.01:
            dk = f"DISCREPANCY:{mat.id}"
            active_dedupe_keys.add(dk)
            diff = round(mat.on_hand - mat.system_recorded_on_hand, 2)
            _upsert_alert(
                db,
                dk,
                "STOCK_DISCREPANCY",
                "MEDIUM",
                f"Stock discrepancy on {mat.id} ({mat.name})",
                f"Physical count ({mat.on_hand:g} {mat.unit}) differs from ERP ledger ({mat.system_recorded_on_hand:g} {mat.unit}) by {diff:+g} {mat.unit}.",
                f"Reconcile warehouse bin count for {mat.id}.",
                material_id=mat.id,
            )

    # 2. Supplier delay alerts
    for shp in db.query(IncomingShipment).filter(IncomingShipment.status == "DELAYED").all():
        dk = f"SUP_DELAY:{shp.id}"
        active_dedupe_keys.add(dk)
        _upsert_alert(
            db,
            dk,
            "SUPPLIER_DELAY",
            "HIGH",
            f"Supplier shipment {shp.id} delayed by {shp.delay_days}d",
            f"Shipment {shp.id} ({shp.quantity:g} units of {shp.material_id}) from {shp.supplier_id} slipped from {shp.original_date} to {shp.expected_date}.",
            f"Contact {shp.supplier_id} to expedite or switch to alternative supplier.",
            material_id=shp.material_id,
            supplier_id=shp.supplier_id,
        )

    # 3. High-risk CRD orders
    for ord_obj in db.query(CustomerOrder).filter(CustomerOrder.risk_level == "HIGH_RISK", CustomerOrder.status != "CANCELLED").all():
        dk = f"CRD_RISK:{ord_obj.id}"
        active_dedupe_keys.add(dk)
        _upsert_alert(
            db,
            dk,
            "CRD_RISK",
            "CRITICAL" if ord_obj.priority >= 3 else "HIGH",
            f"Order {ord_obj.id} at HIGH RISK of missing CRD ({ord_obj.crd})",
            ord_obj.risk_reason,
            ord_obj.recommended_action,
            order_id=ord_obj.id,
        )

    # 4. Feed failure / stale feed alerts
    if cfg.feed_status == "FAILED":
        dk = "FEED_FAILURE"
        active_dedupe_keys.add(dk)
        _upsert_alert(
            db,
            dk,
            "FEED_FAILURE",
            "CRITICAL",
            "Inventory telemetry feed failure",
            "Upstream WMS/ERP event ingestion feed reported a failure state. Incoming updates may be delayed.",
            "Inspect event stream connection and trigger feed recovery once verified.",
        )

    # Auto-resolve condition-based alerts that are no longer active
    condition_prefixes = (
        "NEG_STOCK:",
        "CRIT_SHORTAGE:",
        "LOW_STOCK:",
        "OVERSTOCK:",
        "DISCREPANCY:",
        "SUP_DELAY:",
        "CRD_RISK:",
        "FEED_FAILURE",
    )
    for al in db.query(Alert).filter(Alert.status.in_(["ACTIVE", "ACKNOWLEDGED"])).all():
        if al.dedupe_key and al.dedupe_key.startswith(condition_prefixes):
            if al.dedupe_key not in active_dedupe_keys:
                al.status = "RESOLVED"
                al.resolved_by = "System Auto-Check"
                al.updated_at = utcnow_naive()

    db.commit()


def process_event(
    db: Session,
    raw_payload: Any,
    actor_name: str = "Event Ingestion API",
    actor_role: str = "Telemetry Feed",
) -> InventoryEvent:
    """
    Idempotent, validated event processor:
      - Enforces unique event_id (duplicate events never double-count inventory)
      - Validates schema & quantities (malformed events quarantined without corrupting inventory)
      - Updates stock/orders/shipments/feed health & triggers recalculation
    """
    is_object_payload = isinstance(raw_payload, dict)
    payload = raw_payload if is_object_payload else {}
    raw_event_id = payload.get("event_id")
    raw_event_type = payload.get("event_type")
    event_id = raw_event_id.strip() if isinstance(raw_event_id, str) and raw_event_id.strip() else None
    event_type = raw_event_type.strip().upper() if isinstance(raw_event_type, str) else None
    event_type = EVENT_TYPE_ALIASES.get(event_type, event_type)
    material_id = payload.get("material_id") if isinstance(payload.get("material_id"), str) else None
    order_id = payload.get("order_id") if isinstance(payload.get("order_id"), str) else None
    supplier_id = payload.get("supplier_id") if isinstance(payload.get("supplier_id"), str) else None
    quantity = payload.get("quantity")
    delay_days = payload.get("delay_days")
    ts_str = payload.get("timestamp")

    if ts_str is None:
        ev_ts = utcnow_naive()
    elif isinstance(ts_str, str):
        try:
            ev_ts = parse_iso_utc_naive(ts_str)
        except ValueError:
            ev_ts = None
    else:
        ev_ts = None

    def _number(value: Any, field_name: str) -> float:
        if isinstance(value, bool) or not isinstance(value, (int, float, str)):
            raise ValueError(f"{field_name} must be a finite number.")
        try:
            number = float(value)
        except (OverflowError, ValueError) as exc:
            raise ValueError(f"{field_name} must be a finite number.") from exc
        if not math.isfinite(number):
            raise ValueError(f"{field_name} must be a finite number.")
        return number

    def _main_warehouse_stock(mat: Material) -> WarehouseStock:
        stock = (
            db.query(WarehouseStock)
            .filter(WarehouseStock.material_id == mat.id, WarehouseStock.warehouse_id == "WH-MAIN")
            .first()
        )
        if stock is None:
            stock = WarehouseStock(
                warehouse_id="WH-MAIN",
                warehouse_name="Main Assembly Plant",
                material_id=mat.id,
                on_hand=mat.on_hand,
                safety_stock=mat.safety_stock,
                transfer_time_days=0,
            )
            db.add(stock)
        return stock

    def _quarantine(status: str, error_msg: str, alert_type: str, alert_title: str) -> InventoryEvent:
        stored_eid = event_id
        if status == "DUPLICATE" and event_id:
            stored_eid = f"{event_id}#DUP-{uuid4().hex}"
        elif not stored_eid:
            stored_eid = f"MAL-{uuid4().hex}"

        ev = InventoryEvent(
            event_id=stored_eid,
            event_type=event_type or "UNKNOWN",
            material_id=material_id,
            order_id=order_id,
            supplier_id=supplier_id,
            quantity=quantity if isinstance(quantity, (int, float)) and not isinstance(quantity, bool) else None,
            payload_json=json.dumps(raw_payload, default=str),
            status=status,
            error_message=error_msg,
            timestamp=ev_ts or utcnow_naive(),
            processed_at=utcnow_naive(),
        )
        db.add(ev)
        _upsert_alert(
            db,
            dedupe_key=f"{alert_type}:{stored_eid}",
            alert_type=alert_type,
            severity="MEDIUM" if status == "DUPLICATE" else "HIGH",
            title=alert_title,
            description=error_msg,
            recommended_action="Review quarantined payload in Alerts & Events before replaying.",
            material_id=material_id,
            order_id=order_id,
            supplier_id=supplier_id,
            event_id=stored_eid,
        )
        db.add(
            AuditLog(
                action=f"EVENT_{status}",
                actor_name=actor_name,
                actor_role=actor_role,
                entity_type="InventoryEvent",
                entity_id=stored_eid,
                previous_value=None,
                new_value=status,
                description=error_msg,
            )
        )
        db.commit()
        db.refresh(ev)
        return ev

    if not is_object_payload:
        return _quarantine(
            "MALFORMED",
            "Malformed event: expected a JSON object.",
            "MALFORMED_EVENT",
            "Malformed event quarantined (non-object payload)",
        )

    # 1. Duplicate protection
    if event_id:
        existing = db.query(InventoryEvent).filter(InventoryEvent.event_id == event_id).first()
        if existing:
            return _quarantine(
                "DUPLICATE",
                f"Duplicate event_id '{event_id}' rejected by idempotency guard; inventory was not modified.",
                "DUPLICATE_EVENT",
                f"Duplicate event blocked: {event_id}",
            )

    # 2. Malformed validation
    if not event_id or not event_type or event_type not in SUPPORTED_EVENT_TYPES:
        return _quarantine(
            "MALFORMED",
            f"Malformed event: missing event_id or invalid event_type '{event_type}'.",
            "MALFORMED_EVENT",
            f"Malformed event quarantined ({event_id or 'NO-ID'})",
        )
    if ev_ts is None:
        return _quarantine(
            "MALFORMED",
            f"Malformed timestamp '{ts_str}' on event '{event_id}'.",
            "MALFORMED_EVENT",
            f"Malformed timestamp on {event_id}",
        )

    cfg = get_system_config(db)

    try:
        if quantity is not None:
            quantity = _number(quantity, "quantity")

        if event_type in ("STOCK_UPDATED", "STOCK_RECEIVED", "STOCK_ADJUSTED", "STOCK_CONSUMPTION", "STOCK_DISCREPANCY"):
            if not material_id:
                raise ValueError(f"{event_type} requires material_id.")
            if event_type != "STOCK_DISCREPANCY" and quantity is None:
                raise ValueError(f"{event_type} requires numeric quantity.")
            mat = db.query(Material).filter(Material.id == material_id).first()
            if not mat:
                raise ValueError(f"Unknown material_id '{material_id}'.")
            prev_oh = mat.on_hand
            if event_type == "STOCK_UPDATED":
                qty = quantity
                if qty < 0:
                    raise ValueError(f"Negative stock level ({qty}) rejected for STOCK_UPDATED.")
                mat.on_hand = qty
                delta = round(qty - prev_oh, 2)
                mtype = "ADJUSTMENT"
            elif event_type == "STOCK_RECEIVED":
                qty = quantity
                if qty <= 0:
                    raise ValueError("STOCK_RECEIVED quantity must be positive.")
                mat.on_hand = round(prev_oh + qty, 2)
                delta = qty
                mtype = "RECEIPT"
            elif event_type == "STOCK_ADJUSTED":
                qty = quantity
                new_oh = round(prev_oh + qty, 2)
                if new_oh < 0:
                    raise ValueError(f"Adjustment would result in negative stock ({new_oh}).")
                mat.on_hand = new_oh
                delta = qty
                mtype = "ADJUSTMENT"
            elif event_type == "STOCK_CONSUMPTION":
                qty = quantity
                if qty <= 0:
                    raise ValueError("STOCK_CONSUMPTION quantity must be positive.")
                new_oh = round(prev_oh - qty, 2)
                if new_oh < 0:
                    raise ValueError(f"Consumption would result in negative stock ({new_oh}).")
                mat.on_hand = new_oh
                delta = -qty
                mtype = "CONSUMPTION"
            else:
                physical_on_hand = payload.get("physical_on_hand")
                if physical_on_hand is None:
                    raise ValueError("STOCK_DISCREPANCY requires physical_on_hand.")
                counted_stock = _number(physical_on_hand, "physical_on_hand")
                if counted_stock < 0:
                    raise ValueError("physical_on_hand cannot be negative.")
                mat.on_hand = round(counted_stock, 2)
                delta = round(mat.on_hand - prev_oh, 2)
                mtype = "ADJUSTMENT"

            if event_type == "STOCK_DISCREPANCY":
                ledger_value = (
                    f"{mat.system_recorded_on_hand:g} {mat.unit}"
                    if mat.system_recorded_on_hand is not None
                    else "not recorded"
                )
                mat.discrepancy_notes = (
                    f"Physical count reported by event {event_id}; "
                    f"ERP ledger remains {ledger_value}."
                )
            else:
                mat.system_recorded_on_hand = mat.on_hand
                mat.discrepancy_notes = None

            _main_warehouse_stock(mat).on_hand = mat.on_hand

            db.add(
                StockMovement(
                    material_id=mat.id,
                    warehouse_id="WH-MAIN",
                    movement_type=mtype,
                    quantity_delta=delta,
                    previous_on_hand=prev_oh,
                    new_on_hand=mat.on_hand,
                    reference_id=event_id,
                    notes=f"Processed {event_type} ({event_id})",
                )
            )

        elif event_type == "SUPPLIER_DELIVERY":
            shipment_id = payload.get("shipment_id")
            if not isinstance(shipment_id, str) or not shipment_id.strip():
                raise ValueError("SUPPLIER_DELIVERY requires shipment_id.")
            shipment = db.query(IncomingShipment).filter(IncomingShipment.id == shipment_id).first()
            if not shipment:
                raise ValueError(f"Unknown shipment_id '{shipment_id}'.")
            if shipment.status not in ("IN_TRANSIT", "DELAYED"):
                raise ValueError(f"Shipment '{shipment_id}' is not awaiting delivery.")
            delivery_date_value = payload.get("delivery_date")
            if delivery_date_value is None:
                actual_date = ev_ts.date()
            elif isinstance(delivery_date_value, str):
                try:
                    actual_date = date.fromisoformat(delivery_date_value)
                except ValueError as exc:
                    raise ValueError("delivery_date must use YYYY-MM-DD format.") from exc
            else:
                raise ValueError("delivery_date must use YYYY-MM-DD format.")

            mat = db.query(Material).filter(Material.id == shipment.material_id).first()
            if not mat:
                raise ValueError(f"Unknown material_id '{shipment.material_id}' for shipment.")
            prev_oh = mat.on_hand
            mat.on_hand = round(prev_oh + shipment.quantity, 2)
            mat.system_recorded_on_hand = mat.on_hand
            mat.discrepancy_notes = None
            _main_warehouse_stock(mat).on_hand = mat.on_hand
            shipment.status = "RECEIVED"
            shipment.expected_date = actual_date
            shipment.delay_days = max(0, (actual_date - shipment.original_date).days)
            supplier_id = shipment.supplier_id
            material_id = shipment.material_id
            quantity = shipment.quantity
            db.add(
                SupplierDeliveryHistory(
                    supplier_id=shipment.supplier_id,
                    material_id=shipment.material_id,
                    promised_date=shipment.original_date,
                    actual_date=actual_date,
                    quantity=shipment.quantity,
                    status="LATE" if actual_date > shipment.original_date else "ON_TIME",
                    delay_days=shipment.delay_days,
                )
            )
            db.add(
                StockMovement(
                    material_id=mat.id,
                    warehouse_id="WH-MAIN",
                    movement_type="RECEIPT",
                    quantity_delta=shipment.quantity,
                    previous_on_hand=prev_oh,
                    new_on_hand=mat.on_hand,
                    reference_id=shipment.id,
                    notes=f"Supplier delivery recorded by event {event_id}.",
                )
            )

        elif event_type == "SUPPLIER_DELAY":
            d_days_value = _number(delay_days if delay_days is not None else (quantity or 0), "delay_days")
            d_days = int(d_days_value)
            if d_days != d_days_value or d_days <= 0:
                raise ValueError("SUPPLIER_DELAY requires positive delay_days.")
            q = db.query(IncomingShipment).filter(IncomingShipment.status.in_(["IN_TRANSIT", "DELAYED"]))
            if supplier_id:
                q = q.filter(IncomingShipment.supplier_id == supplier_id)
            if material_id:
                q = q.filter(IncomingShipment.material_id == material_id)
            shps = q.all()
            if not shps:
                raise ValueError("No matching active incoming shipments found to delay.")
            for shp in shps:
                shp.delay_days += d_days
                shp.expected_date = shp.expected_date + timedelta(days=d_days)
                shp.status = "DELAYED"
                shp.notes = f"Delayed by +{d_days}d via event {event_id}"

        elif event_type == "ORDER_CREATED":
            order_payload = payload.get("payload") or payload
            if not isinstance(order_payload, dict):
                raise ValueError("ORDER_CREATED payload must be a JSON object.")
            prod_id = order_payload.get("product_id")
            cust_name = order_payload.get("customer_name", "New Industrial Client")
            crd_str = order_payload.get("crd")
            prio_value = order_payload.get("priority_label", "HIGH")
            if not isinstance(prod_id, str) or not isinstance(crd_str, str) or not isinstance(prio_value, str):
                raise ValueError("ORDER_CREATED requires string product_id, crd, and priority_label values.")
            prio_lbl = prio_value.upper()
            qty_value = quantity if quantity is not None else order_payload.get("quantity")
            qty_number = _number(qty_value, "quantity")
            qty = int(qty_number)
            if qty != qty_number or not prod_id or qty <= 0:
                raise ValueError("ORDER_CREATED requires product_id, crd, and positive quantity.")
            if not db.query(Product).filter(Product.id == prod_id).first():
                raise ValueError(f"Unknown product_id '{prod_id}'.")
            try:
                crd_date = date.fromisoformat(crd_str)
            except ValueError as exc:
                raise ValueError("ORDER_CREATED crd must use YYYY-MM-DD format.") from exc
            new_oid = order_id or f"ORD-{int(utcnow_naive().timestamp()) % 10000}"
            db.add(
                CustomerOrder(
                    id=new_oid,
                    customer_name=cust_name if isinstance(cust_name, str) else "New Industrial Client",
                    product_id=prod_id,
                    quantity=qty,
                    order_date=cfg.reference_date,
                    crd=crd_date,
                    priority=PRIORITY_MAP.get(prio_lbl, 2),
                    priority_label=prio_lbl,
                    status="OPEN",
                )
            )
            order_id = new_oid

        elif event_type == "ORDER_CANCELLED":
            if not order_id:
                raise ValueError("ORDER_CANCELLED requires order_id.")
            ord_obj = db.query(CustomerOrder).filter(CustomerOrder.id == order_id).first()
            if not ord_obj:
                raise ValueError(f"Unknown order_id '{order_id}'.")
            ord_obj.status = "CANCELLED"
            ord_obj.risk_level = "ON_TRACK"
            ord_obj.risk_reason = "Order cancelled; allocated materials released."

        elif event_type == "DEMAND_SPIKE":
            if not order_id or quantity is None or quantity <= 0 or int(quantity) != quantity:
                raise ValueError("DEMAND_SPIKE requires order_id and positive extra quantity.")
            ord_obj = db.query(CustomerOrder).filter(CustomerOrder.id == order_id).first()
            if not ord_obj:
                raise ValueError(f"Unknown order_id '{order_id}'.")
            ord_obj.quantity += int(quantity)

        elif event_type == "FEED_FAILURE":
            cfg.feed_status = "FAILED"
            db.add(
                AuditLog(
                    action="FEED_FAILURE_DETECTED",
                    actor_name=actor_name,
                    actor_role=actor_role,
                    entity_type="FeedHealth",
                    entity_id="MAIN_FEED",
                    previous_value="HEALTHY",
                    new_value="FAILED",
                    description=f"Feed failure event {event_id} triggered.",
                )
            )

        elif event_type == "FEED_RECOVERY":
            prev_f = cfg.feed_status
            cfg.feed_status = "HEALTHY"
            cfg.last_feed_update = utcnow_naive()
            _upsert_alert(
                db,
                dedupe_key=f"FEED_RECOVERY:{event_id}",
                alert_type="FEED_RECOVERY",
                severity="LOW",
                title="Inventory feed recovered",
                description=f"Telemetry feed restored from {prev_f} to HEALTHY via {event_id}.",
                recommended_action="Verify any queued events during outage window.",
                event_id=event_id,
            )

        if event_type != "FEED_FAILURE":
            cfg.last_feed_update = utcnow_naive()
            if cfg.feed_status == "DEGRADED":
                cfg.feed_status = "HEALTHY"

        ev = InventoryEvent(
            event_id=event_id,
            event_type=event_type,
            material_id=material_id,
            order_id=order_id,
            supplier_id=supplier_id,
            quantity=float(quantity) if quantity is not None else None,
            payload_json=json.dumps(raw_payload),
            status="PROCESSED",
            error_message=None,
            timestamp=ev_ts,
            processed_at=utcnow_naive(),
        )
        db.add(ev)
        db.add(
            AuditLog(
                action=f"EVENT_{event_type}",
                actor_name=actor_name,
                actor_role=actor_role,
                entity_type="InventoryEvent",
                entity_id=event_id,
                previous_value=None,
                new_value="PROCESSED",
                description=f"Processed event {event_id} ({event_type}).",
            )
        )
        db.commit()
        db.refresh(ev)

        recalculate_system(db, actor_name="Event Engine", actor_role="Automated Pipeline", record_audit=False)
        return ev

    except ValueError as exc:
        db.rollback()
        return _quarantine(
            "MALFORMED",
            f"Validation error on {event_id}: {str(exc)}",
            "MALFORMED_EVENT",
            f"Event {event_id} quarantined: validation failed",
        )
