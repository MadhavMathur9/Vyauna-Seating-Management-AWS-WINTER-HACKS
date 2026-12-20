# Vyauna Seating Management

**3D Spatial Venue Digital Twin & Minimal-Churn Serverless Seating Optimizer**

- **Live Web App (AWS Amplify Hosting):** https://vyauna-seating.amplify.app/
- **Live Serverless API (AWS API Gateway · `ap-south-1`):** `https://ov19ph70c2.execute-api.ap-south-1.amazonaws.com/prod`
- **Source Repository:** https://github.com/MadhavMathur9/Vyauna-Seating-Management-AWS-WINTER-HACKS

Vyauna turns static event floor plans into a **live thermal, acoustic, and constraint-aware digital twin**. Built for **AWS Winter Hacks 2026**, it optimizes 400+ guest seating across 44 round banquet tables, 6 patio heaters, a South Entrance cold wind draught, a high-noise DJ booth, wheelchair space buffers, elder/infant thermal thresholds, family cohesion blocks, and keep-apart rivalry constraints — while repairing mid-event disruptions without scrambling already-seated tables.

---

## Why Static Seating Charts Fail (and What Vyauna Solves)

In real outdoor winter events, plans break on the ground after table cards are already printed:
- **12 late RSVPs arrive at the gate** → naïve re-solves reshuffle hundreds of guests, causing check-in chaos.
- **Patio heaters run out of fuel** → elders and infants quietly drop below safe warmth thresholds (`warmZoneThreshold`).
- **Accessibility & per-table seating shrinks** → adding a wheelchair reduces usable table capacity (`wheelchairSpaceBuffer`), or total RSVPs exceed venue seat count.
- **Conflicting family rules & homonyms** → *"Keep Sharma Uncle away from Verma Uncle"* cannot be guessed blindly when multiple guests share a surname or honorific.

Vyauna combines **real-time WebGL environmental simulation**, **deterministic minimal-churn optimization**, **Union-Find conflict validation**, and **disambiguation-safe natural-language rule parsing** in a unified studio and mobile Gate Usher workflow. While demonstrated on a winter outdoor Indian wedding lawn, `@shaadi/core-solver` models a general **multi-objective capacitated spatial assignment problem** adaptable to galas, conferences, classrooms, and accessible hospitality venues.

---

## Verified Engineering & Benchmark Metrics

All runtime numbers below are enforced directly by the workspace automated test suite (`pnpm test`):

