# Capstan

Capstan turns one model-guided browser run into a typed capability that can be reviewed and replayed without a model. The included target is an intentionally old-fashioned member-service screen with table layouts, sparse semantics, business errors, and latency injection.

## Setup

Requirements: Node.js 20+ and an OpenAI API key for live discovery. Replay and tests require no external service or model.

```bash
npm install
npx playwright install chromium
cp .env.example .env
```

Export `OPENAI_API_KEY` in your shell before live discovery. Secrets are read from the environment, never written to artifacts or logs.

## Demo path

Terminal 1:

```bash
npm run target
```

Terminal 2, live goal-driven discovery:

```bash
OPENAI_API_KEY=... npm start -- discover \
  --goal "Look up member 10001 and return the current savings balance" \
  --out artifacts/runtime/discovered.json \
  --log evidence/runtime/discovery.jsonl
```

Deterministic replay (there is no model call on this path):

```bash
npm start -- replay --artifact artifacts/member-balance.json \
  --inputs '{"memberId":"10001"}' --log evidence/runtime/replay-success.jsonl
```

Expected business outcome:

```bash
npm start -- replay --artifact artifacts/member-balance.json \
  --inputs '{"memberId":"99999"}' --log evidence/runtime/replay-not-found.jsonl
```

Run verification with `npm test` and `npm run build`.

## Repository map

- `src/discovery.ts`: observe-decide-act loop and provider boundary.
- `src/schema.ts`: capability and result contracts.
- `src/replay.ts`: deterministic executor, retry and outcome classification.
- `src/surface.ts`: browser surface boundary and ranked locator chain.
- `src/policy.ts`: origin/action/risk policy and log redaction.
- `src/handoff.ts`: explicit same-session control ownership and resume token.
- `src/target/server.ts`: local legacy-style target.
- `artifacts/`: reviewable saved capabilities.
- `evidence/`: discovery and replay evidence.

The checked-in artifact is approved for replay; newly discovered artifacts are always `draft`. Review and promotion are intentionally explicit.
