---
name: run-prooflens
description: Run, test, build, screenshot, start, or launch the ProofLens / HolyAxiom project. Covers the web app (holyaxiom-app), the Stele DSL library (stele/), and the ha-chip trust boundary. Use this skill to start the dev server, smoke-test pages with curl, or directly invoke the Stele pipeline.
---

ProofLens is a multi-part project. Most PRs touch one of three layers:

- **Stele DSL** (`stele/`) — the language library. Direct Node.js import is the right driver.
- **Web app** (`holyaxiom-app/`) — six HTML pages served by `npx serve`. Driven with `curl` for headers/status, or `chromium-cli` for interactive UI.
- **ha-chip** (`ha-chip/`) — trust boundary module. Has its own Jest test suite.

All paths below are relative to the project root `/Users/jc/Documents/ProofLens/`.

---

## Prerequisites

```bash
# Node.js 20+ (project uses ES modules, node:test)
node --version   # must be ≥18

# Install serve if not present (already in devDependencies)
npm install
```

---

## Stele DSL — direct invocation (primary driver for code PRs)

Most PRs touch `stele/src/`. Use the test suite as the driver:

```bash
npm run test:stele
# Expected: ℹ pass 120  ℹ fail 0
```

To call the library directly from a one-off script:

```bash
node --input-type=module <<'EOF'
import stele from './stele/index.js';

const src = `proof Session("smoke") {
  at Time(1716422400000 ± 5000ms) from Clock("system-clock")
  attested Score(60) by Chip("ha-chip-v1")
}`;
const pkg = {
  sessionId: 'smoke', momentCount: 1,
  recordingHash: 'a'.repeat(64), deviceKey: 'ha-chip-test-001',
  chain: { moments: [{ id: 'm1', timestamp: 1716422400000,
    timeSource: 'system-clock', trustScore: 85,
    location: { lat: 37.7749, lon: -122.4194, accuracy_m: 10, source: 'gps-api' },
    signature: { keyId: 'ha-chip-test-001', publicKeyHex: 'ha-chip-test-001' } }] },
  summary: { chainRoot: 'a'.repeat(64), segments: [] },
};

const r = stele.run(src, pkg);
console.log('valid:', r.valid, '| score:', r.score, '| level:', r.inferredLevel);
EOF
# Expected: valid: true | score: 100 | level: L0
```

---

## Web app — start server

```bash
npx serve holyaxiom-app -p 4000 --cors
# Server listens on http://localhost:4000
# Note: if port 4000 is in use, serve picks a different port (printed to stdout)
```

The `npm run ha` alias does the same thing.

## Web app — curl smoke test (verified working)

```bash
# Check all pages return 200
for page in "" landing.html language.html hardware.html docs.html verify.html; do
  code=$(curl -sL -o /dev/null -w "%{http_code}" http://localhost:4000/$page)
  echo "$code  $page"
done
# Expected: 200 for each
```

Page titles confirmed:
- `landing.html` → `HolyAxiom — Cryptographic Proof of Physical Reality`
- `language.html` → `Stele Language — HolyAxiom`
- `hardware.html` → `Hardware — HolyAxiom`
- `index.html`   → `HolyAxiom`

## Web app — chromium-cli (for UI interaction)

```bash
# Requires chromium-cli installed in PATH
chromium-cli navigate http://localhost:4000/landing.html
chromium-cli screenshot /tmp/landing.png
chromium-cli navigate http://localhost:4000/language.html
chromium-cli screenshot /tmp/language.png
```

---

## ha-chip tests

```bash
cd ha-chip && node --test tests/chip-sim.test.js
# 13 tests, all pass (software simulation — no hardware required)
```

---

## Gotchas

**Background build agents overwrite source files.** The project runs overnight Claude Code agents (Cycle E: stele-builder, chip-integrator, website-builder). These agents regenerate `stele/src/lexer.js`, `stele/src/parser.js`, `stele/src/typechecker.js`, `stele/src/proof-to-stele.js`, and `holyaxiom-core/src/chip-session.js` from scratch using training data, producing broken CommonJS stubs. The agents may be running as background processes (`ps aux | grep claude`).

After any agent run or unexpected test failure, run:
```bash
npm run test:stele
```
If it fails, the stele source files need restoration. The correct implementations must match the 120-test suite in `stele/tests/stele.test.js`. Key invariants:
- `lexer.js` exports `lex`, `TT`, `Token`, `LexError` (ES module, no class-based Lexer)
- `parser.js` exports `parse`, `ParseError`, `ProofDecl`, `TimeClaim`, `PlaceClaim`, `VideoClaim`, `AudioClaim`
- `typechecker.js` exports `typecheck`, `TypeChecker`, `TypeResult`, `TypeError`
- `proof-to-stele.js` exports `proofToStele`, `proofToSolidity` (ES module, not CommonJS)
- `chip-session.js` exports `ChipSession`, `ChipMoment` (ES module, not CommonJS)

**`npx serve` may pick a different port** if 4000 is occupied. The actual URL is printed to stdout. Follow redirects with `curl -sL`.

**`serve` returns 301** for paths without trailing slashes. Use `curl -sL` (follow redirects) or append the full filename.

**`index.js` (ProofLens recording app)** uses `navigator.mediaDevices` and camera APIs — these only work in a real browser with HTTPS or localhost. The page loads fine but recording requires a browser.

**No build step required.** Everything is vanilla ES modules. `node --input-type=module` works for any file in `stele/` without compilation.

---

## Troubleshooting

**`SyntaxError: does not provide an export named 'lex'`** — `stele/src/lexer.js` was overwritten by a build agent. Restore it.

**`SyntaxError: Unexpected end of input`** — `stele/src/typechecker.js` was truncated by a build agent. Restore it.

**`require is not defined in ES module scope`** — one of the stele files was replaced with a CommonJS stub. Check `proof-to-stele.js` and `chip-session.js`.

**`serve` not found** — run `npm install` first. Or `npx serve` works without global install.