| Benchmark / Capability | Verified Result | Source |
| :--- | :--- | :--- |
| **400-Guest Cold Multi-Start Solve (4 Workers)** | **< 1,800 ms** · **0 hard violations** · **100%** wheelchair & keep-apart compliance | [solver.benchmark.test.ts](packages/core-solver/tests/solver.benchmark.test.ts) |
| **Single-Worker Simulated Annealing Throughput** | **≥ 25,000 iterations/sec** · **Bit-identical** across 5 runs (`Mulberry32` PRNG) | [solver.benchmark.test.ts](packages/core-solver/tests/solver.benchmark.test.ts) |
| **+12 Late RSVP Minimal-Churn Repair (412 Guests)** | **< 1,200 ms** · **412/412 seated** · **≥ 96% stability** (≤ 16 existing guests moved) | [solver.benchmark.test.ts](packages/core-solver/tests/solver.benchmark.test.ts) |
| **Heater Outage Emergency Rescue** | Turning off 2 heaters immediately recomputes thermals; emergency repair restores **≥ 90% warm-zone elder coverage** with **0 hard violations** | [solver.benchmark.test.ts](packages/core-solver/tests/solver.benchmark.test.ts) |
| **Step Functions Payload Efficiency** | `< 35 KB` per parallel worker output (strictly under AWS Step Functions' `256 KB` limit) | [workflow.integration.test.ts](backend/tests/workflow.integration.test.ts) |
| **DynamoDB Concurrency & Size Safety** | Versioned optimistic locking (`409` on stale `activeVersion`) + `< 400 KB` item validation | [dynamo.ts](backend/src/lib/dynamo.ts) |
| **Automated Test Coverage** | **9 test files · 84/84 tests passing** (`core-solver`: 55, `backend`: 14, `frontend`: 15) · **0 TypeScript errors** | `pnpm typecheck && pnpm test` |

---

## Core Architecture

```mermaid
flowchart LR
  User["Planner & Gate Usher (React 19 + Three.js + Tailwind v4)"] --> Amplify["AWS Amplify Hosting (ap-south-1)"]
  User -->|"REST JSON (when VITE_API_URL configured)"| APIGW["Amazon API Gateway (/prod)"]
  User -.->|"Zero-Latency Fallback (Offline / Unwired)"| Worker["Browser Web Worker + Deterministic NL Parser"]

  APIGW --> EventsFn["Lambda: EventsFunction (Node.js 22)"]
  APIGW --> NlFn["Lambda: NlRulesFunction (@strands-agents/sdk)"]

  EventsFn <--> DDBEvents[("DynamoDB: shaadi-events (Optimistic Lock)")]
  EventsFn -->|"StartExecution"| SFN["AWS Step Functions: SolveStateMachine"]
  NlFn -->|"Read-Only Tools + Disambiguation"| Bedrock["Amazon Bedrock (Claude 3.5 Sonnet)"]
  NlFn -.-> DDBEvents

  subgraph SFNFlow["SolveStateMachine (Standard Workflow)"]
    Validate["1. ValidatePlanFunction"] --> Choice{"Has Fatal Error?"}
    Choice -->|Yes| Fail["FailValidation (HTTP 422)"]
    Choice -->|No| Map["2. Map: Parallel SolverWorkerFunction (Up to 6 Seeds)"]
    Map --> Select["3. SelectBestFunction + Compute SolveDiff"]
  end

  Validate -.-> DDBEvents
  Map -.-> DDBEvents
  Select -->|"Atomic TransactWriteItems"| DDBEvents
  Select -->|"Immutable Snapshot"| DDBPlans[("DynamoDB: shaadi-plans")]
```

---

## Deep Dive: How Each Layer Works

### 1. Spatial Physics & Multi-Objective Solver (`packages/core-solver`)
- **Thermal & Acoustic Environment (`thermal.ts`):**
  - Heater heat contribution uses inverse-square distance falloff from each active heater: `power / (1 + dist² × 0.18)`.
  - Cold wind zones subtract linear radius attenuation: `intensity × (1 - dist / radius)` for `dist < radius`.
  - Per-table `warmthScore` is clamped to `[0, 100]` around a `35°F` winter ambient baseline; `noiseScore` models linear acoustic falloff from the DJ booth radius.
- **Hard Feasibility & Graph Validator (`validator.ts`):**
  - **Dynamic Effective Capacity (`getEffectiveCapacity`):** Deducts space when `wheelchairSpaceBuffer` is active on tables seating wheelchair users, catching both per-table `CAPACITY_EXCEEDED` and venue-wide `Global seat deficit` (`unseatedGuestIds`).
  - **Union-Find Cycle Detection:** Detects `TRANSITIVE_CYCLE` contradictions when `keep_apart` collides with `must_sit_together` or `caregiver_pair` chains.
  - **Freeze & Lock Integrity:** Enforces `LOCK_VIOLATED` and frozen table bounds (`respectLocks`).
- **Two-Phase Deterministic Solver (`solver.ts`):**
  - Uses `Mulberry32` deterministic PRNG across parallel seeded starts (`101, 202, 303, 404, ...`) so identical inputs always yield bit-identical plans.
  - **Constructive + Simulated Annealing Repair:** Supports both `fresh_global` optimization and `incremental_repair` (penalizing churn against `churnResistance`, rescuing chilled elders, preserving family blocks without orphans).
  - **Explainable Plan Diff (`scoring.ts`):** Computes exact `MoveRecord[]`, affected tables, score delta, and guest-level stability percentage.

### 2. 3D WebGL Digital Twin & Custom GLSL Shaders (`frontend/src/canvas`)
- **Instanced PBR Winter Lawn (`dioramaScene.ts`):** Renders 44 semantic banquet tables (`Marigold · Sunburst` for Elder/VIP, `Teal · Diamond` for Accessible, `Fuchsia · Lotus` for Bride Side, `Cream · Stripe` for Groom/Mutual, `Ice · Snowflake` for Frozen, `Slate · Hatch` for Disabled), Chiavari chairs, dinnerware, guest silhouettes, Mandap stage, buffet stalls, DJ booth, and South Gate using GPU `InstancedMesh` batches, `RoomEnvironment` PMREM lighting, and soft `PCFShadowMap` shadows.
- **4 Custom GLSL Shaders (`dioramaShaders.ts`):**
  - `HeatDomeFx`: Additive translucent volumetric thermal domes and animated ground ripples around active heaters (instant extinguish + rising smoke burst on outage).
  - `WinterFogEmitterFx`: Up to 220 GPU-billboard mist particles drifting from the South Entrance draught zone.
  - `MoveArcsFx`: Parabolic animated trajectories connecting prior and repaired table assignments, color-coded by reason (`New RSVP`, `Thermal Rescue`, `Rebalance`).
  - `ConflictTethersFx`: Crimson dashed arcs with floating callout pills for keep-apart or capacity violations.
- **Floor Heatmaps & Accessibility:** Real-time `Off | Warmth | Draught | Noise` canvas overlays synced with slider updates (`Warm-Zone Cutoff`), WCAG AA frosted glassmorphism (`#0B1A33` text), keyboard navigation, and full `prefers-reduced-motion` support.

### 3. Serverless Workflow & Strands NL Agent (`backend`)
- **Step Functions Orchestration (`statemachine/solve-workflow.asl.json`):** `ValidatePlan` → `Choice` feasibility gate → parallel `Map` state across seeds (`MaxConcurrency: 6`) → `SelectBestAndDiff` → transactional DynamoDB commit.
- **Strands Agent NL Parser (`handlers/nlRules.ts`):** Uses `@strands-agents/sdk` with 3 strictly **read-only** Zod-validated tools (`searchGuestsByNameOrAlias`, `proposeConstraint`, `proposeTableLock`) under a 6-second timeout. If a name matches multiple guests (e.g., *Sharma Uncle*), it returns `disambiguation_needed` with candidate profiles rather than guessing, backed by a deterministic phonetic/alias parser fallback.
- **Self-Contained SAM Bundle (`scripts/bundle-sam.mjs`):** Bundles all 5 handlers with `esbuild` (`node22`, ESM) to eliminate monorepo symlink issues during `sam deploy`.

| API Endpoint | Lambda Handler | Responsibility |
| :--- | :--- | :--- |
| `GET /events/{eventId}` | `events.ts` | Fetch venue state (auto-seeds `winter-shaadi-2026` on first access) |
| `PUT /events/{eventId}` | `events.ts` | Persist edits (heaters, draughts, locks, weights) with `activeVersion` lock |
| `GET /events/{eventId}/plans` | `events.ts` | List immutable historical plan snapshots from `shaadi-plans` |
| `POST /events/{eventId}/solve` | `events.ts` | Trigger Step Functions parallel multi-start solve (returns `409` on lock conflict, `422` on infeasibility) |
| `POST /events/{eventId}/restore/{version}` | `events.ts` | Restore an earlier plan snapshot cleanly |
| `POST /events/{eventId}/nl-rules` | `nlRules.ts` | Parse natural-language seating constraints & table locks with homonym disambiguation |

---

## Live Feature Walkthrough

1. **Inspect & Heatmap Mode:** Open https://vyauna-seating.amplify.app/ and switch the top-right heatmap toggle across **Warmth**, **Draught**, and **Noise** (or zoom in `≥ 140%` for live table occupancy pills).
2. **Simulate Heater Outage:** Click **Heater Outage** (or click any patio heater directly in 3D). The active heater count drops immediately, heat domes extinguish, **Chilled Elders Alert** flags cold elder tables, and **Auto-Rescue Elders** / **Add 2 Heaters** restores thermal compliance.
3. **Minimal-Churn +12 Late RSVP:** Click **+12 Late RSVP** to seat 12 additional family members while preserving **≥ 96% stability**, then scrub **Before / After** parabolic move arcs in **Move Diff**.
4. **Strands Agent Rule Parsing:** Try `"Keep Sharma Uncle away from Verma Uncle"` → pick exact matches on the **Disambiguation Needed** card → inspect editable staged rule chips → **Confirm & Re-Solve**.
5. **Gate Usher Check-In (`/check-in`):** Search nicknames (`"Dadi"`, `"Kamla Nani"`) or phonetic surname spellings (`"Aggarwal"` / `"Agrawal"`, `"Choudhary"` / `"Chaudhary"`), inspect co-seated guests, and check guests in with cross-tab state sync.
6. **Caterer Exports:** Generate printable table tent cards + master chart (**Print Table Cards**) or download structured seating spreadsheets (**Export CSV**).

---

## Repository Structure

```text
vyauna-seating-management/
├── packages/
│   └── core-solver/              # Pure TypeScript solver, thermal/acoustic model, validator & CSV engine
│       ├── src/                  # types.ts, thermal.ts, validator.ts, scoring.ts, solver.ts, seed.ts, csv.ts
│       └── tests/                # 5 Vitest suites (55 tests) including benchmark & edge-case gauntlets
├── backend/
│   ├── src/handlers/             # events.ts, validatePlan.ts, solverWorker.ts, selectBest.ts, nlRules.ts
│   ├── src/lib/dynamo.ts         # DynamoDB repository with optimistic locking & 400 KB size guardrails
│   ├── statemachine/             # AWS Step Functions ASL definition (solve-workflow.asl.json)
│   ├── scripts/bundle-sam.mjs    # esbuild packager producing standalone Lambda deployment bundles
│   ├── tests/                    # 2 Vitest suites (14 integration & NL rule tests)
│   └── template.yaml             # AWS SAM template (API Gateway, Step Functions, 5 Lambdas, 2 DynamoDB tables)
├── frontend/
│   ├── src/canvas/               # Three.js PBR diorama, 4 GLSL shaders, textures, 2D/isometric projection math
│   ├── src/components/           # Frosted glass HUD, Solver Control, Conflicts/Diff/Guests/Print drawers
│   ├── src/pages/                # WorkspacePage + UsherCheckInPage (phonetic + alias check-in)
│   ├── src/state/                # Zustand reactive store + Web Worker solver bridge
│   └── tests/                    # 2 Vitest suites (15 store, reactivity & geometry tests)
├── .npmrc                        # Hoisted pnpm configuration for clean Linux CI builds
└── amplify.yml                   # AWS Amplify monorepo build specification
```

---

## Local Development & Verification

**Prerequisites:** Node.js 22+ and pnpm 9+

```powershell
pnpm install
pnpm dev          # Start frontend studio at http://localhost:5173
pnpm typecheck    # TypeScript check across all 3 packages
pnpm test         # Run full Vitest suite (9 files, 84 tests)
pnpm build        # Production build across core-solver, backend, and frontend
```

To point the frontend build to a deployed API Gateway backend instead of the browser Web Worker fallback:

```powershell
$env:VITE_API_URL="https://<your-api-id>.execute-api.ap-south-1.amazonaws.com/prod"
pnpm --filter @shaadi/frontend build
```

---

## AWS Deployment Guide

1. **Deploy Serverless Backend (AWS SAM · `ap-south-1`):**
   ```powershell
   pnpm --filter @shaadi/core-solver build
   pnpm --filter @shaadi/backend run bundle:sam
   cd backend/sam-package
   sam deploy --stack-name vyauna-seating-backend --region ap-south-1 --resolve-s3 --capabilities CAPABILITY_IAM CAPABILITY_AUTO_EXPAND
   ```
2. **Deploy Frontend (AWS Amplify Hosting):**
   - Connect the repository to **AWS Amplify** (uses [amplify.yml](amplify.yml) / build command `pnpm --filter @shaadi/core-solver build && pnpm --filter @shaadi/frontend build`, output `frontend/dist`).
   - Optionally set `VITE_API_URL` in **Amplify → Environment variables** to the CloudFormation `ApiUrl` output and trigger a deploy.
