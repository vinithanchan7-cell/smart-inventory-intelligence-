from datetime import date, datetime, timedelta
import pytest
import httpx
from sqlalchemy import create_engine
from sqlalchemy.pool import StaticPool
from sqlalchemy.orm import sessionmaker

from app.database import Base
from app.engines.ai_agent import run_ai_agent
from app.engines.core import BomState, MatState, OrderState, ProdState, ShipState, SupplierState, evaluate_all_orders
from app.engines.event_engine import process_event
from app.engines.po_engine import create_po_draft, generate_po_recommendations, transition_po_approval
from app.engines.recalc import compute_supplier_metrics, get_system_config, recalculate_system
from app.engines.simulator_engine import run_coplan_preview, run_what_if_simulation
from app.models import AuditLog, CustomerOrder, IncomingShipment, Material, PurchaseOrder, StockMovement, Supplier, SupplierDeliveryHistory, WarehouseStock
from app.main import _feed_health_status, execute_warehouse_transfer
from app.schemas import CoplanPreviewRequest, SimulationRequest, WarehouseTransferRequest
from app.seed import seed_database


def test_feed_health_status_uses_staleness_threshold():
    now = datetime(2026, 11, 27, 12, 0)

    assert _feed_health_status("HEALTHY", now - timedelta(minutes=60), 60, now) == ("HEALTHY", 60)
    assert _feed_health_status("HEALTHY", now - timedelta(minutes=61), 60, now) == ("DEGRADED", 61)
    assert _feed_health_status("FAILED", now - timedelta(minutes=1), 60, now) == ("FAILED", 1)


def test_agent_resolves_followup_to_previous_order(monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    db = make_test_db()

    response = run_ai_agent(
        db,
        "What materials are blocking it?",
        "Production Planner",
        [{"role": "user", "content": "Why is ORD-101 delayed?"}],
    )

    assert "Order Analysis: ORD-101" in response["answer"]
    assert any("previous user turn's entity: ORD-101" in step for step in response["method_summary"])


def test_agent_logs_provider_failure_and_returns_grounded_fallback(monkeypatch, caplog):
    monkeypatch.setenv("OPENAI_API_KEY", "test-key")
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    db = make_test_db()

    def raise_timeout(*args, **kwargs):
        raise httpx.TimeoutException("provider timeout")

    monkeypatch.setattr("app.engines.ai_agent.httpx.post", raise_timeout)
    caplog.set_level("WARNING", logger="app.engines.ai_agent")

    response = run_ai_agent(db, "Why is ORD-101 delayed?", "Production Planner")

    assert response["mode"] == "DETERMINISTIC_GROUNDED_FALLBACK"
    assert "TimeoutException" in caplog.text


def make_test_db():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False})
    Base.metadata.create_all(bind=engine)
    Session = sessionmaker(bind=engine)
    db = Session()
    seed_database(db, force=True)
    return db


def test_deterministic_allocation_priority_order():
    ref = date(2026, 11, 27)
    materials = {
        "MAT-1": MatState("MAT-1", "Steel", "Metals", "pcs", on_hand=10, safety_stock=2, overstock_threshold=100, unit_cost=10, supplier_id="SUP-1", alternative_supplier_id=None)
    }
    products = {"PRD-1": ProdState("PRD-1", "Widget", production_duration_days=2)}
    boms = [BomState("PRD-1", "MAT-1", 1)]
    suppliers = {"SUP-1": SupplierState("SUP-1", "SteelCo", 5, "ACTIVE", 95.0)}
    # Order B has earlier CRD than Order A; Order C has same CRD as Order A but higher priority
    orders = [
        OrderState("ORD-A", "Cust A", "PRD-1", 6, ref - timedelta(days=5), ref + timedelta(days=6), 2, "MEDIUM", "OPEN"),
        OrderState("ORD-B", "Cust B", "PRD-1", 6, ref - timedelta(days=1), ref + timedelta(days=4), 1, "LOW", "OPEN"),
        OrderState("ORD-C", "Cust C", "PRD-1", 4, ref - timedelta(days=2), ref + timedelta(days=6), 4, "CRITICAL", "OPEN"),
    ]
    evals, total_alloc, _ = evaluate_all_orders(orders, products, boms, materials, [], suppliers, ref)
    # ORD-B (earliest CRD) gets 6; ORD-C (same CRD as A, higher priority) gets remaining 4; ORD-A gets 0
    assert evals["ORD-B"].allocated_units == 6
    assert evals["ORD-C"].allocated_units == 4
    assert evals["ORD-A"].allocated_units == 0
    assert total_alloc["MAT-1"] == 10.0  # Never exceeds available stock


