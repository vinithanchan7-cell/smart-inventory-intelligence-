from datetime import date, datetime
from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field


class MaterialCreate(BaseModel):
    id: Optional[str] = None
    name: str
    category: str
    unit: str = "pcs"
    on_hand: float = Field(ge=0)
    safety_stock: float = Field(ge=0, default=50.0)
    overstock_threshold: float = Field(gt=0, default=500.0)
    unit_cost: float = Field(gt=0)
    supplier_id: Optional[str] = None
    alternative_supplier_id: Optional[str] = None


class MaterialUpdate(BaseModel):
    name: Optional[str] = None
    category: Optional[str] = None
    unit: Optional[str] = None
    on_hand: Optional[float] = Field(default=None, ge=0)
    safety_stock: Optional[float] = Field(default=None, ge=0)
    overstock_threshold: Optional[float] = Field(default=None, gt=0)
    unit_cost: Optional[float] = Field(default=None, gt=0)
    supplier_id: Optional[str] = None
    alternative_supplier_id: Optional[str] = None
    system_recorded_on_hand: Optional[float] = None
    discrepancy_notes: Optional[str] = None


class MaterialAdjustRequest(BaseModel):
    delta: float
    warehouse_id: str = "WH-MAIN"
    reason: str = "Manual cycle count adjustment"
    actor_name: str = "Varun Raj"
    actor_role: str = "Production Planner"


class WarehouseTransferRequest(BaseModel):
    material_id: str
    from_warehouse: str
    to_warehouse: str = "WH-MAIN"
    quantity: float = Field(gt=0)
    actor_name: str = "Varun Raj"
    actor_role: str = "Production Planner"


class BOMItemInput(BaseModel):
    material_id: str
    quantity_per_unit: float = Field(gt=0)


class ProductCreate(BaseModel):
    id: Optional[str] = None
    name: str
    sku: str
    category: str
    production_duration_days: int = Field(ge=1, default=3)
    unit_price: float = Field(gt=0, default=250.0)
    description: str = ""
    bom_items: List[BOMItemInput] = []


class ProductUpdate(BaseModel):
    name: Optional[str] = None
    sku: Optional[str] = None
    category: Optional[str] = None
    production_duration_days: Optional[int] = Field(default=None, ge=1)
    unit_price: Optional[float] = Field(default=None, gt=0)
    description: Optional[str] = None
    bom_items: Optional[List[BOMItemInput]] = None


class OrderCreate(BaseModel):
    id: Optional[str] = None
    customer_name: str
    product_id: str
    quantity: int = Field(gt=0)
    order_date: Optional[date] = None
    crd: date
    priority_label: str = "MEDIUM"  # CRITICAL, HIGH, MEDIUM, LOW
    actor_name: str = "Varun Raj"
    actor_role: str = "Production Planner"


class OrderUpdate(BaseModel):
    customer_name: Optional[str] = None
    product_id: Optional[str] = None
    quantity: Optional[int] = Field(default=None, gt=0)
    crd: Optional[date] = None
    priority_label: Optional[str] = None
    status: Optional[str] = None
    actor_name: str = "Varun Raj"
    actor_role: str = "Production Planner"


class POCreateRequest(BaseModel):
    material_id: str
    supplier_id: str
    ordered_qty: float = Field(gt=0)
    expected_arrival: Optional[date] = None
    status: str = "DRAFT"
    affected_orders: List[str] = []
    explanation: str = ""
    actor_name: str = "Marcus Chen"
    actor_role: str = "Procurement Manager"


class POUpdateRequest(BaseModel):
    ordered_qty: Optional[float] = Field(default=None, gt=0)
    supplier_id: Optional[str] = None
    expected_arrival: Optional[date] = None
    status: Optional[str] = None
    actor_name: str = "Marcus Chen"
    actor_role: str = "Procurement Manager"


class POApprovalRequest(BaseModel):
    actor_name: str = "Marcus Chen"
    actor_role: str = "Procurement Manager"
    confirmed: bool = True
    reason: Optional[str] = None


class EventIngestRequest(BaseModel):
    event_id: Optional[str] = None
    event_type: Optional[str] = None
    material_id: Optional[str] = None
    order_id: Optional[str] = None
    supplier_id: Optional[str] = None
    quantity: Optional[float] = None
    delay_days: Optional[int] = None
    timestamp: Optional[str] = None
    payload: Optional[Dict[str, Any]] = None


class AlertActionRequest(BaseModel):
    actor_name: str = "Varun Raj"
    actor_role: str = "Production Planner"


class SimulationRequest(BaseModel):
    scenario_type: str  # SUPPLIER_DELAY, DEMAND_SPIKE, STOCK_REDUCTION, SUPPLIER_FAILURE, ALTERNATIVE_SUPPLIER
    supplier_id: Optional[str] = None
    shipment_id: Optional[str] = None
    delay_days: int = 0
    product_id: Optional[str] = None
    order_id: Optional[str] = None
    extra_quantity: int = 0
    hypothetical_crd: Optional[date] = None
    material_id: Optional[str] = None
    reduction_qty: float = 0.0
    alternative_supplier_id: Optional[str] = None
    apply_changes: bool = False
    actor_name: str = "Varun Raj"
    actor_role: str = "Production Planner"


class CoplanPreviewRequest(BaseModel):
    order_id: str
    material_id: str
    supplier_id: str
    quantity: float = Field(ge=0)
    record_simulation: bool = False
    actor_name: str = "Varun Raj"
    actor_role: str = "Production Planner"


class CoplanDecisionRequest(BaseModel):
    order_id: str
    decision: Literal["MODIFIED", "REJECTED"]
    details: str = ""
    actor_name: str = "Varun Raj"
    actor_role: str = "Production Planner"


class AgentChatRequest(BaseModel):
    message: str
    role: str = "Production Planner"
    history: List[Dict[str, str]] = []
    interaction_mode: Literal["GUIDED", "ANSWER", "PLAN"] = "GUIDED"


class AgentFeedbackRequest(BaseModel):
    interaction_id: str
    helpful: bool
    task_success: bool
    trust_rating: int = Field(ge=1, le=5)
    control_rating: int = Field(ge=1, le=5)
    effort_rating: int = Field(ge=1, le=5)
    actor_name: str = "Human Operator"
    actor_role: str = "Production Planner"


class ConfigUpdateRequest(BaseModel):
    watch_buffer_days: Optional[int] = Field(default=None, ge=0, le=30)
    feed_stale_minutes: Optional[int] = Field(default=None, ge=1, le=1440)
    target_buffer_multiplier: Optional[float] = Field(default=None, ge=0.5, le=3.0)
    actor_name: str = "Sarah Jenkins"
    actor_role: str = "Factory Manager"
