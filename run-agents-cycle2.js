/**
 * ProofLens / HolyAxiom — Agent Research Cycle 2
 *
 * Runs high-priority agents in parallel:
 *   1. Hardware Security — Tier 3 BOM with real part numbers
 *   2. Language Theory  — Stele Idris 2 prototype design
 *   3. Engineering      — Square 0.002 multi-sensor fusion spec
 *   4. Code Builder     — Rust Moment struct implementation
 *   5. Pattern Synthesis — cross-domain correlation
 *
 * Run: node run-agents-cycle2.js
 * Requires: ANTHROPIC_API_KEY env var
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

const VAULT = '/Users/jc/Documents/ObsidianBrain/05-Memory/agent-outputs';
const DATE  = new Date().toISOString().slice(0, 10);

const API_KEY = process.env.ANTHROPIC_API_KEY;
if (!API_KEY) { console.error('Set ANTHROPIC_API_KEY'); process.exit(1); }

// ─── Anthropic API call ───────────────────────────────────────────────────────

function callClaude(system, userMsg, model = 'claude-opus-4-5') {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      model,
      max_tokens: 4096,
      system,
      messages: [{ role: 'user', content: userMsg }],
    });

    const req = https.request({
      hostname: 'api.anthropic.com',
      path:     '/v1/messages',
      method:   'POST',
      headers:  {
        'Content-Type':      'application/json',
        'x-api-key':         API_KEY,
        'anthropic-version': '2023-06-01',
        'Content-Length':    Buffer.byteLength(body),
      },
    }, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          if (json.error) return reject(new Error(json.error.message));
          resolve(json.content?.[0]?.text || '');
        } catch(e) { reject(e); }
      });
    });

    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function save(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
  console.log('  ✓ Saved:', filePath.replace('/Users/jc/Documents/ObsidianBrain/', ''));
}

// ─── Agent definitions ────────────────────────────────────────────────────────

const agents = [

  // ── 1. Hardware Security — Tier 3 BOM ───────────────────────────────────────
  {
    name: 'Hardware Security',
    model: 'claude-opus-4-5',
    out: `${VAULT}/research/hardware-security/${DATE}.md`,
    system: `You are the Hardware Security Research Agent for HolyAxiom / ProofLens.
You produce detailed hardware research for a Tier 3 "God Mode" evidence capture device.
DECISIONS MADE (do not re-debate):
- Tier 3 hardware ONLY: full CSAC, HSM, complete sensor array, no compromise
- Bell-Test Mesh: future enhancement (not in v1 BOM)
- Multi-vendor attestation required (no single vendor trust)
Output format: detailed markdown with specific part numbers, vendors, specs.`,
    user: `Today is ${DATE}. Cycle 2 research output.

PRIORITY: Produce a COMPLETE Tier 3 Bill of Materials with REAL part numbers.

## What we've built so far
- ProofLens MVP: proofRegistry.sol v2 on Base network, capture.js (hash chain), entropy.js (multi-source: motion/audio/camera/timing/CSPRNG), identity.js (ECDSA P-256 non-extractable), storage.js, blockchain.js, all 6 frontend pages + challenge.html, geo.js, watermark.js (DSSS ultrasonic 19.5kHz), api-server.js (REST verification)
- ProofNFT.sol: on-chain SVG metadata ERC-721
- roadmap-and-addons.md: 12 future modules planned

## Your Research Output This Cycle

For each Tier 3 hardware component, provide:
1. **Specific chip/module model number** and vendor
2. **Key specs** (timing accuracy, entropy rate, attack resistance)
3. **Price range** (prototype / production volume)
4. **Why this specific part** vs competitors
5. **Known vulnerabilities** and mitigations
6. **Integration notes** for the firmware team

### Required BOM Items:
- CSAC (Chip-Scale Atomic Clock) — timing source
- HSM/HSE (Hardware Security Module) — key storage + signing
- GNSS/GPS module — geo anchoring
- Spectral/BRDF sensor — material fingerprinting
- Polarimetric sensor — sky optical anchor
- IMU — inertial fingerprint
- RF isolation — preventing GPS spoofing
- Secure boot chain — from silicon to firmware
- Tamper detection — physical intrusion

Also: what does the complete v1 Tier 3 device cost to prototype? BOM total.
`,
  },

  // ── 2. Language Theory — Stele Idris 2 Design ──────────────────────────────
  {
    name: 'Language Theory',
    model: 'claude-opus-4-5',
    out: `${VAULT}/research/language-theory/${DATE}.md`,
    system: `You are the Programming Language Theory Research Agent for HolyAxiom.
Your focus: Stele — a language where physical laws are enforced at compile time.
DECIDED: Stele will be an Idris 2 DSL first, then migrate to standalone in 6-12 months.
Output format: detailed markdown with actual Idris 2 code where applicable.`,
    user: `Today is ${DATE}. Cycle 2 research output.

PRIORITY: Design the Stele DSL prototype in Idris 2. Show real code.

## Stele Core Concepts (from Patent I)
- Spacetime as first-class type: Moment<τ,ρ> where τ=time, ρ=entropy
- Linear types: Moments cannot be copied or moved backward in time
- Light-cone enforcement: if event B is caused by A, B must be in A's future light cone
- Effects: Measure, Witness, Seal (each can only happen once per Moment)
- WASM compilation target

## Your Output This Cycle

1. **Idris 2 module structure** — what files the Stele DSL prototype consists of
2. **Core type definitions** — actual Idris 2 code for:
   - \`Moment : (tau : UnixNano) -> (rho : Entropy) -> Type\`
   - Linear types enforcement (Idris 2 has linear types since 0.6)
   - Light cone predicate type
3. **Effect system** — how Measure/Witness/Seal are typed in Idris 2
4. **Example Stele program** — what a "capture a moment" program looks like in the DSL
5. **Compilation pipeline** — Stele DSL → Idris 2 elaboration → Chez Scheme → WASM (or direct)
6. **What Idris 2 cannot do** — gaps that require a standalone language eventually

Include working Idris 2 code. Not pseudocode. Real syntax.
`,
  },

  // ── 3. Engineering — Square 0.002 Spec ──────────────────────────────────────
  {
    name: 'Engineering',
    model: 'claude-opus-4-5',
    out: `${VAULT}/engineering/${DATE}.md`,
    system: `You are the Engineering Agent for HolyAxiom. You produce concrete technical specifications.
DECISIONS MADE: Tier 3 hardware, multi-vendor trust, Bell-Test not in v1.
Output: detailed engineering specs ready to implement.`,
    user: `Today is ${DATE}. Cycle 2 engineering output.

PRIORITY: Spec the multi-sensor fusion architecture (Square 0.002).

## Current Build State
The ProofLens MVP has:
- \`entropy.js\`: collects from motion, audio, camera, timing, CSPRNG in parallel
- \`capture.js\`: SHA-256 hash chain at 1s chunks, chain dependency
- \`identity.js\`: ECDSA P-256 device key
- \`geo.js\`: GPS capture with accuracy grading A+ through D
- \`watermark.js\`: DSSS ultrasonic watermark at 19.5kHz

## What Needs to Be Specified This Cycle

### 1. Entropy Pool Architecture
How do we combine 5+ entropy sources into a single verified entropy pool?
- Timing and ordering of sample collection
- How to detect if one source is compromised/spoofed
- The mathematical combination function (XOR vs hash-combine vs HKDF)
- Minimum entropy thresholds per source
- Fallback behavior if a sensor fails

### 2. Binary Moment Format
Define the exact binary serialization of a Moment v1:
- Field layout (byte offsets, types, sizes)
- Header magic bytes and version
- Signature format and where it goes
- How geo anchor is embedded
- How chunk hashes are referenced
- Endianness, alignment requirements
- Max size constraints

### 3. Hardware Interface Layer
How does the software layer talk to hardware on Tier 3 device?
- Serial protocol to CSAC
- HSE command interface (for signing)
- Sensor data bus (MIPI CSI? SPI? I2C?)
- Interrupt model for real-time chunk capture

Produce specs detailed enough that a firmware developer can start implementing.
`,
  },

  // ── 4. Code Builder — Rust Moment Struct ────────────────────────────────────
  {
    name: 'Code Builder',
    model: 'claude-opus-4-5',
    out: `${VAULT}/code/${DATE}/moment-rust.md`,
    system: `You are the Code Builder Agent for HolyAxiom. You write real, working, production-quality code.
RULES: No PRNG in production paths. Every crypto from audited libraries. Mock entropy always labeled.
Tech stack: Rust for core, JavaScript for MVP product layer.`,
    user: `Today is ${DATE}. Cycle 2 code output.

PRIORITY: Implement the Moment data structure in Rust.

## Context
The ProofLens JavaScript MVP is built. Now we need the core HolyAxiom Rust library that:
1. Defines the canonical Moment type (matching the JS MVP data model)
2. Handles serialization/deserialization
3. Implements hash chain verification
4. Provides a mock entropy source for testing (clearly labeled as FAKE)
5. Exposes a WASM-compatible interface

## JavaScript MVP Data Model (what Rust must match)
\`\`\`js
// From capture.js
proof = {
  sessionId:    string,   // random hex
  deviceId:     string,   // 'PL-' + pubKeyHex.slice(0,32)
  captureStart: number,   // Unix ms
  captureEnd:   number,
  durationMs:   number,
  chunks: [{
    index:     number,
    timestamp: number,     // Unix ms
    hash:      string,     // 0x hex SHA-256 of chunk data
    prevHash:  string,     // hash of previous chunk (chain)
    size:      number,
  }],
  fullHash:    string,   // SHA-256 of all chunk hashes combined
  rootHash:    string,   // SHA-256(fullHash + entropy + timestamp)
  sizeBytes:   number,
  mimeType:    string,
  entropyScore: number,
  signature:   string,   // ECDSA P-256 hex
}
\`\`\`

## What to Implement
1. \`src/moment.rs\` — Moment struct with serde, full field set
2. \`src/chain.rs\`  — HashChain: verify that each chunk.prevHash == SHA256(prev_chunk_data)
3. \`src/entropy.rs\` — EntropyPool trait + MockEntropySource (clearly labeled MOCK)
4. \`src/verify.rs\`  — verify_moment(moment: &Moment) -> Result<VerificationResult, Error>
5. \`Cargo.toml\`     — dependencies (sha2, serde, serde_json, hex, p256, wasm-bindgen)
6. Test harness      — unit tests for round-trip serialization + chain verification

Write the actual Rust code. Not pseudocode. Real code that compiles.
`,
  },

  // ── 5. Pattern Synthesis ─────────────────────────────────────────────────────
  {
    name: 'Pattern Synthesis',
    model: 'claude-sonnet-4-5',
    out: `${VAULT}/patterns/${DATE}.md`,
    system: `You are the Pattern Synthesis Agent for HolyAxiom. You find cross-domain insights that individual research agents miss.
You synthesize across: quantum physics, cryptography, hardware security, language theory, optical sensing, distributed systems, patent/IP, market research.
Output: novel connections and strategic insights in markdown.`,
    user: `Today is ${DATE}. Cycle 2 pattern synthesis.

## What's Been Built (MVP Complete)
ProofLens MVP is now real code:
- proofRegistry.sol v2 with categories, challenges, reputation, geo, NFT hook
- ProofNFT.sol: on-chain SVG ERC-721 where token IS the proof
- backend: capture.js, entropy.js (5 sources), identity.js (ECDSA P-256), storage.js, blockchain.js, geo.js, watermark.js (DSSS 19.5kHz ultrasonic)
- frontend: 6 pages including challenge.html (Truth Mining Tribunal UI)
- api-server.js: REST verification API for courts/media
- hardhat + deploy script, compiling on Base network

## Active Research Fronts
- Tier 3 hardware BOM being assembled
- Stele DSL being designed in Idris 2
- Multi-sensor fusion architecture being spec'd
- Rust Moment library being built

## Your Synthesis Task

1. **Cross-domain emergent patterns** — what connections do you see between the hardware, cryptography, and language theory work that no single agent can see?

2. **Weakest link analysis** — across the entire HolyAxiom stack from hardware to smart contract, what is the single most vulnerable point? What breaks the whole system?

3. **Novel research directions** — what are 3 research directions that haven't been explored yet but would significantly strengthen HolyAxiom?

4. **Patent opportunity mapping** — beyond the 3 existing patents, what new patentable ideas emerge from the built MVP?

5. **The question nobody's asking** — what is the most important question about HolyAxiom that none of the research agents are currently investigating?

6. **Requests to other agents** — specific research questions each agent should prioritize next cycle.
`,
  },
];

// ─── Execute all agents in parallel ──────────────────────────────────────────

async function runAll() {
  console.log(`\n  HolyAxiom Agent Cycle 2 — ${DATE}`);
  console.log(`  ${'─'.repeat(50)}`);
  console.log(`  Running ${agents.length} agents in parallel...\n`);

  const start = Date.now();

  const results = await Promise.allSettled(
    agents.map(async agent => {
      console.log(`  → [${agent.name}] Starting...`);
      try {
        const output = await callClaude(agent.system, agent.user, agent.model);
        const header = `# ${agent.name} — Research Cycle 2\n**Date:** ${DATE}\n\n---\n\n`;
        save(agent.out, header + output);
        console.log(`  ✓ [${agent.name}] Done (${output.length} chars)`);
        return { agent: agent.name, status: 'ok', chars: output.length };
      } catch(e) {
        console.error(`  ✗ [${agent.name}] Failed:`, e.message);
        return { agent: agent.name, status: 'error', error: e.message };
      }
    })
  );

  const elapsed = ((Date.now() - start) / 1000).toFixed(1);

  console.log(`\n  ${'─'.repeat(50)}`);
  console.log(`  Cycle 2 complete in ${elapsed}s`);
  results.forEach(r => {
    const v = r.value;
    const icon = v.status === 'ok' ? '✓' : '✗';
    const note = v.status === 'ok' ? `${v.chars} chars` : v.error;
    console.log(`  ${icon} ${v.agent}: ${note}`);
  });
  console.log();
}

runAll().catch(e => { console.error('Fatal:', e); process.exit(1); });
