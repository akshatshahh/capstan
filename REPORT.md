# 1. Architecture

Capstan is a single-process vertical slice with four boundaries: a decision provider discovers a flow, a surface adapter observes and acts, a capability is the durable contract, and a replay engine executes that contract without calling a model. The included target is hostile on purpose. The Coastal console is an iframe wrapping nested tables, obfuscated class names, and controls with no test IDs and no associated labels. Playwright supplies browser and accessibility primitives, but the recorded flow is not a Playwright script. This keeps decision-making out of production replay and keeps transport-specific details behind `WebSurface`.

The choice of one process is deliberate: session ownership and evidence are easy to reason about, while queues and distributed workers would add no value to the core demonstration. Provider, surface, policy, logging, and handoff seams can move behind services later without changing the artifact.

# 2. Artifact schema

Schema 1.1 is an invocable contract: identity, vendor/surface, typed inputs and outputs, approval state, ordered typed steps, ranked locators, an explicit `risk` on every step, retry bounds, declared business outcomes, declared recoveries, declared faults, a terminal checkpoint, canonical `routeTemplates`, and per-tenant overrides. Inputs are templates (`{{memberId}}`) rather than captured values. Concrete routes are parameterized (`/member?id=:memberId`) rather than baked to a single record. The model transcript is excluded; discovery decisions are evidence, not executable state.

Every locator now carries a **primary** strategy plus at least one **fallback**, each with a `kind`, `value`, and `confidence`. Preference order is stored on the chain (`primary` = 1, then fallbacks in array order). Role/name or label is first; semantic CSS or XPath next; a bounding-box `box` strategy is last-resort only. Replay logs `locator.resolved` with the tier that actually hit (`primary` | `fallback` | `last_resort`), so robustness is visible in evidence rather than implied.

`risk` is `safe` | `reversible` | `irreversible` on the step itself. The replay engine consults that field through policy before acting; irreversible work is not a special case hardcoded to a button name.

**Migration from 1.0.** A 1.0 artifact used a flattened locator (`label` / `role` / `text` plus optional `fallbacks`) and a `read` risk value, and it had no `recoveries`, `faults`, or `routeTemplates`. Bumping to 1.2 would be reserved for changing locator kinds, adding a new result `kind`, or splitting tenant overrides into a separate document. A bump would require a mechanical rewrite of checked-in artifacts and a reject-on-mismatch in `CapabilitySchema`, the same way 1.0 is now rejected.

# 3. Determinism & error handling

Replay validates the artifact and invocation, interpolates only declared inputs, binds `:memberId` in route templates, applies policy (including `step.risk`) before every action, executes fixed steps with bounded waits/retries, extracts declared outputs, and asserts the final checkpoint. It never invokes the decision provider. A given artifact, tenant profile, and input therefore chooses the same control path.

Results are a typed union, not comments:

- `ExpectedOutcome` (`kind: "expected_outcome"`) is a legitimate business result. Evidence: `evidence/replay-not-found.jsonl` (`MEMBER_NOT_FOUND` for member 99999).
- `RecoverableCondition` (`kind: "recoverable"`) is a declared interstitial or transient the artifact already knows how to clear. Evidence: `evidence/replay-recovered.jsonl` (dismiss the scheduled-maintenance banner, then finish the lookup).
- `HardFailure` (`kind: "hard_failure"`) stops the run and records step index, expected state, observed state, and a screenshot. Evidence: `evidence/replay-hard-failure.jsonl` (`CORE_UNAVAILABLE` for member 00000).

An unexpected `role=alert` that is not a declared outcome or fault — the overnight-posting notice — is not guessed through. It pauses the same live session and requests intervention. Invalid input and policy violations fail immediately. Bounded retry still covers transient load; it is logged as `retry_load` and is not conflated with a business outcome.

# 4. Heterogeneity & multi-tenant

`WebSurface` is the seam for perception, targeting, action, and evidence. Locators search the page and every child frame, which is required because the Coastal entrypoint is an iframe. A desktop adapter could implement the same operations using OS accessibility nodes and coordinate fallbacks; the artifact action vocabulary stays stable.

The canonical artifact belongs to the vendor flow, not a tenant. Concrete values are parameterized (`{{entrypoint}}`, `{{memberId}}`, `/member?id=:memberId`). Harbor Federal is a second, slightly different console: different chrome, labels (`Member ID`, `Lookup`, `Available balance`), input name (`acct`), CSS, checkpoint copy, and balance. Replay of the same artifact against Harbor uses `tenantOverrides.harbor` for entrypoint, per-step locator chains, and checkpoint. Evidence: `evidence/replay-harbor.jsonl`. Sustained checkpoint or locator failures should quarantine that profile rather than mutate the canonical artifact.

The Coastal surface is intentionally not a clean demo: nested tables, iframe, obfuscated classes (`x7k2`, `q-bal`), no test IDs, and labels that are not associated with inputs. Primary accessibility strategies fail there; fallback CSS/XPath/text succeed, and that hit is in the structured log.

# 5. Escalation & handoff

Control ownership is explicit: `automation` or `operator`. The overnight-posting notice is not a declared recovery. When it appears, the controller cedes the **same** browser context, captures a screenshot, and issues a one-use resume token. The headed window (or the demo's operator callback) is the control surface — not a new session. While the operator is in control, page clicks are recorded as structured `OperatorAction` events. Resume validates the token, logs those actions with `sameBrowserContext: true`, returns ownership, and continues on the live page.

The CLI `--handoff --headed` path pauses with a prompt on stdin, waits for the human to finish in the open window, then resumes. The demo path clicks `Continue` through the same `operatorClick` API and writes the action into `evidence/replay-handoff.jsonl`. A co-browsing console was deliberately not built; the session, ownership bit, captured operator event, and resume token are the load-bearing pieces.

# 6. Safety

Policy is enforced at execution time, not trusted from the artifact. It allowlists origins and action types and blocks `risk: "irreversible"` unless explicitly enabled. The target's "Close membership" control is in the UI so a discovered click would be stopped on replay. New recordings are drafts; only reviewed artifacts should run unattended. Parameter values marked sensitive never become artifact literals. Structured logging recursively redacts sensitive keys, member identifiers, and currency amounts, and screenshots are captured only on failure or handoff. In production, evidence storage needs encryption, tenant-scoped access, short retention, audit trails, and screenshot-region masking; local files are a demonstrator, not a compliant store.

# 7. Cuts

I implemented one stretch goal in full: canonicalization and cross-tenant reuse (route templates plus Harbor overrides). I did not add a second stretch goal.

I kept the operator interface to a headed window plus a CLI prompt, implemented one web surface, and a small known-outcome set. I did not build orchestration infrastructure, visual grounding beyond a last-resort box strategy, an automated 1.0→1.1 migrator, or encrypted evidence storage. Live discovery is implemented behind `HttpModelProvider`; when the model endpoint is unavailable the demo records the same observe-act loop with a local decision script. Next I would add resumable step checkpoints, a `refresh_session` recovery that actually re-authenticates, desktop accessibility support, approval signatures, tenant canaries, and replay stability scoring. These deepen the load-bearing contracts without changing the architecture.
