# STOCKWISE AI — Smart Inventory Intelligence

> **Predict shortages. Protect deliveries. Make smarter decisions.**

StockWise AI is a full-stack industrial manufacturing inventory intelligence platform built with **React + TypeScript + Tailwind CSS + Recharts** on the frontend and **FastAPI + SQLAlchemy + SQLite + Pydantic** on the backend.

## Architecture & Key Engines

- **Net Availability & Time-Aware Inventory Engine**: Calculates `NET AVAILABILITY = ON-HAND + INCOMING - ALLOCATED` plus time-aware availability (counting incoming shipments only if `expected_date <= requirement_date`).
- **Deterministic BOM Allocation Engine**: Allocates stock across active orders sorted deterministically by:
  1. Earliest Customer Request Date (CRD)
  2. Highest Business Priority (`CRITICAL > HIGH > MEDIUM > LOW`)
  3. Earliest Order Creation Date
  4. Order ID ascending
  Supports partial allocations, multi-material BOMs, and zero double-allocation.
- **CRD Delivery Risk Engine**: Computes `PROJECTED SHIP DATE = MATERIAL AVAILABILITY DATE + PRODUCTION DURATION`, flags missing/uncertain timing explicitly instead of inventing dates, and classifies orders into `ON_TRACK`, `WATCH`, and `HIGH_RISK`.
- **AI Inventory Agent**: Connects to 12 live backend tool functions. Uses `OPENAI_API_KEY` or `GEMINI_API_KEY` if set in `backend/.env`, and automatically uses a full data-grounded deterministic engine when no external API key is present.
- **Human-in-the-Loop Purchase Order Workflow**: Recommends replenishment via `MAX(0, REQUIRED DEMAND + TARGET BUFFER - USABLE AVAILABLE SUPPLY)` and enforces explicit human confirmation before approval. Never sends external supplier emails autonomously.
- **Idempotent Event Processing & Feed Health Monitor**: Validates incoming JSON events, blocks duplicate `event_id`s, quarantines malformed payloads, and supports feed failure/recovery simulation.
- **What-If Simulator**: Non-destructive before/after impact simulation for Supplier Delay, Demand Spike, Stock Reduction, Supplier Failure, and Alternative Supplier routing.
- **Multi-Warehouse Transfers & Audit Trail**: Detects excess stock at secondary warehouses (`WH-NORTH`, `WH-WEST`) to resolve `WH-MAIN` shortages faster, and logs every system/human action.

## Running Locally

### 1. Start the Backend (FastAPI on port 8000)
```powershell
cd backend
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

### 2. Start the Frontend (Vite on port 5173)
```powershell
cd frontend
npm.cmd run dev
```

Open **http://localhost:5173** in your browser.

### 3. Run Backend Tests
```powershell
cd backend
.\.venv\Scripts\python.exe -m pytest -v
```
