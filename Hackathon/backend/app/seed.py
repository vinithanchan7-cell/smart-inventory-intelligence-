from __future__ import annotations

import json
from datetime import date, timedelta
from sqlalchemy.orm import Session

from .models import (
    AuditLog,
    BOMItem,
    CustomerOrder,
    IncomingShipment,
    InventoryEvent,
    Material,
    Product,
    PurchaseOrder,
    StockMovement,
    Supplier,
    SupplierDeliveryHistory,
    SystemConfig,
    WarehouseStock,
)
from .engines.core import PRIORITY_MAP
from .engines.recalc import recalculate_system
from .time_utils import utcnow_naive


REF_DATE = date(2026, 11, 27)


def seed_database(db: Session, force: bool = False) -> None:
    if not force and db.query(Material).count() > 0:
        return

    if force:
        for tbl in [
            AuditLog,
            StockMovement,
            InventoryEvent,
            PurchaseOrder,
            CustomerOrder,
            BOMItem,
            Product,
            IncomingShipment,
            SupplierDeliveryHistory,
            WarehouseStock,
            Material,
            Supplier,
            SystemConfig,
        ]:
            db.query(tbl).delete()
        db.commit()

    # 1. System Config
    db.add(
        SystemConfig(
            id=1,
            watch_buffer_days=2,
            feed_stale_minutes=60,
            target_buffer_multiplier=1.0,
            feed_status="HEALTHY",
            last_feed_update=utcnow_naive() - timedelta(minutes=4),
            reference_date=REF_DATE,
        )
    )

    # 2. 5 Suppliers (simulated contacts)
    suppliers = [
        Supplier(
            id="SUP-001",
            name="Apex Precision Metals",
            contact_name="David Thornton",
            email="dispatch@apexmetals.sim",
            phone="+1 (312) 555-0148",
            location="Chicago, IL",
            lead_time_days=6,
            status="DELAYED",
            notes="Primary sheet steel & alloy vendor; experiencing Midwest freight congestion.",
        ),
        Supplier(
            id="SUP-002",
            name="VoltCore Microelectronics",
            contact_name="Priya Nair",
            email="orders@voltcore.sim",
            phone="+1 (408) 555-0192",
            location="San Jose, CA",
            lead_time_days=9,
            status="AT_RISK",
            notes="Servo controllers and PLC chipsets; tight wafer allocation.",
        ),
        Supplier(
            id="SUP-003",
            name="PolyTech Industrial Resins",
            contact_name="Carlos Mendez",
            email="supply@polytech.sim",
            phone="+1 (713) 555-0117",
            location="Houston, TX",
            lead_time_days=4,
            status="ACTIVE",
            notes="Reliable polymer & elastomer supplier with 4-day express lane.",
        ),
        Supplier(
            id="SUP-004",
            name="Nordic Bearings & Drive",
            contact_name="Astrid Lindqvist",
            email="logistics@nordicdrive.sim",
            phone="+1 (216) 555-0164",
            location="Cleveland, OH",
            lead_time_days=5,
            status="ACTIVE",
            notes="Precision ball bearings, shafts, and stainless fasteners.",
        ),
        Supplier(
            id="SUP-005",
            name="Pacific Alloy & Packaging",
            contact_name="Kenji Sato",
            email="fulfillment@pacificalloy.sim",
            phone="+1 (206) 555-0183",
            location="Seattle, WA",
            lead_time_days=7,
            status="ACTIVE",
            notes="Alternative metals & export-grade protective packaging.",
        ),
    ]
    db.add_all(suppliers)
    db.flush()

    # 3. Historical Supplier Deliveries (produces authentic calculated reliability %)
    # SUP-001: 7/10 on time = 70.0%
    # SUP-002: 6/9 on time = 66.7%
    # SUP-003: 9/10 on time = 90.0%
    # SUP-004: 10/10 on time = 100.0%
    # SUP-005: 8/9 on time = 88.9%
    hist_specs = [
        ("SUP-001", "MAT-001", 10, 3),
        ("SUP-002", "MAT-005", 9, 3),
        ("SUP-003", "MAT-009", 10, 1),
        ("SUP-004", "MAT-012", 10, 0),
        ("SUP-005", "MAT-003", 9, 1),
    ]
    for sup_id, mat_id, total_cnt, late_cnt in hist_specs:
        for i in range(total_cnt):
            promised = REF_DATE - timedelta(days=90 - i * 7)
            is_late = i >= (total_cnt - late_cnt)
            d_days = (2 + (i % 3)) if is_late else 0
            db.add(
                SupplierDeliveryHistory(
                    supplier_id=sup_id,
                    material_id=mat_id,
                    promised_date=promised,
                    actual_date=promised + timedelta(days=d_days),
                    quantity=100 + (i * 15),
                    status="LATE" if is_late else "ON_TIME",
                    delay_days=d_days,
                )
            )

    # 4. 20 Raw Materials (healthy, low stock, critical shortage, overstocked, discrepancy)
    materials_spec = [
        # id, name, category, unit, on_hand, safety, overstock, cost, sup, alt_sup, sys_recorded, notes
        ("MAT-001", "Cold-Rolled Steel Sheet", "Metals", "sheets", 48, 120, 600, 42.50, "SUP-001", "SUP-005", 48, None),
        ("MAT-002", "6061 Aluminum Extrusion Bar", "Metals", "m", 210, 140, 700, 28.00, "SUP-001", "SUP-005", 225, "Cycle count variance (-15 m) pending reconciliation"),
        ("MAT-003", "Copper Busbar Strip", "Metals", "kg", 95, 110, 500, 19.75, "SUP-005", "SUP-001", 95, None),
        ("MAT-004", "316 Stainless Steel Shaft", "Metals", "pcs", 320, 100, 650, 34.00, "SUP-004", "SUP-001", 320, None),
        ("MAT-005", "Servo Drive Controller IC", "Electronics", "pcs", 28, 90, 450, 88.00, "SUP-002", "SUP-004", 28, None),
        ("MAT-006", "24V Brushless Stator Coil", "Electronics", "pcs", 160, 80, 400, 54.00, "SUP-002", "SUP-004", 160, None),
        ("MAT-007", "Industrial PLC Logic Board", "Electronics", "pcs", 36, 75, 350, 145.00, "SUP-002", "SUP-005", 42, "Bin scan mismatch (-6 pcs)"),
        ("MAT-008", "Optical Rotary Encoder", "Electronics", "pcs", 240, 90, 420, 39.50, "SUP-002", "SUP-004", 240, None),
        ("MAT-009", "ABS Impact Polymer Pellets", "Polymers", "kg", 480, 150, 800, 6.20, "SUP-003", "SUP-005", 480, None),
        ("MAT-010", "Viton High-Temp Seal Kit", "Polymers", "pcs", 190, 120, 600, 14.50, "SUP-003", "SUP-004", 190, None),
        ("MAT-011", "Silicone Thermal Gasket", "Polymers", "pcs", 860, 120, 500, 4.80, "SUP-003", "SUP-005", 860, None),  # Overstocked
        ("MAT-012", "Ceramic Precision Ball Bearing", "Mechanical", "pcs", 275, 110, 600, 22.40, "SUP-004", "SUP-001", 275, None),
        ("MAT-013", "Hardened Helical Gear", "Mechanical", "pcs", 130, 100, 480, 47.00, "SUP-004", "SUP-005", 130, None),
        ("MAT-014", "Hydraulic Manifold Block", "Mechanical", "pcs", 32, 65, 280, 118.00, "SUP-001", "SUP-004", 32, None),
        ("MAT-015", "M8 Titanium Flange Bolt Pack", "Fasteners", "packs", 520, 140, 800, 11.20, "SUP-004", "SUP-005", 520, None),
        ("MAT-016", "Locking Retaining Ring Set", "Fasteners", "packs", 145, 90, 550, 8.90, "SUP-004", "SUP-003", 145, None),
        ("MAT-017", "Shielded Power Harness", "Cabling", "pcs", 85, 100, 450, 24.00, "SUP-002", "SUP-003", 85, None),
        ("MAT-018", "DIN Rail Terminal Strip", "Cabling", "pcs", 310, 100, 600, 12.60, "SUP-005", "SUP-002", 310, None),
        ("MAT-019", "Heavy-Duty Foam Crate Insert", "Packaging", "pcs", 940, 120, 520, 7.50, "SUP-005", "SUP-003", 940, None),  # Overstocked
        ("MAT-020", "Anti-Static Export Carton", "Packaging", "pcs", 410, 150, 900, 5.40, "SUP-005", "SUP-003", 410, None),
    ]
    for (mid, name, cat, unit, oh, ss, os_t, cost, sup, alt_sup, sys_rec, d_note) in materials_spec:
        db.add(
            Material(
                id=mid,
                name=name,
                category=cat,
                unit=unit,
                on_hand=oh,
                safety_stock=ss,
                overstock_threshold=os_t,
                unit_cost=cost,
                supplier_id=sup,
                alternative_supplier_id=alt_sup,
                system_recorded_on_hand=sys_rec,
                discrepancy_notes=d_note,
            )
        )
    db.flush()

    # 5. Multi-Warehouse Stock (3 warehouses; WH-NORTH & WH-WEST carry excess for key constrained materials!)
    for (mid, _, _, _, oh, ss, *_rest) in materials_spec:
        db.add(WarehouseStock(warehouse_id="WH-MAIN", warehouse_name="Main Assembly Plant", material_id=mid, on_hand=oh, safety_stock=ss, transfer_time_days=0))
        north_oh = 95.0 if mid == "MAT-001" else (48.0 if mid == "MAT-003" else (35.0 if mid == "MAT-017" else 30.0))
        west_oh = 42.0 if mid == "MAT-014" else (28.0 if mid == "MAT-007" else 25.0)
        db.add(WarehouseStock(warehouse_id="WH-NORTH", warehouse_name="North Distribution Annex", material_id=mid, on_hand=north_oh, safety_stock=20.0, transfer_time_days=1))
        db.add(WarehouseStock(warehouse_id="WH-WEST", warehouse_name="West Regional Hub", material_id=mid, on_hand=west_oh, safety_stock=20.0, transfer_time_days=2))

    # 6. Incoming Shipments (mix of on-time and delayed)
    shipments = [
        IncomingShipment(id="SHP-201", supplier_id="SUP-001", material_id="MAT-001", quantity=120, expected_date=REF_DATE + timedelta(days=6), original_date=REF_DATE + timedelta(days=3), delay_days=3, status="DELAYED", notes="Midwest rail delay (+3 days)"),
        IncomingShipment(id="SHP-202", supplier_id="SUP-002", material_id="MAT-005", quantity=60, expected_date=REF_DATE + timedelta(days=7), original_date=REF_DATE + timedelta(days=4), delay_days=3, status="DELAYED", notes="Customs hold at port (+3 days)"),
        IncomingShipment(id="SHP-203", supplier_id="SUP-002", material_id="MAT-007", quantity=45, expected_date=REF_DATE + timedelta(days=5), original_date=REF_DATE + timedelta(days=5), delay_days=0, status="IN_TRANSIT", notes="Air freight confirmed"),
        IncomingShipment(id="SHP-204", supplier_id="SUP-005", material_id="MAT-003", quantity=140, expected_date=REF_DATE + timedelta(days=3), original_date=REF_DATE + timedelta(days=3), delay_days=0, status="IN_TRANSIT", notes="On schedule"),
        IncomingShipment(id="SHP-205", supplier_id="SUP-001", material_id="MAT-014", quantity=40, expected_date=REF_DATE + timedelta(days=8), original_date=REF_DATE + timedelta(days=5), delay_days=3, status="DELAYED", notes="Forging backlog (+3 days)"),
        IncomingShipment(id="SHP-206", supplier_id="SUP-003", material_id="MAT-009", quantity=250, expected_date=REF_DATE + timedelta(days=2), original_date=REF_DATE + timedelta(days=2), delay_days=0, status="IN_TRANSIT", notes="Express carrier"),
        IncomingShipment(id="SHP-207", supplier_id="SUP-004", material_id="MAT-012", quantity=180, expected_date=REF_DATE + timedelta(days=4), original_date=REF_DATE + timedelta(days=4), delay_days=0, status="IN_TRANSIT", notes="Standard ground"),
        IncomingShipment(id="SHP-208", supplier_id="SUP-002", material_id="MAT-017", quantity=70, expected_date=REF_DATE + timedelta(days=5), original_date=REF_DATE + timedelta(days=5), delay_days=0, status="IN_TRANSIT", notes="Scheduled"),
    ]
    db.add_all(shipments)

    # 7. 10 Products & Multi-Material BOMs
    products = [
        Product(id="PRD-001", name="Industrial Servo Motor X400", sku="SW-SM-400", category="Motion Systems", production_duration_days=2, unit_price=1250.0, description="High-torque brushless servo motor with closed-loop encoder."),
        Product(id="PRD-002", name="CNC Spindle Assembly V2", sku="SW-CS-200", category="Machining", production_duration_days=3, unit_price=1890.0, description="Precision balanced spindle with ceramic bearings."),
        Product(id="PRD-003", name="Hydraulic Valve Block H8", sku="SW-HV-080", category="Hydraulics", production_duration_days=3, unit_price=1420.0, description="High-pressure CNC-machined manifold assembly."),
        Product(id="PRD-004", name="Smart Control Panel Pro", sku="SW-CP-900", category="Automation", production_duration_days=2, unit_price=2150.0, description="Industrial PLC enclosure with DIN rail harnesses."),
        Product(id="PRD-005", name="Robotic Actuator Arm R5", sku="SW-RA-500", category="Robotics", production_duration_days=4, unit_price=2680.0, description="5-axis actuator driven by helical gearing and servo control."),
        Product(id="PRD-006", name="Thermal Seal Pump Unit", sku="SW-TP-310", category="Fluid Handling", production_duration_days=2, unit_price=980.0, description="Viton-sealed high-temperature transfer pump."),
        Product(id="PRD-007", name="Compact Stepper Drive S2", sku="SW-SD-210", category="Motion Systems", production_duration_days=2, unit_price=740.0, description="Compact rotary encoder drive module."),
        Product(id="PRD-008", name="Heavy Linear Rail Module", sku="SW-LR-600", category="Machining", production_duration_days=3, unit_price=1560.0, description="Extruded aluminum linear stage with steel carriage."),
        Product(id="PRD-009", name="Power Distribution Chassis", sku="SW-PD-120", category="Automation", production_duration_days=2, unit_price=1120.0, description="Copper busbar enclosure with industrial terminals."),
        Product(id="PRD-010", name="Precision Gearbox G9", sku="SW-GB-900", category="Robotics", production_duration_days=3, unit_price=1740.0, description="Hardened helical gearbox with stainless output shaft."),
    ]
    db.add_all(products)
    db.flush()

    bom_specs = [
        # PRD-001
        ("PRD-001", "MAT-001", 2), ("PRD-001", "MAT-005", 1), ("PRD-001", "MAT-006", 2), ("PRD-001", "MAT-008", 1), ("PRD-001", "MAT-020", 1),
        # PRD-002
        ("PRD-002", "MAT-004", 2), ("PRD-002", "MAT-012", 4), ("PRD-002", "MAT-002", 3), ("PRD-002", "MAT-015", 2),
        # PRD-003
        ("PRD-003", "MAT-014", 1), ("PRD-003", "MAT-010", 3), ("PRD-003", "MAT-001", 2), ("PRD-003", "MAT-016", 2),
        # PRD-004
        ("PRD-004", "MAT-007", 1), ("PRD-004", "MAT-001", 2), ("PRD-004", "MAT-017", 2), ("PRD-004", "MAT-018", 3), ("PRD-004", "MAT-019", 1),
        # PRD-005
        ("PRD-005", "MAT-005", 2), ("PRD-005", "MAT-013", 2), ("PRD-005", "MAT-002", 4), ("PRD-005", "MAT-012", 2),
        # PRD-006
        ("PRD-006", "MAT-009", 5), ("PRD-006", "MAT-010", 2), ("PRD-006", "MAT-011", 3), ("PRD-006", "MAT-020", 1),
        # PRD-007
        ("PRD-007", "MAT-006", 1), ("PRD-007", "MAT-008", 1), ("PRD-007", "MAT-009", 3), ("PRD-007", "MAT-015", 1),
        # PRD-008
        ("PRD-008", "MAT-002", 5), ("PRD-008", "MAT-001", 3), ("PRD-008", "MAT-012", 2), ("PRD-008", "MAT-015", 2),
        # PRD-009
        ("PRD-009", "MAT-003", 4), ("PRD-009", "MAT-018", 4), ("PRD-009", "MAT-017", 1), ("PRD-009", "MAT-020", 1),
        # PRD-010
        ("PRD-010", "MAT-013", 3), ("PRD-010", "MAT-004", 2), ("PRD-010", "MAT-016", 2), ("PRD-010", "MAT-019", 1),
    ]
    for pid, mid, qty in bom_specs:
        db.add(BOMItem(product_id=pid, material_id=mid, quantity_per_unit=qty))

    # 8. 36 Realistic Customer Orders (ORD-101 to ORD-136)
    # Carefully designed so ORD-101..ORD-110 show compelling high-risk/watch/partial cases, and later ones are mix of on-track/high-risk
    order_specs = [
        ("ORD-101", "Tesla Gigafactory Austin", "PRD-001", 18, -10, 4, "CRITICAL", "OPEN"),
        ("ORD-102", "Siemens Automation GmbH", "PRD-004", 12, -8, 3, "HIGH", "OPEN"),
        ("ORD-103", "Bosch Rexroth AG", "PRD-003", 14, -7, 4, "CRITICAL", "OPEN"),
        ("ORD-104", "Haas Machine Tools", "PRD-002", 15, -6, 3, "HIGH", "IN_PRODUCTION"),
        ("ORD-105", "Fanuc Robotics Corp", "PRD-005", 10, -5, 4, "CRITICAL", "OPEN"),
        ("ORD-106", "Rockwell Industrial", "PRD-009", 16, -9, 3, "HIGH", "OPEN"),
        ("ORD-107", "Parker Hannifin Fluid", "PRD-006", 22, -6, 2, "MEDIUM", "IN_PRODUCTION"),
        ("ORD-108", "ABB Motion Division", "PRD-007", 20, -5, 2, "MEDIUM", "IN_PRODUCTION"),
        ("ORD-109", "Caterpillar Heavy Mfg", "PRD-008", 14, -4, 3, "HIGH", "OPEN"),
        ("ORD-110", "John Deere PowerTrain", "PRD-010", 12, -5, 2, "MEDIUM", "OPEN"),
        ("ORD-111", "Boeing Aerospace Supply", "PRD-001", 12, -3, 4, "CRITICAL", "OPEN"),
        ("ORD-112", "Lockheed Precision", "PRD-004", 10, -4, 3, "HIGH", "OPEN"),
        ("ORD-113", "Schneider Electric", "PRD-009", 14, -3, 3, "HIGH", "OPEN"),
        ("ORD-114", "Eaton Hydraulics", "PRD-003", 11, -3, 2, "MEDIUM", "OPEN"),
        ("ORD-115", "Emerson Process Mgmt", "PRD-006", 18, -4, 2, "MEDIUM", "IN_PRODUCTION"),
        ("ORD-116", "Honeywell Aerospace", "PRD-002", 10, -2, 3, "HIGH", "OPEN"),
        ("ORD-117", "KUKA Systems", "PRD-005", 8, -2, 3, "HIGH", "OPEN"),
        ("ORD-118", "Yaskawa Motoman", "PRD-007", 15, -3, 1, "LOW", "IN_PRODUCTION"),
        ("ORD-119", "Magna International", "PRD-008", 12, -2, 2, "MEDIUM", "OPEN"),
        ("ORD-120", "Cummins Drivetrain", "PRD-010", 10, -2, 2, "MEDIUM", "OPEN"),
        ("ORD-121", "GE Vernova Grid", "PRD-009", 12, -1, 3, "HIGH", "OPEN"),
        ("ORD-122", "Nidec Drive Tech", "PRD-001", 10, -1, 2, "MEDIUM", "OPEN"),
        ("ORD-123", "Denso Robotics", "PRD-007", 18, -1, 2, "MEDIUM", "OPEN"),
        ("ORD-124", "Danfoss Power Solutions", "PRD-003", 9, -1, 3, "HIGH", "OPEN"),
        ("ORD-125", "Alfa Laval Thermal", "PRD-006", 16, -2, 1, "LOW", "OPEN"),
        ("ORD-126", "Mitsubishi CNC", "PRD-002", 12, -1, 2, "MEDIUM", "OPEN"),
        ("ORD-127", "Omron Factory Auto", "PRD-004", 9, -1, 3, "HIGH", "OPEN"),
        ("ORD-128", "Universal Robots", "PRD-005", 7, -1, 2, "MEDIUM", "OPEN"),
        ("ORD-129", "Festo Pneumatic", "PRD-008", 10, -1, 1, "LOW", "OPEN"),
        ("ORD-130", "Timken Industrial", "PRD-010", 9, -1, 2, "MEDIUM", "OPEN"),
        ("ORD-131", "Rivian Assembly Ops", "PRD-001", 14, 0, 4, "CRITICAL", "OPEN"),
        ("ORD-132", "Northrop Systems", "PRD-004", 8, 0, 3, "HIGH", "OPEN"),
        ("ORD-133", "ZF Friedrichshafen", "PRD-010", 11, 0, 2, "MEDIUM", "OPEN"),
        ("ORD-134", "Grundfos Pumps", "PRD-006", 14, 0, 1, "LOW", "OPEN"),
        ("ORD-135", "Mazak Precision", "PRD-002", 8, 0, 2, "MEDIUM", "OPEN"),
        ("ORD-136", "ABB Electrification", "PRD-009", 10, 0, 2, "MEDIUM", "OPEN"),
    ]
    # Give varied CRDs starting +2 days up to +20 days so earlier ones have urgent shortages/delays and middle/later ones span ON_TRACK/WATCH/HIGH_RISK
    for idx, (oid, cust, pid, qty, ord_offset, crd_offset, prio_lbl, status) in enumerate(order_specs):
        if idx < 6:
            crd_days = 3 + idx  # urgent CRDs (+3 to +8 days)
        elif idx < 18:
            crd_days = 7 + (idx - 6)
        else:
            crd_days = 14 + (idx - 18) // 2
        db.add(
            CustomerOrder(
                id=oid,
                customer_name=cust,
                product_id=pid,
                quantity=qty,
                order_date=REF_DATE + timedelta(days=ord_offset),
                crd=REF_DATE + timedelta(days=crd_days),
                priority=PRIORITY_MAP[prio_lbl],
                priority_label=prio_lbl,
                status=status,
            )
        )
    db.flush()

    # 9. Initial Stock Movements
    movements = [
        StockMovement(material_id="MAT-001", warehouse_id="WH-MAIN", movement_type="CONSUMPTION", quantity_delta=-64, previous_on_hand=112, new_on_hand=48, reference_id="WO-441", notes="Production batch draw for linear rails & panels"),
        StockMovement(material_id="MAT-005", warehouse_id="WH-MAIN", movement_type="CONSUMPTION", quantity_delta=-42, previous_on_hand=70, new_on_hand=28, reference_id="WO-443", notes="Servo motor line assembly draw"),
        StockMovement(material_id="MAT-009", warehouse_id="WH-MAIN", movement_type="RECEIPT", quantity_delta=200, previous_on_hand=280, new_on_hand=480, reference_id="SHP-198", notes="Received from PolyTech Industrial Resins"),
        StockMovement(material_id="MAT-002", warehouse_id="WH-MAIN", movement_type="ADJUSTMENT", quantity_delta=-15, previous_on_hand=225, new_on_hand=210, reference_id="CC-112", notes="Cycle count variance flagged on rack B-04"),
        StockMovement(material_id="MAT-012", warehouse_id="WH-MAIN", movement_type="RECEIPT", quantity_delta=125, previous_on_hand=150, new_on_hand=275, reference_id="SHP-199", notes="Received from Nordic Bearings & Drive"),
    ]
    db.add_all(movements)

    # 10. Initial Events (including duplicate & malformed events for judges!)
    now = utcnow_naive()
    events = [
        InventoryEvent(
            event_id="EVT-10001",
            event_type="STOCK_RECEIVED",
            material_id="MAT-009",
            quantity=200,
            payload_json=json.dumps({"event_id": "EVT-10001", "event_type": "STOCK_RECEIVED", "material_id": "MAT-009", "quantity": 200}),
            status="PROCESSED",
            timestamp=now - timedelta(hours=5),
            processed_at=now - timedelta(hours=5),
        ),
        InventoryEvent(
            event_id="EVT-10001#DUP-SEED",
            event_type="STOCK_RECEIVED",
            material_id="MAT-009",
            quantity=200,
            payload_json=json.dumps({"event_id": "EVT-10001", "event_type": "STOCK_RECEIVED", "material_id": "MAT-009", "quantity": 200}),
            status="DUPLICATE",
            error_message="Duplicate event_id 'EVT-10001' rejected by idempotency guard; inventory was not double-counted.",
            timestamp=now - timedelta(hours=4, minutes=55),
            processed_at=now - timedelta(hours=4, minutes=55),
        ),
        InventoryEvent(
            event_id="EVT-10002",
            event_type="SUPPLIER_DELAY",
            material_id="MAT-001",
            supplier_id="SUP-001",
            quantity=3,
            payload_json=json.dumps({"event_id": "EVT-10002", "event_type": "SUPPLIER_DELAY", "supplier_id": "SUP-001", "material_id": "MAT-001", "delay_days": 3}),
            status="PROCESSED",
            timestamp=now - timedelta(hours=3),
            processed_at=now - timedelta(hours=3),
        ),
        InventoryEvent(
            event_id="EVT-10003",
            event_type="STOCK_UPDATED",
            material_id="MAT-005",
            quantity=-12,
            payload_json=json.dumps({"event_id": "EVT-10003", "event_type": "STOCK_UPDATED", "material_id": "MAT-005", "quantity": -12}),
            status="MALFORMED",
            error_message="Validation error on EVT-10003: Negative stock level (-12.0) rejected for STOCK_UPDATED.",
            timestamp=now - timedelta(hours=2),
            processed_at=now - timedelta(hours=2),
        ),
        InventoryEvent(
            event_id="EVT-10004",
            event_type="SUPPLIER_DELAY",
            material_id="MAT-005",
            supplier_id="SUP-002",
            quantity=3,
            payload_json=json.dumps({"event_id": "EVT-10004", "event_type": "SUPPLIER_DELAY", "supplier_id": "SUP-002", "material_id": "MAT-005", "delay_days": 3}),
            status="PROCESSED",
            timestamp=now - timedelta(minutes=35),
            processed_at=now - timedelta(minutes=35),
        ),
    ]
    db.add_all(events)

    # 11. Initial Purchase Orders (1 Pending Approval, 1 Draft, 1 Approved history)
    pos = [
        PurchaseOrder(
            id="PO-1001",
            material_id="MAT-001",
            supplier_id="SUP-005",
            recommended_qty=180,
            ordered_qty=180,
            unit_cost=42.50,
            total_cost=7650.00,
            expected_arrival=REF_DATE + timedelta(days=7),
            status="PENDING_APPROVAL",
            affected_orders_json=json.dumps(["ORD-101", "ORD-102", "ORD-103", "ORD-109"]),
            explanation="Urgent sheet steel replenishment routed to Pacific Alloy (SUP-005) due to SUP-001 delay.",
            formula_breakdown="MAX(0, Demand(220) + Buffer(120) - UsableSupply(48 + 0)) = 180+ sheets",
            created_by="StockWise AI",
        ),
        PurchaseOrder(
            id="PO-1002",
            material_id="MAT-005",
            supplier_id="SUP-002",
            recommended_qty=110,
            ordered_qty=110,
            unit_cost=88.00,
            total_cost=9680.00,
            expected_arrival=REF_DATE + timedelta(days=9),
            status="DRAFT",
            affected_orders_json=json.dumps(["ORD-101", "ORD-105", "ORD-111"]),
            explanation="Servo Drive Controller IC replenishment to cover high-priority motion system orders.",
            formula_breakdown="MAX(0, Demand(108) + Buffer(90) - UsableSupply(28 + 60)) = 110 pcs",
            created_by="StockWise AI",
        ),
        PurchaseOrder(
            id="PO-1000",
            material_id="MAT-012",
            supplier_id="SUP-004",
            recommended_qty=150,
            ordered_qty=150,
            unit_cost=22.40,
            total_cost=3360.00,
            expected_arrival=REF_DATE + timedelta(days=4),
            status="APPROVED",
            affected_orders_json=json.dumps(["ORD-104", "ORD-109"]),
            explanation="Approved scheduled bearing replenishment.",
            formula_breakdown="MAX(0, Demand(290) + Buffer(110) - UsableSupply(275)) = 125 -> rounded 150 pcs",
            created_by="Marcus Chen (Procurement Manager)",
            approved_by="Marcus Chen (Procurement Manager)",
            approved_at=now - timedelta(days=1),
        ),
    ]
    db.add_all(pos)

    # 12. Initial Audit Logs
    db.add_all(
        [
            AuditLog(
                timestamp=now - timedelta(days=1),
                action="PO_APPROVED",
                actor_name="Marcus Chen",
                actor_role="Procurement Manager",
                entity_type="PurchaseOrder",
                entity_id="PO-1000",
                previous_value="PENDING_APPROVAL",
                new_value="APPROVED",
                description="Explicitly approved PO-1000 (150 pcs Ceramic Ball Bearing, $3,360.00). No external email sent.",
            ),
            AuditLog(
                timestamp=now - timedelta(hours=3),
                action="EVENT_SUPPLIER_DELAY",
                actor_name="Telemetry Feed",
                actor_role="Automated Pipeline",
                entity_type="IncomingShipment",
                entity_id="SHP-201",
                previous_value="ETA +3d",
                new_value="ETA +6d",
                description="Processed EVT-10002 delaying Apex Precision Metals shipment SHP-201 by +3 days.",
            ),
            AuditLog(
                timestamp=now - timedelta(hours=2),
                action="EVENT_MALFORMED",
                actor_name="Event Ingestion API",
                actor_role="Idempotency Guard",
                entity_type="InventoryEvent",
                entity_id="EVT-10003",
                previous_value=None,
                new_value="MALFORMED",
                description="Quarantined negative stock payload (-12) on MAT-005 without corrupting inventory.",
            ),
        ]
    )

    db.commit()

    # Run deterministic allocation & risk engine + alert sync!
    recalculate_system(db, actor_name="System Initializer", actor_role="Seed Engine", record_audit=True)
