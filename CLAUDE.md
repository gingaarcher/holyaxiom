# HolyAxiom / ProofLens — Claude Code Project Context

## What this project is

HolyAxiom is the world's first system for **cryptographic proof of physical reality**.
A *Moment* = sensor snapshot (GPS + camera + IMU + audio + entropy) sealed with ECDSA and anchored on Base blockchain.

ProofLens is the recording app. Stele is the formal language for expressing physical claims.

## Project layout

```
ProofLens/
├── holyaxiom-core/       ← Core library: Moment, MomentChain, Session, Verifier, hardware.js
├── holyaxiom-app/        ← Browser PWA: index.html, landing.html, language.html, hardware.html, docs.html
├── ha-chip/              ← Trust boundary: EntropyPool, SensorBus, AIAttestor, ProofSealer, chip.js
├── stele/                ← Stele DSL: lexer → parser → typechecker → interpreter → compiler
│   ├── src/
│   │   ├── lexer.js
│   │   ├── parser.js
│   │   ├── typechecker.js
│   │   ├── interpreter.js
│   │   ├── compiler.js          ← Stele AST → Solidity require()
│   │   └── proof-to-stele.js   ← ProofPackage → Stele → Solidity
│   └── index.js                 ← Public API: stele.run(), stele.compile(), proofToSolidity()
├── contracts/            ← Solidity: ProofRegistry.sol (Base L2)
├── agent-network/        ← AI research + build agents (overnight-runner.js)
└── .claude/
    └── commands/         ← Claude Code slash commands (see below)
```

## Hardware trust levels (critical concept)

| Level | Name | Hardware | Time tolerance | Location tolerance |
|-------|------|----------|---------------|-------------------|
| L0 | Software | Browser only | ±1s | ±100m |
| L1 | Chip attested | ATECC608B | ±200ms | ±20m |
| L2 | Atomic clock | CSAC + OPTIGA TPM | ±10ms | ±5cm RTK |
| L3 | Sovereign PCB | All sensors on-chip | sub-ms | cm |

## Stele language quick reference

```stele
proof Session("session-id") {
  requires L1                              // minimum hardware level
  at Time(unix_ms ± toleranceMs) from Clock("source")
  at Place(lat°N, lon°W ± toleranceM) from GPS("source")
  captures Video(hash: "64-hex-chars") signed Device("ha-chip-id")
  attested Score(n) by Chip("chip-id") level L1
}
```

Pipeline: `source → lex() → parse() → typecheck() → interpret(pkg) → compile() → Solidity`

## Key files to know

- `stele/index.js` — `stele.run(source, pkg)`, `stele.compile()`, `proofToSolidity(pkg)`
- `holyaxiom-core/src/session.js` — `HolyAxiomSession.start()` / `.stop()` → ProofPackage
- `holyaxiom-core/src/hardware.js` — `getHardware()` returns L0 SoftwareProvider or L1 ChipProvider
- `ha-chip/chip.js` — `HolyAxiomChip.captureBundle(mediaHash)` — seals a proof bundle
- `ha-chip/ai-attestor.js` — 7 anomaly detectors (SPOOFED_GPS, REPLAY_ATTACK, etc.)

## Slash commands available

| Command | What it does |
|---------|-------------|
| `/build-stele` | Extend the Stele language (new features, fix bugs) |
| `/build-website` | Build or improve website pages |
| `/build-chip` | Integrate ha-chip with the rest of the stack |
| `/build-contracts` | Write/improve Solidity contracts |
| `/run-agents` | Run all overnight build agents now |
| `/agent-status` | Show agent run history and vault outputs |
| `/stele-test` | Run Stele pipeline smoke test |
| `/proof-demo` | Generate a demo ProofPackage and run it through Stele |

## npm scripts

```bash
npm run ha            # serve holyaxiom-app on port 4000
npm run agents:full   # run all agents + design agent
npm run agents:design # just run the Obsidian design formatter
```

## Current status

- ✅ L0 software stack complete (ha-chip, holyaxiom-core, Stele DSL, website)
- ✅ Stele: lex → parse → typecheck → interpret → compile → Solidity (all verified)
- ✅ Website: landing.html, language.html, hardware.html, docs.html
- ✅ Overnight agent network (4-hour cron cycle, writes Obsidian notes)
- 🔧 L1 hardware: waiting for ATECC608B + Pi 5 purchase (~$135)
- 🔧 Base Sepolia deploy: needs PRIVATE_KEY in .env
- 🔧 Stele playground: language.html wired, needs testing in browser

## The ha-chip anomaly detectors

Raw sensor data never reaches app CPU. Inside the chip:
1. **REPLAY_ATTACK** — cosine similarity across sessions (-80 penalty)
2. **CLOCK_JUMP** — timestamp delta > 5 minutes (-50)
3. **SPOOFED_GPS** — haversine speed > 400 m/s (-40)
4. **LOW_ENTROPY** — pool quality < 30 (-30)
5. **SCREEN_CAPTURE** — optical PRNU variance too low (-35)
6. **FROZEN_SENSOR** — all values identical across readings (-20)
7. **SYNTHETIC_AUDIO** — audio ADC variance too uniform (-25)

Chip refuses to seal if score < 20 (`ChipRefusalError`).

## ProofPackage structure

```js
{
  sessionId: string,
  momentCount: number,
  recordingHash: string,    // SHA-256 hex of video
  deviceKey: string,        // public key hex
  chain: {
    moments: [{
      id, timestamp, timeSource, trustScore,
      location: { lat, lon, accuracy_m, source },
      signature: { keyId, publicKeyHex, ... }
    }]
  },
  summary: { chainRoot, segments }
}
```