def test_projected_ship_date_and_uncertainty():
    ref = date(2026, 11, 27)
    materials = {
        "MAT-1": MatState("MAT-1", "Steel", "Metals", "pcs", on_hand=0, safety_stock=5, overstock_threshold=100, unit_cost=10, supplier_id="SUP-1", alternative_supplier_id=None)
    }
    products = {"PRD-1": ProdState("PRD-1", "Widget", production_duration_days=3)}
    boms = [BomState("PRD-1", "MAT-1", 1)]
    suppliers = {"SUP-1": SupplierState("SUP-1", "SteelCo", 5, "ACTIVE", 95.0)}
    shipments = [ShipState("SHP-1", "SUP-1", "MAT-1", 5, ref + timedelta(days=4), ref + timedelta(days=4), 0, "IN_TRANSIT")]
    orders = [
        OrderState("ORD-1", "CoveredByIncoming", "PRD-1", 5, ref, ref + timedelta(days=6), 2, "MEDIUM", "OPEN"),
        OrderState("ORD-2", "Uncovered", "PRD-1", 5, ref, ref + timedelta(days=8), 2, "MEDIUM", "OPEN"),
    ]
    evals, _, _ = evaluate_all_orders(orders, products, boms, materials, shipments, suppliers, ref)
    # ORD-1: material ready ref+4, +3d prod = ref+7 > crd(ref+6) -> HIGH_RISK with 1d delay
    assert evals["ORD-1"].projected_ship_date == ref + timedelta(days=7)
    assert evals["ORD-1"].delay_days == 1
    assert evals["ORD-1"].risk_level == "HIGH_RISK"
    # ORD-2: uncovered -> uncertainty_flag True, projected_ship_date None
    assert evals["ORD-2"].uncertainty_flag is True
    assert evals["ORD-2"].projected_ship_date is None


def test_idempotent_duplicate_and_malformed_events():
    db = make_test_db()
    mat_before = db.query(Material).filter(Material.id == "MAT-001").first().on_hand

    ev1 = process_event(db, {"event_id": "EVT-TEST-1", "event_type": "STOCK_RECEIVED", "material_id": "MAT-001", "quantity": 25})
    assert ev1.status == "PROCESSED"
    assert db.query(Material).filter(Material.id == "MAT-001").first().on_hand == mat_before + 25

    # Duplicate event must NOT double count
    ev2 = process_event(db, {"event_id": "EVT-TEST-1", "event_type": "STOCK_RECEIVED", "material_id": "MAT-001", "quantity": 25})
    assert ev2.status == "DUPLICATE"
    assert db.query(Material).filter(Material.id == "MAT-001").first().on_hand == mat_before + 25

    # Malformed negative stock event must be quarantined without corrupting stock
    ev3 = process_event(db, {"event_id": "EVT-TEST-BAD", "event_type": "STOCK_UPDATED", "material_id": "MAT-001", "quantity": -99})
    assert ev3.status == "MALFORMED"
    assert db.query(Material).filter(Material.id == "MAT-001").first().on_hand == mat_before + 25


def test_malformed_event_shapes_are_quarantined_without_crashing():
    db = make_test_db()
    mat_before = db.query(Material).filter(Material.id == "MAT-001").first().on_hand
    payloads = [
        {"event_id": "EVT-BAD-TYPE", "event_type": ["STOCK_RECEIVED"], "material_id": "MAT-001", "quantity": 1},
        {"event_id": "EVT-BAD-QUANTITY", "event_type": "STOCK_RECEIVED", "material_id": "MAT-001", "quantity": []},
        {"event_id": ["EVT-BAD-ID"], "event_type": "STOCK_RECEIVED", "material_id": "MAT-001", "quantity": 1},
        ["not", "an", "event", "object"],
    ]

    quarantined = [process_event(db, payload) for payload in payloads]

    assert all(event.status == "MALFORMED" for event in quarantined)
    assert db.query(Material).filter(Material.id == "MAT-001").first().on_hand == mat_before


