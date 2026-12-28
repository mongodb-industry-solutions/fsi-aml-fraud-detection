# ThreatSight 360 (Fraud + AML) - Test Definitions

## Info
| Field | Value |
|-------|-------|
| **App** | `threat-sight` |
| **Industry** | fsi |
| **Source repo** | `threat360/fsi-aml-fraud-detection` (ThreatSight 360) |
| **Local URL** | http://localhost:8080 (makefile `FRONTEND_PORT ?= 8080`; `npm run dev` defaults to 3000 — confirm which you run) |
| **Staging Frontend** | `fsi-fraud-detection-web-app` (from Drone release `fsi-fraud-detection` — verify) |
| **TC ID prefix** | `FS-TS` |

## Stack Notes

Next.js 16 / React 18 frontend (LeafyGreen) fronting two FastAPI backends: a
fraud backend on `:8000` (proxied at `/api/fraud/...`) and an AML backend
(proxied at `/api/aml/...`), over MongoDB Atlas with AWS Bedrock (Claude Haiku
4.5) for AI risk assessment, entity resolution, and the agentic SAR investigation
pipeline. The frontend never talks to MongoDB directly.

**Role gating:** `UserContext` defaults everyone to `risk_analyst` on first load
(no login modal). Routes are gated in `ClientLayout`:
`/investigations`, `/entities`, `/entity-resolution/*`, `/transaction-simulator`
require `risk_analyst`; `/risk-models` requires `risk_manager`. Switching roles
happens from the UserMenu dropdown (top-right "Switch user" IconButton → a
`menuitem`), which persists the role to `sessionStorage`.

Routes under test:
- `/` — landing (core capability cards)
- `/transaction-simulator` — the "wow": evaluate a transaction for fraud risk
- `/investigations` — agentic SAR investigation pipeline
- `/entity-resolution/enhanced` — entity resolution / KYC
- `/risk-models` — risk model management (Risk Manager only)

**Layout gotchas:**
- The header `<H1>ThreatSight360</H1>` (no space) and the homepage hero
  `<H1>ThreatSight 360</H1>` (with space) collide on `getByRole('heading', …)`
  substring matching — assert H2s / card H3s instead.
- Nav links and homepage capability cards share the same label text (e.g.
  "Transaction Simulator"); use `{ exact: true }` on nav links, or navigate by
  URL (preferred here).
- Capability cards are LeafyGreen `<Card as={Link}>` — an `<a>` with `role="link"`;
  their accessible name is the H3 title plus badge/description, so `exact: true`
  is needed to match a nav link of the same short label.
- The "Evaluate Transaction" button is `disabled` until a customer is
  auto-selected (which needs the fraud backend). On a live backend the first
  customer is auto-selected on mount, enabling Evaluate.

## Test Cases

### FS-TS-01: Landing Page Renders Core Capabilities

**Pre-conditions**: Navigate to `http://localhost:8080` (fresh load — defaults to Risk Analyst).

**Steps**:

1. Check the Core Capabilities section.
2. Confirm capability cards render.

**Expected Results**:

1. The "Core Capabilities" heading (H2) is visible.
2. The "Transaction Simulator", "Agentic Investigation", and "Risk Models" capability cards (H3) are visible.

**Status**: Pending - Awaiting implementation

---

### FS-TS-02: Transaction Simulator Page Renders the Assessment Form

**Pre-conditions**: Navigate to `http://localhost:8080/transaction-simulator`.

**Steps**:

1. Open the Transaction Simulator page.
2. Confirm the page heading and scenario selector.
3. Confirm the Evaluate control is present.

**Expected Results**:

1. The "Transaction Simulator" heading (H2) is visible.
2. The "Scenario Selection" heading (H3) is visible.
3. The "Evaluate Transaction" button is visible (disabled until a customer is selected — visibility only is asserted).

**Status**: Pending - Awaiting implementation

---

### FS-TS-03: Agentic Investigations Page Renders

**Pre-conditions**: Navigate to `http://localhost:8080/investigations` (Risk Analyst).

**Steps**:

1. Open the Agentic Investigations page.

**Expected Results**:

1. The "Agentic Investigations" heading (H2) is visible.

**Status**: Pending - Awaiting implementation

---

### FS-TS-04: Entity Resolution Page Renders

**Pre-conditions**: Navigate to `http://localhost:8080/entity-resolution/enhanced` (Risk Analyst).

**Steps**:

1. Open the Entity Resolution / KYC page.

**Expected Results**:

1. The "Entity Resolution/KYC" heading (H1) is visible.

**Status**: Pending - Awaiting implementation

---

### FS-TS-05: Switching to Risk Manager Unlocks the Risk Models Page

**Pre-conditions**: On the landing page as Risk Analyst.

**Steps**:

1. Open the UserMenu (the "Switch user" button).
2. Choose "Risk Manager".
3. Click the now-unlocked "Risk Models" nav link (client-side — a full reload would race the role restore and bounce to '/').

**Expected Results**:

1. The role switches to Risk Manager and the "Risk Models" nav link appears.
2. The browser navigates to `/risk-models` and the "Risk Model Management" heading (H2) is visible.

**Status**: Pending - Awaiting implementation

---

### FS-TS-06: Evaluating a Transaction Starts the AI Assessment

**Pre-conditions**: Fraud backend reachable (`/api/fraud/customers/` OK — i.e. the :8000 fraud service + Atlas + Bedrock are live). Skipped otherwise.

**Steps**:

1. Open the Transaction Simulator page.
2. Wait for Evaluate to be enabled (a customer is auto-selected on a live backend).
3. Click "Evaluate Transaction".

**Expected Results**:

1. Evaluate is enabled.
2. The button flips to "Evaluating…" within ~20s (the AI risk assessment started).

**Status**: Pending - Awaiting implementation

> AI output is non-deterministic — assert only that the assessment started (the
> "Evaluating…" signal), never the risk score or verdict text (QA rule 4).
> Skipped when the fraud backend is down, so a frontend-only local run stays green.
