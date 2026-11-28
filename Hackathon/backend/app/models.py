from datetime import datetime, date
from sqlalchemy import (
    Column,
    Integer,
    String,
    Float,
    Boolean,
    Date,
    DateTime,
    ForeignKey,
    Text,
)
from sqlalchemy.orm import relationship
from .database import Base
from .time_utils import utcnow_naive


class Supplier(Base):
    __tablename__ = "suppliers"

    id = Column(String, primary_key=True, index=True)
    name = Column(String, nullable=False)
    contact_name = Column(String, nullable=False)
    email = Column(String, nullable=False)
    phone = Column(String, nullable=False)
    location = Column(String, nullable=False)
    lead_time_days = Column(Integer, nullable=False, default=7)
    status = Column(String, nullable=False, default="ACTIVE")  # ACTIVE, DELAYED, AT_RISK, UNAVAILABLE
    notes = Column(Text, default="")

    materials = relationship("Material", foreign_keys="Material.supplier_id", back_populates="supplier")
    deliveries = relationship("SupplierDeliveryHistory", back_populates="supplier", cascade="all, delete-orphan")
    shipments = relationship("IncomingShipment", back_populates="supplier", cascade="all, delete-orphan")


class Material(Base):
    __tablename__ = "materials"

    id = Column(String, primary_key=True, index=True)
    name = Column(String, nullable=False)
    category = Column(String, nullable=False)
    unit = Column(String, nullable=False, default="pcs")
    on_hand = Column(Float, nullable=False, default=0.0)
    incoming = Column(Float, nullable=False, default=0.0)
    allocated = Column(Float, nullable=False, default=0.0)
    safety_stock = Column(Float, nullable=False, default=50.0)
    overstock_threshold = Column(Float, nullable=False, default=500.0)
    unit_cost = Column(Float, nullable=False, default=10.0)
    supplier_id = Column(String, ForeignKey("suppliers.id"), nullable=True)
    alternative_supplier_id = Column(String, ForeignKey("suppliers.id"), nullable=True)
    expected_incoming_date = Column(Date, nullable=True)
    system_recorded_on_hand = Column(Float, nullable=True)
    discrepancy_notes = Column(Text, nullable=True)
    updated_at = Column(DateTime, default=utcnow_naive, onupdate=utcnow_naive)

    supplier = relationship("Supplier", foreign_keys=[supplier_id], back_populates="materials")
    alternative_supplier = relationship("Supplier", foreign_keys=[alternative_supplier_id])
    warehouse_stocks = relationship("WarehouseStock", back_populates="material", cascade="all, delete-orphan")
    shipments = relationship("IncomingShipment", back_populates="material", cascade="all, delete-orphan")
    movements = relationship("StockMovement", back_populates="material", cascade="all, delete-orphan")


class WarehouseStock(Base):
    __tablename__ = "warehouse_stocks"

    id = Column(Integer, primary_key=True, autoincrement=True)
    warehouse_id = Column(String, nullable=False, index=True)
    warehouse_name = Column(String, nullable=False)
    material_id = Column(String, ForeignKey("materials.id"), nullable=False, index=True)
    on_hand = Column(Float, nullable=False, default=0.0)
    safety_stock = Column(Float, nullable=False, default=20.0)
    transfer_time_days = Column(Integer, nullable=False, default=1)

    material = relationship("Material", back_populates="warehouse_stocks")


class SupplierDeliveryHistory(Base):
    __tablename__ = "supplier_delivery_history"

    id = Column(Integer, primary_key=True, autoincrement=True)
    supplier_id = Column(String, ForeignKey("suppliers.id"), nullable=False, index=True)
    material_id = Column(String, ForeignKey("materials.id"), nullable=False)
    promised_date = Column(Date, nullable=False)
    actual_date = Column(Date, nullable=False)
    quantity = Column(Float, nullable=False)
    status = Column(String, nullable=False)  # ON_TIME, LATE
    delay_days = Column(Integer, nullable=False, default=0)

    supplier = relationship("Supplier", back_populates="deliveries")


class IncomingShipment(Base):
    __tablename__ = "incoming_shipments"

    id = Column(String, primary_key=True, index=True)
    supplier_id = Column(String, ForeignKey("suppliers.id"), nullable=False, index=True)
    material_id = Column(String, ForeignKey("materials.id"), nullable=False, index=True)
    quantity = Column(Float, nullable=False)
    expected_date = Column(Date, nullable=False)
    original_date = Column(Date, nullable=False)
    delay_days = Column(Integer, nullable=False, default=0)
    status = Column(String, nullable=False, default="IN_TRANSIT")  # IN_TRANSIT, DELAYED, RECEIVED, CANCELLED
    notes = Column(Text, default="")

    supplier = relationship("Supplier", back_populates="shipments")
    material = relationship("Material", back_populates="shipments")