def test_inventory_consumption_event_is_idempotent_and_updates_main_stock():
    db = make_test_db()
    material = db.query(Material).filter(Material.id == "MAT-001").first()
    main_stock = db.query(WarehouseStock).filter_by(material_id="MAT-001", warehouse_id="WH-MAIN").first()
    before_on_hand = material.on_hand
    before_ledger = material.system_recorded_on_hand
    before_warehouse = main_stock.on_hand
    payload = {
        "event_id": "EVT-CONSUMPTION-1",
        "event_type": "INVENTORY_CONSUMPTION",
        "material_id": "MAT-001",
        "quantity": 5,
    }

    processed = process_event(db, payload)
    duplicate = process_event(db, payload)

    assert processed.status == "PROCESSED"
    assert processed.event_type == "STOCK_CONSUMPTION"
    assert duplicate.status == "DUPLICATE"
    assert material.on_hand == before_on_hand - 5
    assert material.system_recorded_on_hand == before_ledger - 5
    assert main_stock.on_hand == before_warehouse - 5


def test_supplier_delivery_event_receives_shipment_once_and_updates_reliability():
    db = make_test_db()
    material = db.query(Material).filter(Material.id == "MAT-001").first()
    shipment = db.query(IncomingShipment).filter_by(id="SHP-201").first()
    main_stock = db.query(WarehouseStock).filter_by(material_id="MAT-001", warehouse_id="WH-MAIN").first()
    before_on_hand = material.on_hand
    before_warehouse = main_stock.on_hand
    before_delivery_count = db.query(SupplierDeliveryHistory).filter_by(supplier_id=shipment.supplier_id).count()
    before_supplier_metrics = compute_supplier_metrics(db)[shipment.supplier_id]
    payload = {
        "event_id": "EVT-SUPPLIER-DELIVERY-1",
        "event_type": "SUPPLIER_DELIVERED",
        "shipment_id": shipment.id,
        "timestamp": "2026-12-04T10:00:00",
    }

    processed = process_event(db, payload)
    duplicate = process_event(db, payload)

    assert processed.status == "PROCESSED"
    assert processed.event_type == "SUPPLIER_DELIVERY"
    assert duplicate.status == "DUPLICATE"
    assert shipment.status == "RECEIVED"
    assert material.on_hand == before_on_hand + shipment.quantity
    assert main_stock.on_hand == before_warehouse + shipment.quantity
    assert db.query(SupplierDeliveryHistory).filter_by(supplier_id=shipment.supplier_id).count() == before_delivery_count + 1
    after_supplier_metrics = compute_supplier_metrics(db)[shipment.supplier_id]
    assert after_supplier_metrics["total_deliveries"] == before_supplier_metrics["total_deliveries"] + 1
    assert after_supplier_metrics["late_deliveries"] == before_supplier_metrics["late_deliveries"] + 1
    assert after_supplier_metrics["reliability_pct"] < before_supplier_metrics["reliability_pct"]


def test_stock_discrepancy_event_preserves_ledger_value_and_records_physical_count():
    db = make_test_db()
    material = db.query(Material).filter(Material.id == "MAT-001").first()
    main_stock = db.query(WarehouseStock).filter_by(material_id="MAT-001", warehouse_id="WH-MAIN").first()

    event = process_event(
        db,
        {
            "event_id": "EVT-STOCK-COUNT-1",
            "event_type": "STOCK_DISCREPANCY",
            "material_id": "MAT-001",
            "physical_on_hand": 40,
        },
    )

    assert event.status == "PROCESSED"
    assert material.on_hand == 40
    assert material.system_recorded_on_hand == 48
    assert main_stock.on_hand == 40
    assert material.discrepancy_notes


def test_event_timestamps_normalize_to_utc_and_reject_invalid_values():
    db = make_test_db()
    material = db.query(Material).filter(Material.id == "MAT-001").first()
    before = material.on_hand

    valid = process_event(
        db,
        {
            "event_id": "EVT-TZ-TEST",
            "event_type": "STOCK_RECEIVED",
            "material_id": "MAT-001",
            "quantity": 5,
            "timestamp": "2026-11-27T12:00:00+05:30",
        },
    )

    assert valid.status == "PROCESSED"
    assert valid.timestamp == datetime(2026, 11, 27, 6, 30)

    for event_id, timestamp in (
        ("EVT-BAD-TIMESTAMP", "not-an-ISO-timestamp"),
        ("EVT-NONSTRING-TIMESTAMP", {"not": "an ISO timestamp"}),
    ):
        invalid = process_event(
            db,
            {
                "event_id": event_id,
                "event_type": "STOCK_RECEIVED",
                "material_id": "MAT-001",
                "quantity": 50,
                "timestamp": timestamp,
            },
        )
        assert invalid.status == "MALFORMED"
        assert "Malformed timestamp" in invalid.error_message

    assert material.on_hand == before + 5


