# 1. Architecture

Capstan is a single-process vertical slice with four boundaries: a decision provider discovers a flow, a surface adapter observes and acts, a capability is the durable contract, and a replay engine executes that contract. The local target resembles a legacy back-office console: a frameset shell, table layout, no test IDs, and a blocking overnight-posting notice. Playwright supplies browser and accessibility primitives, but the recorded flow is not a Playwright script. This keeps decision-making out of production replay and keeps transport-specific details behind `WebSurface`.

The choice of one process is deliberate: session ownership and evidence are easy to reason about, while queues and distributed workers would add no value to the core demonstration. Provider, surface, policy, logging, and handoff seams can move behind services later without changing the artifact.

# 2. Artifact schema

The versioned JSON artifact is an invocable contract: identity, vendor/surface, typed inputs and outputs, approval state, ordered typed steps, ranked locators, risk per action, retry bounds, explicit business outcomes, a terminal checkpoint, and tenant overrides. Inputs are templates (`{{memberId}}`) rather than captured values. Outputs are named and typed. The model transcript is deliberately excluded; discovery decisions are evidence, not executable state.

Locators prefer user-facing semantics (role/name or label), then visible text, then scoped CSS. Recording the ordered fallback chain makes robustness reviewable. Tenant overrides are keyed by step ID so a vendor flow remains canonical while small branded/version differences stay narrow and auditable. Schema versioning enables migrations rather than silent reinterpretation.

# 3. Determinism & error handling

Replay validates the artifact and invocation, interpolates only declared inputs, applies policy before every action, executes fixed steps with bounded waits/retries, extracts declared outputs, and asserts the final checkpoint. It never invokes the decision provider. A given artifact, tenant profile, and input therefore chooses the same control path.

The result union separates `success`, `business_outcome`, `failure`, and `intervention_required`. “Member not found” is a normal domain result. Bounded retry handles transient slowness. Policy violations and invalid inputs stop immediately. An unexpected dialog that is not a declared business outcome pauses the run and requests intervention instead of blindly continuing. An exhausted locator/action captures a screenshot and requests intervention with the failing step and resumable session context. After a successful resume, replay retries that step on the same session, or continues if the operator cleared a blocking dialog. Production hardening would add named recovery branches for session expiry and permission pages; the result codes already reserve those distinctions.

# 4. Heterogeneity & multi-tenant

`WebSurface` is the seam for perception, targeting, action, and evidence. Locators already search every frame, which is the difference between this frameset console and a single-document page. A desktop adapter could implement the same operations using OS accessibility nodes and coordinate fallbacks; the artifact action vocabulary remains stable. Image anchors could become another locator kind without embedding pixels into every step.

Capabilities belong to a vendor/product/version family, not a tenant. Tenant profiles override entrypoints and individual locator chains. Replay telemetry should be aggregated by vendor version and tenant; sustained checkpoint or locator failures quarantine that profile instead of mutating the canonical artifact. A promotion pipeline would test an override across representative tenants before approval.

# 5. Escalation & handoff

Control ownership is explicit: `automation` or `operator`. On an unsafe or exhausted step, the controller pauses automation, retains the same browser context, emits an intervention request with goal/capability, step, reason, state and screenshot, and issues a one-use resume token. The operator acts in that live browser session — the headed window, not a new one — and supplies a note. Resume validates the token, logs the human action, returns ownership, and retries the failed step. The UI is intentionally a bare headed browser rather than a co-browsing console; the session and ownership mechanism are real.

# 6. Safety

Policy is enforced at execution time, not trusted from the artifact. It allowlists origins and action types and blocks irreversible actions unless explicitly enabled. The target’s “Close membership” control is in the UI so a discovered click would be stopped on replay. New recordings are drafts; only reviewed artifacts should run unattended. Parameter values marked sensitive never become artifact literals. Structured logging recursively redacts sensitive keys, member identifiers, and currency amounts, and screenshots are captured only on failure or handoff. In production, evidence storage needs encryption, tenant-scoped access, short retention, audit trails, and screenshot-region masking; local files are a demonstrator, not a compliant store.

# 7. Cuts

I kept the operator interface minimal, implemented one web surface, one vendor profile, and a small known-outcome set. I did not build orchestration infrastructure, visual grounding, artifact migrations, or encrypted evidence storage. Live discovery is implemented behind `HttpModelProvider`; when the model endpoint is unavailable the demo records the same observe-act loop with a local decision script. Next I would add resumable step checkpoints, explicit dialog/session-expiry recovery branches, desktop accessibility support, approval signatures, tenant canaries, and replay stability scoring. These deepen the load-bearing contracts without changing the architecture.