class Product(Base):
    __tablename__ = "products"

    id = Column(String, primary_key=True, index=True)
    name = Column(String, nullable=False)
    sku = Column(String, nullable=False, unique=True)
    category = Column(String, nullable=False)
    production_duration_days = Column(Integer, nullable=False, default=3)
    unit_price = Column(Float, nullable=False, default=250.0)
    description = Column(Text, default="")

    bom_items = relationship("BOMItem", back_populates="product", cascade="all, delete-orphan")
    orders = relationship("CustomerOrder", back_populates="product")


class BOMItem(Base):
    __tablename__ = "bom_items"

    id = Column(Integer, primary_key=True, autoincrement=True)
    product_id = Column(String, ForeignKey("products.id"), nullable=False, index=True)
    material_id = Column(String, ForeignKey("materials.id"), nullable=False, index=True)
    quantity_per_unit = Column(Float, nullable=False)

    product = relationship("Product", back_populates="bom_items")
    material = relationship("Material")


class CustomerOrder(Base):
    __tablename__ = "customer_orders"

    id = Column(String, primary_key=True, index=True)
    customer_name = Column(String, nullable=False)
    product_id = Column(String, ForeignKey("products.id"), nullable=False, index=True)
    quantity = Column(Integer, nullable=False)
    order_date = Column(Date, nullable=False)
    crd = Column(Date, nullable=False)
    priority = Column(Integer, nullable=False, default=2)  # 4=CRITICAL, 3=HIGH, 2=MEDIUM, 1=LOW
    priority_label = Column(String, nullable=False, default="MEDIUM")
    status = Column(String, nullable=False, default="OPEN")  # OPEN, IN_PRODUCTION, PARTIAL, COMPLETED, CANCELLED

    allocated_units = Column(Float, nullable=False, default=0.0)
    material_coverage_pct = Column(Float, nullable=False, default=0.0)
    shortage_units = Column(Float, nullable=False, default=0.0)
    material_availability_date = Column(Date, nullable=True)
    projected_ship_date = Column(Date, nullable=True)
    delay_days = Column(Integer, nullable=False, default=0)
    uncertainty_flag = Column(Boolean, nullable=False, default=False)
    uncertainty_reason = Column(Text, nullable=True)
    risk_level = Column(String, nullable=False, default="ON_TRACK")  # ON_TRACK, WATCH, HIGH_RISK
    risk_reason = Column(Text, default="")
    recommended_action = Column(Text, default="")
    affected_materials_json = Column(Text, default="[]")

    product = relationship("Product", back_populates="orders")
    allocations = relationship("OrderAllocation", back_populates="order", cascade="all, delete-orphan")


class OrderAllocation(Base):
    __tablename__ = "order_allocations"

    id = Column(Integer, primary_key=True, autoincrement=True)
    order_id = Column(String, ForeignKey("customer_orders.id"), nullable=False, index=True)
    material_id = Column(String, ForeignKey("materials.id"), nullable=False, index=True)
    required_qty = Column(Float, nullable=False)
    allocated_on_hand = Column(Float, nullable=False, default=0.0)
    allocated_incoming = Column(Float, nullable=False, default=0.0)
    allocated_qty = Column(Float, nullable=False, default=0.0)
    shortage_qty = Column(Float, nullable=False, default=0.0)
    available_by_date = Column(Date, nullable=True)
    status = Column(String, nullable=False, default="SHORTAGE")  # ALLOCATED, PARTIAL, SHORTAGE
    reasoning = Column(Text, default="")

    order = relationship("CustomerOrder", back_populates="allocations")
    material = relationship("Material")


class PurchaseOrder(Base):
    __tablename__ = "purchase_orders"

    id = Column(String, primary_key=True, index=True)
    material_id = Column(String, ForeignKey("materials.id"), nullable=False, index=True)
    supplier_id = Column(String, ForeignKey("suppliers.id"), nullable=False)
    recommended_qty = Column(Float, nullable=False)
    ordered_qty = Column(Float, nullable=False)
    unit_cost = Column(Float, nullable=False)
    total_cost = Column(Float, nullable=False)
    expected_arrival = Column(Date, nullable=False)
    status = Column(String, nullable=False, default="DRAFT")
    # RECOMMENDATION, DRAFT, PENDING_APPROVAL, APPROVED, REJECTED, CANCELLED
    affected_orders_json = Column(Text, default="[]")
    explanation = Column(Text, default="")
    formula_breakdown = Column(Text, default="")
    created_by = Column(String, default="StockWise AI")
    approved_by = Column(String, nullable=True)
    approved_at = Column(DateTime, nullable=True)
    rejection_reason = Column(Text, nullable=True)
    created_at = Column(DateTime, default=utcnow_naive)
    updated_at = Column(DateTime, default=utcnow_naive, onupdate=utcnow_naive)

    material = relationship("Material")
    supplier = relationship("Supplier")