def test_human_approval_and_non_destructive_simulation():
    db = make_test_db()
    before_mat = db.query(Material).filter(Material.id == "MAT-001").first().on_hand

    # Simulation with apply_changes=False must NOT alter database
    sim = run_what_if_simulation(
        db,
        SimulationRequest(scenario_type="STOCK_REDUCTION", material_id="MAT-001", reduction_qty=20, apply_changes=False),
    )
    assert sim["applied_to_live_db"] is False
    assert db.query(Material).filter(Material.id == "MAT-001").first().on_hand == before_mat

    # PO cannot be created directly as APPROVED
    with pytest.raises(ValueError):
        create_po_draft(db, "MAT-001", "SUP-005", 50, None, "APPROVED", [], "", "AI", "Agent")

    po = create_po_draft(db, "MAT-001", "SUP-005", 50, None, "DRAFT", ["ORD-101"], "Urgent", "Marcus", "Procurement Manager")
    assert po.status == "DRAFT"
    approved = transition_po_approval(db, po.id, "APPROVE", "Marcus", "Procurement Manager", confirmed=True)
    assert approved.status == "APPROVED"


def test_approved_po_shipment_counts_once_in_replenishment_supply():
    db = make_test_db()
    cfg = get_system_config(db)
    for order in db.query(CustomerOrder).filter(CustomerOrder.status.notin_(["CANCELLED", "COMPLETED"])).all():
        order.crd = cfg.reference_date + timedelta(days=30)
    po = db.query(PurchaseOrder).filter_by(id="PO-1002").first()
    po.ordered_qty = 20
    po.recommended_qty = 20
    po.expected_arrival = cfg.reference_date + timedelta(days=1)
    db.commit()
    recalculate_system(db)

    recommendation_before = next(
        item for item in generate_po_recommendations(db) if item["material_id"] == "MAT-005"
    )
    transition_po_approval(db, po.id, "APPROVE", "Test Planner", "Procurement Manager", confirmed=True)
    recommendation_after = next(
        item for item in generate_po_recommendations(db) if item["material_id"] == "MAT-005"
    )

    assert recommendation_after["usable_supply"] - recommendation_before["usable_supply"] == pytest.approx(20)
    assert recommendation_after["recommended_qty"] == pytest.approx(
        recommendation_before["recommended_qty"] - 20
    )


def test_open_po_after_earliest_shortage_crd_is_not_usable_supply():
    db = make_test_db()
    cfg = get_system_config(db)
    for order in db.query(CustomerOrder).filter(CustomerOrder.status.notin_(["CANCELLED", "COMPLETED"])).all():
        order.crd = cfg.reference_date + timedelta(days=1)
    po = db.query(PurchaseOrder).filter_by(id="PO-1002").first()
    po.status = "PENDING_APPROVAL"
    po.ordered_qty = 20
    po.expected_arrival = cfg.reference_date + timedelta(days=1)
    db.commit()
    recalculate_system(db)

    timely_supply = next(
        item["usable_supply"] for item in generate_po_recommendations(db) if item["material_id"] == "MAT-005"
    )
    po.expected_arrival = cfg.reference_date + timedelta(days=2)
    db.commit()
    recalculate_system(db)
    late_supply = next(
        item["usable_supply"] for item in generate_po_recommendations(db) if item["material_id"] == "MAT-005"
    )

    assert timely_supply - late_supply == pytest.approx(20)


def test_transfer_out_of_main_warehouse_updates_material_on_hand():
    db = make_test_db()
    material = db.query(Material).filter_by(id="MAT-001").first()
    main_stock = db.query(WarehouseStock).filter_by(material_id="MAT-001", warehouse_id="WH-MAIN").first()
    west_stock = db.query(WarehouseStock).filter_by(material_id="MAT-001", warehouse_id="WH-WEST").first()
    before_on_hand = material.on_hand
    before_ledger = material.system_recorded_on_hand
    before_west = west_stock.on_hand

    execute_warehouse_transfer(
        WarehouseTransferRequest(
            material_id="MAT-001",
            from_warehouse="WH-MAIN",
            to_warehouse="WH-WEST",
            quantity=5,
        ),
        db,
    )

    assert material.on_hand == before_on_hand - 5
    assert material.system_recorded_on_hand == before_ledger - 5
    assert main_stock.on_hand == before_on_hand - 5
    assert west_stock.on_hand == before_west + 5
    movement = db.query(StockMovement).filter_by(material_id="MAT-001").order_by(StockMovement.id.desc()).first()
    assert movement.warehouse_id == "WH-WEST"
    assert movement.quantity_delta == 5


