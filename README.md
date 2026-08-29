# Capstan

Capstan turns one model-guided browser run into a typed capability that can be reviewed and replayed without a model. The included Coastal target is an intentionally hostile member-service console: an iframe, nested tables, obfuscated classes, no test IDs, a dismissible maintenance banner, a blocking overnight notice, a business "member not found" result, and an application fault. Harbor Federal is a second tenant variant of the same flow.

## Setup

Requirements: Node.js 20+. Replay, tests, and the local target need no external service. Live discovery needs `MODEL_API_KEY` for a chat-completions endpoint.

```bash
npm install
npx playwright install chromium
cp .env.example .env
```

Secrets are read from the environment and never written to artifacts or logs.

The discover/replay CLI runs on your machine. Vercel and Render host only the member-service console.

## Demo path

Terminal 1:

```bash
npm run target
```

Terminal 2, live goal-driven discovery:

```bash
MODEL_API_KEY=... npm start -- discover \
  --goal "Look up member 10001 and return the current savings balance" \
  --out artifacts/runtime/discovered.json \
  --log evidence/runtime/discovery.jsonl
```

Deterministic replay (no model call on this path):

```bash
npm start -- replay --artifact artifacts/member-balance.json \
  --inputs '{"memberId":"10001"}' --log evidence/runtime/replay-success.jsonl
```

Expected business outcome, recoverable interstitial, and hard failure:

```bash
npm start -- replay --artifact artifacts/member-balance.json \
  --inputs '{"memberId":"99999"}' --log evidence/runtime/replay-not-found.jsonl

npm start -- replay --artifact artifacts/member-balance.json \
  --inputs '{"memberId":"00000"}' --log evidence/runtime/replay-hard-failure.jsonl
```

Harbor tenant (same artifact, locator and checkpoint overrides):

```bash
npm start -- replay --artifact artifacts/member-balance.json \
  --inputs '{"memberId":"10001"}' --tenant harbor --log evidence/runtime/replay-harbor.jsonl
```

Same-session operator handoff, headed:

```bash
npm start -- replay --artifact artifacts/member-balance.json \
  --inputs '{"memberId":"10001"}' --headed --handoff
```

The one-command path (`npm run demo`) starts the target, replays success / not-found / recovered / hard-failure / Harbor, exercises operator resume on the overnight notice, and records a discovery run into `evidence/`.

Checked-in evidence:

- `evidence/discovery.jsonl` — observe/decide/act loop against the live target
- `evidence/replay-success.jsonl` — deterministic replay; `locator.resolved` records the tier that hit
- `evidence/replay-not-found.jsonl` — `ExpectedOutcome` (`MEMBER_NOT_FOUND`)
- `evidence/replay-recovered.jsonl` — `RecoverableCondition` (dismiss maintenance banner)
- `evidence/replay-hard-failure.jsonl` — `HardFailure` (`CORE_UNAVAILABLE`) with screenshot
- `evidence/replay-harbor.jsonl` — same artifact against the Harbor tenant
- `evidence/replay-handoff.jsonl` — same-session operator resume with structured operator actions
- `evidence/handoff.png` — screenshot captured when automation paused

Run verification with `npm test` and `npm run build`.

## Repository map

- `src/discovery.ts`: observe-decide-act loop and provider boundary.
- `src/schema.ts`: capability and result contracts, including ranked locators and the result union.
- `src/replay.ts`: deterministic executor, recovery, faults, and outcome classification.
- `src/surface.ts`: browser surface, frames, ranked locator chain, and operator action capture.
- `src/policy.ts`: origin/action/risk policy and log redaction.
- `src/handoff.ts`: explicit same-session control ownership and one-use resume token.
- `src/target/server.ts`: Coastal iframe console plus Harbor tenant variant.
- `artifacts/`: reviewable saved capabilities.
- `evidence/`: discovery and replay evidence.

The checked-in artifact is approved for replay; newly discovered artifacts are always `draft`. Review and promotion are intentionally explicit.