class InventoryEvent(Base):
    __tablename__ = "inventory_events"

    id = Column(Integer, primary_key=True, autoincrement=True)
    event_id = Column(String, unique=True, nullable=True, index=True)
    event_type = Column(String, nullable=False)
    material_id = Column(String, nullable=True)
    order_id = Column(String, nullable=True)
    supplier_id = Column(String, nullable=True)
    quantity = Column(Float, nullable=True)
    payload_json = Column(Text, nullable=False)
    status = Column(String, nullable=False, default="PROCESSED")
    # PROCESSED, DUPLICATE, MALFORMED, FAILED, QUARANTINED
    error_message = Column(Text, nullable=True)
    timestamp = Column(DateTime, default=utcnow_naive)
    processed_at = Column(DateTime, default=utcnow_naive)


class StockMovement(Base):
    __tablename__ = "stock_movements"

    id = Column(Integer, primary_key=True, autoincrement=True)
    material_id = Column(String, ForeignKey("materials.id"), nullable=False, index=True)
    warehouse_id = Column(String, nullable=False, default="WH-MAIN")
    movement_type = Column(String, nullable=False)  # RECEIPT, ALLOCATION, ADJUSTMENT, CONSUMPTION, TRANSFER
    quantity_delta = Column(Float, nullable=False)
    previous_on_hand = Column(Float, nullable=False)
    new_on_hand = Column(Float, nullable=False)
    reference_id = Column(String, nullable=True)
    notes = Column(Text, default="")
    created_at = Column(DateTime, default=utcnow_naive)

    material = relationship("Material", back_populates="movements")


class Alert(Base):
    __tablename__ = "alerts"

    id = Column(String, primary_key=True, index=True)
    alert_type = Column(String, nullable=False, index=True)
    severity = Column(String, nullable=False, index=True)  # CRITICAL, HIGH, MEDIUM, LOW
    title = Column(String, nullable=False)
    description = Column(Text, nullable=False)
    material_id = Column(String, nullable=True)
    order_id = Column(String, nullable=True)
    supplier_id = Column(String, nullable=True)
    event_id = Column(String, nullable=True)
    recommended_action = Column(Text, default="")
    status = Column(String, nullable=False, default="ACTIVE")  # ACTIVE, ACKNOWLEDGED, RESOLVED
    acknowledged_by = Column(String, nullable=True)
    resolved_by = Column(String, nullable=True)
    dedupe_key = Column(String, nullable=True, index=True)
    created_at = Column(DateTime, default=utcnow_naive)
    updated_at = Column(DateTime, default=utcnow_naive, onupdate=utcnow_naive)


class AuditLog(Base):
    __tablename__ = "audit_logs"

    id = Column(Integer, primary_key=True, autoincrement=True)
    timestamp = Column(DateTime, default=utcnow_naive, index=True)
    action = Column(String, nullable=False, index=True)
    actor_name = Column(String, nullable=False)
    actor_role = Column(String, nullable=False)
    entity_type = Column(String, nullable=False)
    entity_id = Column(String, nullable=False)
    previous_value = Column(Text, nullable=True)
    new_value = Column(Text, nullable=True)
    description = Column(Text, nullable=False)


class AgentInteraction(Base):
    __tablename__ = "agent_interactions"

    id = Column(String, primary_key=True)
    created_at = Column(DateTime, default=utcnow_naive, nullable=False, index=True)
    role = Column(String, nullable=False)
    interaction_mode = Column(String, nullable=False, index=True)
    response_time_ms = Column(Integer, nullable=False)
    helpful = Column(Boolean, nullable=True)
    task_success = Column(Boolean, nullable=True)
    trust_rating = Column(Integer, nullable=True)
    control_rating = Column(Integer, nullable=True)
    effort_rating = Column(Integer, nullable=True)
    feedback_submitted_at = Column(DateTime, nullable=True)


class SystemConfig(Base):
    __tablename__ = "system_config"

    id = Column(Integer, primary_key=True, default=1)
    watch_buffer_days = Column(Integer, nullable=False, default=2)
    feed_stale_minutes = Column(Integer, nullable=False, default=60)
    target_buffer_multiplier = Column(Float, nullable=False, default=1.0)
    feed_status = Column(String, nullable=False, default="HEALTHY")  # HEALTHY, DEGRADED, FAILED
    last_feed_update = Column(DateTime, default=utcnow_naive)
    reference_date = Column(Date, default=date(2026, 11, 27))