def test_coplan_preview_recalculates_and_leaves_operational_records_unchanged():
    db = make_test_db()
    material_before = db.query(Material).filter(Material.id == "MAT-001").first().on_hand
    shipments_before = db.query(IncomingShipment).count()
    purchase_orders_before = db.query(PurchaseOrder).count()

    result = run_coplan_preview(
        db,
        CoplanPreviewRequest(
            order_id="ORD-112",
            material_id="MAT-001",
            supplier_id="SUP-005",
            quantity=100,
            record_simulation=True,
        ),
    )

    assert result["order"]["id"] == "ORD-112"
    assert result["material"]["id"] == "MAT-001"
    assert result["supplier"]["id"] == "SUP-005"
    assert result["quantity"] == 100
    assert result["simulated"]["projected_ship_date"] is not None
    assert result["audit_id"] is not None
    assert db.query(Material).filter(Material.id == "MAT-001").first().on_hand == material_before
    assert db.query(IncomingShipment).count() == shipments_before
    assert db.query(PurchaseOrder).count() == purchase_orders_before
    assert db.query(AuditLog).filter(AuditLog.action == "AI_COPLAN_SIMULATION").count() == 1


def test_supplier_delay_preview_returns_audit_and_shipment_impacts():
    db = make_test_db()
    before_shipments = [
        (shipment.id, shipment.expected_date, shipment.status, shipment.delay_days)
        for shipment in db.query(IncomingShipment).filter(IncomingShipment.supplier_id == "SUP-001").all()
    ]

    sim = run_what_if_simulation(
        db,
        SimulationRequest(
            scenario_type="SUPPLIER_DELAY",
            supplier_id="SUP-001",
            delay_days=4,
            apply_changes=False,
        ),
    )

    assert sim["audit_id"] > 0
    assert sim["shipment_impacts"]
    assert all(impact["impact"] == "DELAYED" for impact in sim["shipment_impacts"])
    assert all("blocking_materials" in order for order in sim["impacted_orders"])
    after_shipments = [
        (shipment.id, shipment.expected_date, shipment.status, shipment.delay_days)
        for shipment in db.query(IncomingShipment).filter(IncomingShipment.supplier_id == "SUP-001").all()
    ]
    assert after_shipments == before_shipments


def test_supplier_failure_preview_marks_newly_blocked_shipments():
    db = make_test_db()

    sim = run_what_if_simulation(
        db,
        SimulationRequest(
            scenario_type="SUPPLIER_FAILURE",
            supplier_id="SUP-001",
            apply_changes=False,
        ),
    )

    assert sim["shipment_impacts"]
    assert all(impact["blocked"] for impact in sim["shipment_impacts"])
    assert all(impact["impact"] == "BLOCKED" for impact in sim["shipment_impacts"])


def test_supplier_reliability_uses_promised_and_actual_dates():
    db = make_test_db()
    delivery = (
        db.query(SupplierDeliveryHistory)
        .filter(SupplierDeliveryHistory.supplier_id == "SUP-004")
        .first()
    )
    delivery.actual_date = delivery.promised_date + timedelta(days=2)
    delivery.status = "ON_TIME"
    delivery.delay_days = 0
    db.add(
        Supplier(
            id="SUP-NO-HISTORY",
            name="New Supplier",
            contact_name="Contact",
            email="new@example.test",
            phone="555-0100",
            location="New Location",
            status="ACTIVE",
        )
    )
    db.commit()

    metrics = compute_supplier_metrics(db)

    assert metrics["SUP-004"]["total_deliveries"] == 10
    assert metrics["SUP-004"]["on_time_deliveries"] == 9
    assert metrics["SUP-004"]["late_deliveries"] == 1
    assert metrics["SUP-004"]["reliability_pct"] == 90.0
    assert metrics["SUP-004"]["avg_delay_days"] == 2.0
    assert metrics["SUP-NO-HISTORY"]["reliability_pct"] is None
    assert metrics["SUP-NO-HISTORY"]["avg_delay_days"] is None


