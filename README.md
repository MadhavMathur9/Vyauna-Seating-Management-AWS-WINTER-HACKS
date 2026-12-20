# Vyauna Seating Management

**Interactive 3D Winter Wedding Seating Studio & Minimal-Churn Solver** — built for **AWS Winter Hacks 2026**.

- **Live App (AWS Amplify):** https://vyauna-seating.amplify.app/

Vyauna optimizes seating for a 400+ guest winter outdoor Indian wedding lawn across 44 banquet tables, 6 patio heaters, a South Gate cold draught zone, a high-noise DJ booth buffer, wheelchair-accessible clearance rules, elder/infant thermal cutoffs, family cohesion, and rival keep-apart constraints — while preserving table stability whenever late RSVPs arrive or heaters fail.

---

## Key Capabilities

- **3D PBR Winter Garden Diorama (Three.js + Custom GLSL):**
  - Volumetric additive **Heat Dome** shaders per patio heater (`HeatDomeFx`), **South Gate Cold Draught Fog** GPU particle emitter (`WinterFogEmitterFx`), **Golden Parabolic Move Arcs** (`MoveArcsFx`), and pulsing **Keep-Apart Conflict Tethers** (`ConflictTethersFx`).
  - Interactive floor **Heatmaps** (`Off`, `Warmth`, `Draught`, `Noise`) using the solver's exact inverse-square thermal and acoustic formulas.
  - Direct 3D canvas interactions: click any heater to toggle outages on the fly, click any table to inspect guest/thermal diagnostics & freeze status, or zoom in (`>= 140%`) for table occupancy badges.
- **Minimal-Churn Incremental Repair Solver (`@shaadi/core-solver`):**
  - Deterministic, seed-reproducible simulated annealing / local repair optimizer solving 400+ guests in sub-second time — running either across **AWS Step Functions + Parallel Lambda Workers** or locally in a **Web Worker**.
- **Strands Agent Natural-Language Rule Bar:**
  - Parses rules like `"Keep Sharma Uncle away from Verma Uncle"`, `"Seat Dadi with Aarav"`, or `"Freeze Table T-01"` using Amazon Bedrock (`@strands-agents/sdk`) with safe **homonym disambiguation** (never silently guessing between duplicate names) and editable staged rule preview chips.
- **Gate Usher Mobile Check-In (`/check-in`):**
  - Fuzzy + phonetic Indian surname/alias search (`Dadi`, `Kamla Nani`, `Agrawal`/`Aggarwal`, `Choudhary`/`Chaudhary`), cross-tab state sync, and tablemate guidance.
- **Export & Print:** One-click caterer CSV export and printable table tent cards + master guest directory.

---

## AWS Serverless Architecture

```mermaid
flowchart LR
  User["Planner & Gate Usher (React 19 + Three.js)"] --> Amplify["AWS Amplify Hosting (ap-south-1)"]
  User -->|"REST JSON (when VITE_API_URL set)"| APIGW["Amazon API Gateway (/prod)"]
  User -.->|"Offline / No-API Fallback"| Worker["Local Solver Web Worker + Local NL Parser"]

  APIGW --> EventsFn["Lambda: EventsFunction (Node.js 22)"]
  APIGW --> NlFn["Lambda: NlRulesFunction (@strands-agents/sdk)"]

  EventsFn <--> DDBEvents[("DynamoDB: shaadi-events (Optimistic Lock)")]
  EventsFn -->|"StartExecution"| SFN["AWS Step Functions: SolveStateMachine"]
  NlFn -->|"Tool Calls + Disambiguation"| Bedrock["Amazon Bedrock (Claude 3.5 Sonnet)"]
  NlFn -.-> DDBEvents

  subgraph SFNFlow["SolveStateMachine (Standard Workflow)"]
    Validate["1. ValidatePlanFunction"] --> Choice{"Has Fatal Error?"}
    Choice -->|Yes| Fail["FailValidation (HTTP 422)"]
    Choice -->|No| Map["2. Map: Parallel SolverWorkerFunction (Up to 6 Seeds)"]
    Map --> Select["3. SelectBestFunction + SolveDiff"]
  end

  Validate -.-> DDBEvents
  Map -.-> DDBEvents
  Select -->|"Atomic TransactWriteItems"| DDBEvents
  Select -->|"Immutable Snapshot"| DDBPlans[("DynamoDB: shaadi-plans")]
```