def test_fastapi_endpoints_end_to_end(monkeypatch, request):
    from fastapi.testclient import TestClient
    from app.main import app

    test_engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    test_session_factory = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)
    monkeypatch.setattr("app.database.engine", test_engine)
    monkeypatch.setattr("app.database.SessionLocal", test_session_factory)
    monkeypatch.setattr("app.main.engine", test_engine)
    monkeypatch.setattr("app.main.SessionLocal", test_session_factory)
    Base.metadata.create_all(bind=test_engine)
    db = test_session_factory()
    seed_database(db, force=True)
    db.close()
    request.addfinalizer(test_engine.dispose)

    with TestClient(app) as client:
        assert client.get("/api/health").status_code == 200
        dash = client.get("/api/dashboard?role=Procurement+Manager").json()
        assert dash["kpis"]["total_active_orders"] >= 30
        assert dash["kpis"]["materials_with_available_stock"] >= 0
        assert dash["kpis"]["materials_with_uncovered_shortages"] >= 0
        assert dash["kpis"]["open_purchase_orders"] == dash["kpis"]["pending_po_approvals"]
        assert dash["kpis"]["supplier_on_time_pct"] is None or 0 <= dash["kpis"]["supplier_on_time_pct"] <= 100
        assert all(
            point["total_orders"]
            == point["at_risk_orders"] + point["watch_orders"] + point["on_track_orders"]
            for point in dash["charts"]["backlog_trend"]
        )
        assert len(dash["charts"]["supplier_reliability"]) == 5

        mats = client.get("/api/materials").json()
        assert len(mats["materials"]) >= 20
        assert len(mats["transfers"]) >= 1

        suppliers = client.get("/api/suppliers").json()["suppliers"]
        assert suppliers
        assert all("delayed_deliveries" in supplier for supplier in suppliers)

        ords = client.get("/api/orders").json()
        assert len(ords["orders"]) >= 30

        baseline_response = client.post(
            "/api/agent/chat",
            json={
                "message": "Why is ORD-101 delayed?",
                "role": "Production Planner",
                "interaction_mode": "ANSWER",
            },
        )
        assert baseline_response.status_code == 200
        baseline = baseline_response.json()
        assert baseline["interaction_mode"] == "ANSWER"
        assert baseline["interaction_id"]
        assert baseline["evidence_cards"] == []
        assert baseline["recommended_actions"] == []
        assert "confidence" not in baseline

        agent_response = client.post(
            "/api/agent/chat",
            json={"message": "Why is ORD-101 delayed?", "role": "Production Planner", "interaction_mode": "GUIDED"},
        )
        assert agent_response.status_code == 200
        agent = agent_response.json()
        assert "ORD-101" in agent["answer"]
        assert agent["interaction_mode"] == "GUIDED"
        assert agent["interaction_id"]
        assert agent["method_summary"]

        feedback = client.post(
            "/api/agent/feedback",
            json={
                "interaction_id": agent["interaction_id"],
                "helpful": True,
                "task_success": True,
                "trust_rating": 4,
                "control_rating": 5,
                "effort_rating": 2,
            },
        )
        assert feedback.status_code == 200
        evaluation = client.get("/api/agent/evaluation").json()
        assert evaluation["baseline"]["sample_count"] >= 1
        assert evaluation["hai"]["feedback_count"] >= 1
        assert evaluation["hai"]["task_success_rate_pct"] == 100.0
        assert evaluation["hai"]["avg_trust_rating"] == 4.0
        assert client.post(
            "/api/agent/feedback",
            json={
                "interaction_id": agent["interaction_id"],
                "helpful": True,
                "task_success": True,
                "trust_rating": 4,
                "control_rating": 5,
                "effort_rating": 2,
            },
        ).status_code == 409

        sim = client.post("/api/simulate", json={"scenario_type": "SUPPLIER_DELAY", "supplier_id": "SUP-001", "delay_days": 3}).json()
        assert "before_risk_counts" in sim and "after_risk_counts" in sim

        coplan_preview = client.post(
            "/api/agent/coplan/preview",
            json={
                "order_id": "ORD-112",
                "material_id": "MAT-001",
                "supplier_id": "SUP-005",
                "quantity": 100,
            },
        )
        assert coplan_preview.status_code == 200
        assert coplan_preview.json()["simulated"]["risk_level"] in ("HIGH_RISK", "WATCH", "ON_TRACK")
        invalid_supplier = client.post(
            "/api/agent/coplan/preview",
            json={
                "order_id": "ORD-112",
                "material_id": "MAT-001",
                "supplier_id": "SUP-004",
                "quantity": 100,
            },
        )
        assert invalid_supplier.status_code == 400