---

## 60-Second Demo Walkthrough

1. **Inspect Baseline & Thermals:** Open https://vyauna-seating.amplify.app/, toggle **`Warmth`**, **`Draught`**, and **`Noise`** floor heatmaps, or expand **Legend** to view semantic table categories (`Marigold`, `Teal`, `Fuchsia`, `Cream`, `Ice`, `Slate`).
2. **Simulate Heater Outage & Rescue:** Click **`Heater Outage`** (or click any patio heater directly on the 3D lawn). Notice the **Chilled Elders Alert**, **Conflicts** counter, and instant 3D/HUD count update (`4/6 Heaters`). Click **`Auto-Rescue Elders`** or **`Add 2 Heaters`**, then inspect **`Move Diff`** with **Before / After** parabolic arcs.
3. **Simulate +12 Late RSVPs:** Click **`+12 Late RSVP`** to watch minimal-churn incremental repair seat 12 new family members while keeping ~98%+ of guests at their existing tables.
4. **Natural-Language Rules:** Enter `"Keep Sharma Uncle away from Verma Uncle"` in **Strands Agent** → **Parse** → pick exact guests in the homonym disambiguation card → **Confirm & Re-Solve**.
5. **Gate Usher View:** Click **`Gate Usher`**, search `"Dadi"` or `"Aggarwal"`, and mark guests checked in.

---

## Monorepo Structure

```text
aws-winter-hackathon/
├── packages/
│   └── core-solver/          # Pure TypeScript thermal, acoustic, validator, diff & multi-start solver
├── backend/
│   ├── src/handlers/         # 5 AWS Lambda handlers (events, validatePlan, solverWorker, selectBest, nlRules)
│   ├── src/lib/dynamo.ts     # DynamoDB repository with optimistic locking & 400 KB guardrails
│   ├── statemachine/         # AWS Step Functions ASL definition (solve-workflow.asl.json)
│   ├── scripts/bundle-sam.mjs# Self-contained esbuild bundler for SAM deployment
│   └── template.yaml         # AWS SAM template (API Gateway, Step Functions, Lambdas, DynamoDB)
├── frontend/
│   ├── src/canvas/           # Three.js PBR garden diorama, custom GLSL shaders & heatmap math
│   ├── src/components/       # Frosted glassmorphism HUD, Solver Control, Drawers, Snowfall overlay
│   ├── src/pages/            # Workspace studio + Gate Usher phonetic check-in view
│   └── src/state/            # Zustand reactive store + Web Worker solver bridge
└── amplify.yml               # AWS Amplify monorepo build spec
```

---

## Local Development & Tests

**Prerequisites:** Node.js 22+ and pnpm 9+

```powershell
pnpm install
pnpm dev          # Start frontend studio at http://localhost:5173
pnpm typecheck    # TypeScript check across all 3 packages
pnpm test         # Run full Vitest suite (9 files, 84 tests)
pnpm build        # Production build across core-solver, backend, and frontend
```

To point the frontend at a deployed API Gateway backend instead of the local Web Worker:

```powershell
$env:VITE_API_URL="https://<your-api-id>.execute-api.ap-south-1.amazonaws.com/prod"
pnpm --filter @shaadi/frontend build
```

---

## Deploying to AWS (SAM + Amplify)

1. **Bundle and deploy the serverless backend (`ap-south-1`):**
   ```powershell
   pnpm --filter @shaadi/core-solver build
   pnpm --filter @shaadi/backend run bundle:sam
   cd backend/sam-package
   sam deploy --stack-name vyauna-seating-backend --region ap-south-1 --resolve-s3 --capabilities CAPABILITY_IAM CAPABILITY_AUTO_EXPAND
   ```
2. **Deploy the frontend:** Connect this repository in **AWS Amplify** (uses [amplify.yml](amplify.yml)), optionally set `VITE_API_URL` from the `ApiUrl` CloudFormation output, and deploy.
