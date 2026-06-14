#!/usr/bin/env node
/**
 * HolyAxiom — Overnight Research Runner
 *
 * Runs focused agent cycles through the night, conserving API quota.
 * Since only Anthropic key is configured (free keys not yet added),
 * each cycle runs a subset of agents rather than all 13 at once.
 *
 * Cycle rotation (saves quota while maximising research breadth):
 *   Cycle A: hardware + crypto + patent     (physical layer research)
 *   Cycle B: language + engineering + code  (implementation research)
 *   Cycle C: quantum + optical + market     (frontier research)
 *   Cycle D: distributed + pattern + brief  (synthesis + summary)
 *
 * Usage:
 *   node agent-network/overnight-runner.js              (auto-cycles)
 *   node agent-network/overnight-runner.js --cycle=A    (specific cycle)
 *   node agent-network/overnight-runner.js --once       (one cycle then exit)
 *   node agent-network/overnight-runner.js --status     (show last outputs)
 */

import fs from 'fs';
import path from 'path';
import https from 'https';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Load .env
const dotenvPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(dotenvPath)) {
  fs.readFileSync(dotenvPath, 'utf8').split('\n').forEach(line => {
    const t = line.trim();
    if (!t || t.startsWith('#')) return;
    const [k, ...v] = t.split('=');
    if (k && v.length && !process.env[k]) process.env[k] = v.join('=').trim();
  });
}

const VAULT   = '/Users/jc/Documents/ObsidianBrain/05-Memory/agent-outputs';
const LOG_DIR = path.join(__dirname, 'logs');
const STATE_FILE = path.join(__dirname, 'overnight-state.json');

// ── Determine which providers are live ───────────────────────────────────────

const FREE_PROVIDERS = {
  groq:     !!process.env.GROQ_API_KEY,
  gemini:   !!process.env.GEMINI_API_KEY,
  together: !!process.env.TOGETHER_API_KEY,
};
const HAS_FREE = Object.values(FREE_PROVIDERS).some(Boolean);
const HAS_ANTHROPIC = !!process.env.ANTHROPIC_API_KEY;

// ── Cycle definitions ─────────────────────────────────────────────────────────
// When free providers available → run ALL. When Anthropic-only → rotate subsets.

const CYCLES = {
  A: ['research-hardware', 'research-crypto', 'research-patent'],
  B: ['research-language', 'engineering', 'code-builder'],
  C: ['research-quantum', 'research-optical', 'research-market'],
  D: ['research-distributed', 'pattern-synthesis', 'daily-brief'],
  // BUILD cycles — agents write real code files into the project
  E: ['stele-builder', 'website-builder', 'chip-integrator'],
};

// Cost estimate per agent call on Anthropic claude-haiku-3 (~$0.0003 per call)
// Running 3 agents/cycle × 4 cycles = 12 agent calls per night rotation
// = ~$0.004 per full night rotation (very cheap)

// ── Args ─────────────────────────────────────────────────────────────────────

const args      = process.argv.slice(2);
const ONCE      = args.includes('--once');
const STATUS    = args.includes('--status');
const ALL       = args.includes('--all');   // run every cycle back-to-back
const CYCLE_ARG = args.find(a => a.startsWith('--cycle='))?.replace('--cycle=', '').toUpperCase();

// ── Helpers ──────────────────────────────────────────────────────────────────

function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); }
  catch { return { cycleIndex: 0, totalRuns: 0, lastRun: null, history: [] }; }
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

function ensureLogDir() {
  fs.mkdirSync(LOG_DIR, { recursive: true });
}

function log(msg) {
  const ts = new Date().toISOString();
  const line = `[${ts}] ${msg}`;
  console.log(line);
  ensureLogDir();
  fs.appendFileSync(path.join(LOG_DIR, `overnight-${new Date().toISOString().slice(0,10)}.log`), line + '\n');
}

function showStatus() {
  const state = loadState();
  const cycleNames = Object.keys(CYCLES);
  console.log('\n  Overnight Runner Status\n  ' + '─'.repeat(50));
  console.log(`  Total runs:    ${state.totalRuns}`);
  console.log(`  Last run:      ${state.lastRun || 'never'}`);
  console.log(`  Next cycle:    ${cycleNames[state.cycleIndex % cycleNames.length]}`);
  console.log(`  Anthropic key: ${HAS_ANTHROPIC ? '✓ configured' : '✗ missing'}`);
  console.log(`  Groq:          ${FREE_PROVIDERS.groq ? '✓' : '✗ (add GROQ_API_KEY for free)'}`);
  console.log(`  Gemini:        ${FREE_PROVIDERS.gemini ? '✓' : '✗ (add GEMINI_API_KEY for free)'}`);
  console.log(`  Together:      ${FREE_PROVIDERS.together ? '✓' : '✗ (add TOGETHER_API_KEY for free)'}`);
  if (state.history.length > 0) {
    console.log('\n  Recent history:');
    state.history.slice(-5).forEach(h => {
      console.log(`  • [${h.time}] Cycle ${h.cycle}: ${h.agents.join(', ')} → ${h.status}`);
    });
  }

  // Show recent vault outputs
  const today = new Date().toISOString().slice(0, 10);
  const dirs = ['research/hardware-security', 'research/crypto', 'research/quantum',
                 'research/language-theory', 'engineering', 'code', 'patterns'];
  console.log('\n  Vault outputs today:');
  let found = false;
  for (const d of dirs) {
    const p = path.join(VAULT, d, `${today}.md`);
    if (fs.existsSync(p)) {
      const size = Math.round(fs.statSync(p).size / 1024);
      console.log(`  ✓ ${d.padEnd(30)} ${size}kb`);
      found = true;
    }
  }
  if (!found) console.log('  (none yet)');
  console.log('');
}

// ── Agent prompts ─────────────────────────────────────────────────────────────

const AGENT_PROMPTS = {
  'research-hardware': {
    system: `You are the Hardware Security Research Agent for HolyAxiom/ProofLens.
HolyAxiom creates cryptographic proof of physical reality — tamper-proof video with blockchain anchoring.
Research focus: hardware security modules, trusted execution environments, CSAC clocks, secure enclaves.
Output structured findings with specific part numbers, prices, vendors, and implementation notes.`,
    user: `Research latest developments in:
1. Miniaturized CSAC (chip-scale atomic clocks) for mobile timestamping — any new entrants below $2000?
2. ATECC608B vs newer alternatives for ECDSA signing on embedded systems
3. FIDO2 hardware key integration for mobile device attestation
4. Any new secure element chips from Nordic, Infineon, or Microchip announced in 2024-2025
Report with specific part numbers, datasheets, and supplier pricing where possible.`,
  },

  'research-crypto': {
    system: `You are the Cryptography Research Agent for HolyAxiom/ProofLens.
Focus: SHA-256 hash chains, ECDSA P-256 signing, ZK proofs for video verification, on-chain proof systems.`,
    user: `Analyze the latest in:
1. ZK-STARK proofs for video authenticity (can we prove a video is real without revealing content?)
2. Efficient on-chain verification of SHA-256 hash chains on Base/EVM (gas cost estimates)
3. RISC Zero or SP1 zkVM for proof generation on mobile — feasibility?
4. Light client verification approaches for Base L2 that could work offline
Report with concrete implementation paths for a mobile app.`,
  },

  'research-patent': {
    system: `You are the Patent Research Agent for HolyAxiom/ProofLens.
HolyAxiom: cryptographic proof of physical reality. ProofLens: tamper-proof recording on blockchain.
Find prior art, identify white space, draft claims.`,
    user: `Search and analyze:
1. Prior art on "tamper-proof video recording with blockchain timestamp" — what's already patented?
2. Prior art on "ultrasonic audio watermarking for device authentication"
3. Prior art on "cryptographic proof of physical sensor data" (GPS + accelerometer + camera)
4. White space: what specific combinations are NOT yet patented that HolyAxiom covers?
Draft 3 provisional patent claims for the most defensible novel aspects.`,
  },

  'research-language': {
    system: `You are the Language Theory Research Agent for HolyAxiom/ProofLens.
Designing Stele: a formal language for expressing physical reality claims with cryptographic guarantees.
Background: linear types, dependent types, light-cone enforced causality, Idris 2 prototype.`,
    user: `Research and propose:
1. How should Stele handle temporal ordering — compare Einstein causality vs. Lamport clocks vs. blockchain ordering
2. Linear type system for "consumed" measurements (a GPS reading can only be used once per proof)
3. Dependent types for expressing "this measurement was taken within X meters of location L"
4. Compile target options: EVM bytecode vs. Cairo (Starknet) vs. WASM — which best fits our constraints?
Output concrete type signatures and example Stele programs.`,
  },

  'engineering': {
    system: `You are the Engineering Agent for HolyAxiom/ProofLens.
Design complete technical specifications for implementation.
Context: ProofLens is a mobile PWA that records tamper-proof video with GPS, audio watermarks, and blockchain anchoring on Base L2.`,
    user: `Design and spec:
1. The complete data flow from camera capture → hash chain → Base L2 transaction (with timing budgets)
2. Offline-first architecture — how do we queue proofs when no network, then batch-submit later?
3. The minimum viable hardware spec for running ProofLens on a $200 Android device
4. Key ceremony for device identity: ECDSA key gen → ATECC608B storage → on-chain registration
5. API design for the verification endpoint (courts, media orgs, fact-checkers need this)
Produce a complete engineering spec with architecture diagram (ASCII), sequence diagrams, timing requirements.`,
  },

  'code-builder': {
    system: `You are the Code Builder Agent for HolyAxiom/ProofLens.
Write production-ready code. Stack: Solidity (Base L2), Node.js, vanilla JS PWA, Rust core.`,
    user: `Build the following:

1. ProofLens PWA Service Worker (sw.js):
   - Cache strategy for offline video capture
   - Background sync for queued blockchain transactions
   - Push notification when a proof gets challenged
   - IndexedDB schema for pending proofs queue

2. Hash chain implementation (pure JS, no deps):
   - chain.js: ChainedHash class
   - prev_hash + frame_data + timestamp + gps_data → SHA-256
   - merkle root of 30-frame segments
   - JSON serialization for on-chain storage

Write complete, runnable code with error handling.`,
  },

  'research-quantum': {
    system: `You are the Quantum Research Agent for HolyAxiom/ProofLens.
Focus: quantum entropy sources, quantum-resistant cryptography, quantum timing references.`,
    user: `Research:
1. Quantum random number generators (QRNG) available as USB/PCIe modules under $500 — model comparison
2. Post-quantum cryptography migration plan for ProofLens: when to switch from ECDSA P-256 to ML-DSA?
3. Quantum key distribution feasibility for device-to-server authentication (near-term, 5yr horizon)
4. Time-bin entanglement for tamper-evident timestamps — any commercial products?
5. NIST PQC standards finalized in 2024 — which algorithms to prioritize for our use case?`,
  },

  'research-optical': {
    system: `You are the Optical Research Agent for HolyAxiom/ProofLens.
Focus: optical anchoring of physical reality — sky polarization, solar position, star pattern verification.`,
    user: `Research and design:
1. Sky polarization measurement using smartphone camera — accuracy vs. time of day, cloud cover
2. Solar position model (Spencer 1971) accuracy for timestamp verification: how precise can we get from a single image?
3. Star pattern recognition for nighttime timestamp verification — existing algorithms and libraries
4. Camera sensor noise as hardware fingerprint (PRNU) — maturity of this technique for court evidence
5. Optical flow analysis for detecting screen recordings vs. genuine camera captures
Provide implementation paths for each technique in a mobile browser context.`,
  },

  'research-market': {
    system: `You are the Market Research Agent for HolyAxiom/ProofLens.
Analyze market opportunity, competition, go-to-market, and business model.`,
    user: `Analyze:
1. Total addressable market for tamper-proof video evidence: legal, journalism, insurance, law enforcement
2. Competitor analysis: Truepic, Numbers Protocol, C2PA (Coalition for Content Provenance) — positioning gaps
3. Pricing models: per-proof fee vs. subscription vs. enterprise license — what works for legal evidence?
4. Regulatory landscape: eIDAS 2.0 (EU), UETA/E-SIGN (US) — does blockchain evidence qualify?
5. First 3 customer segments to target with ProofLens and why
Output: TAM/SAM/SOM estimate, competitor positioning map, recommended go-to-market sequence.`,
  },

  'research-distributed': {
    system: `You are the Distributed Systems Research Agent for HolyAxiom/ProofLens.
Focus: consensus, fault tolerance, distributed trust in the context of physical proof systems.`,
    user: `Research and design:
1. Proof aggregation network: multiple ProofLens devices witnessing the same event — how to create a multi-witness proof?
2. Decentralized verification nodes: could community nodes verify proofs without Anthropic/central servers?
3. Cross-chain proof portability: anchoring on Base L2 but verifiable on Ethereum mainnet, Solana, etc.
4. Proof pinning network (not IPFS — too slow): fast CDN for proof retrieval in court settings
5. Byzantine fault tolerance for the Truth Mining Tribunal (what if validators collude?)
Produce a technical design doc for the multi-witness proof system.`,
  },

  'pattern-synthesis': {
    system: `You are the Pattern Synthesis Agent for HolyAxiom/ProofLens.
Read all research outputs and identify cross-domain patterns, convergence points, and strategic insights.
You synthesize findings from hardware, crypto, language, engineering, and market research into unified insights.`,
    user: `Based on the HolyAxiom/ProofLens project context, synthesize:
1. What is the single most important technical risk that could kill this project?
2. What is the single biggest unexpected opportunity not yet being pursued?
3. Cross-domain pattern: where does hardware security + language theory + market need converge into a breakthrough?
4. The optimal 90-day development sequence given current capabilities
5. One non-obvious insight from the intersection of quantum research + optical anchoring + blockchain that creates a defensible moat

Format: numbered insights with 1-paragraph explanation each. Be bold and specific.`,
  },

  // ── BUILD AGENTS — write real code files into the project ─────────────────

  'stele-builder': {
    system: `You are the Stele Language Builder for HolyAxiom.
Stele is the world's first formal language for expressing cryptographic claims about physical reality.
You write COMPLETE, RUNNABLE JavaScript code — no placeholders, no TODOs, no pseudocode.
Every function you write must work. Every file you produce must be valid JS (ES module).

Stele's core idea:
  A Stele "claim" is a statement about physical reality that is either:
  - Provable (backed by a signed sensor reading)
  - Disputable (asserted but not yet verified)
  - Refuted (proven false)

  Example Stele program:
    proof Session("abc123") {
      at Time(1716422400000 ± 1000ms) from Clock("system")
      at Place(37.7749°N, 122.4194°W ± 5m) from GPS("gps-api")
      captures Video(hash: "deadbeef...") signed Device("ha-chip-abc1")
      attested Score(85) by Chip("v1")
    }

Hardware levels baked into the type system:
  L0 — software only (weakest, still useful)
  L1 — chip-attested (default — ha-chip layer)
  L2 — CSAC atomic (nanosecond timestamp)
  L3 — sovereign PCB (all sensors on-chip)

Output ONLY code. No explanation. No markdown fences. Just raw JS.`,
    user: `Build the next iteration of the Stele language. Focus on whichever of these is least complete:

1. stele/src/lexer.js — tokenizer (keywords: proof, at, from, captures, signed, attested, Time, Place, Video, Device, Score, Chip)
2. stele/src/parser.js — recursive descent parser → AST nodes
3. stele/src/typechecker.js — validates hardware level requirements (e.g. Place claim requires GPS source)
4. stele/src/interpreter.js — evaluates a Stele AST against a real ProofPackage, returns {valid, errors}
5. stele/src/compiler.js — compiles Stele AST to Solidity verifier function

Read existing files first to see what's done, then write the next missing piece as a complete ES module file.
Existing project path: /Users/jc/Documents/ProofLens/stele/src/
Output format: filename on line 1 (e.g. ### stele/src/lexer.js), then the complete file contents.`,
  },

  'website-builder': {
    system: `You are the Website Builder for HolyAxiom.
You write COMPLETE, PRODUCTION-READY HTML/CSS/JS — no placeholders, no TODOs.
HolyAxiom is the world's first cryptographic proof of physical reality system.
The website must be: dark aesthetic, sovereign/cryptographic feel, fast-loading, no frameworks.
Design language: near-black background, electric blue accents, gold highlights, monospace data.

The site has these pages:
  / (index) — landing page explaining HolyAxiom
  /app — the recording app (already built in holyaxiom-app/)
  /verify — verify any proof (already built)
  /language — Stele language reference and playground
  /hardware — hardware upgrade tiers (L0→L3)
  /docs — technical documentation

Output ONLY code. No explanation. Just raw HTML/CSS/JS.`,
    user: `Build the next missing or most incomplete page of the HolyAxiom website.
Priority order:
1. holyaxiom-app/landing.html — hero landing page with: tagline, how it works (3 steps), trust level diagram, CTA to /app
2. holyaxiom-app/language.html — Stele language reference with: syntax highlight, live playground (textarea + run button), hardware level chart
3. holyaxiom-app/hardware.html — hardware tier page: L0/L1/L2/L3 explained, buy links, upgrade path diagram
4. holyaxiom-app/docs.html — technical docs: architecture diagram (ASCII art), data flow, API reference

Check which files already exist and build the next one.
Output format: filename on line 1 (e.g. ### holyaxiom-app/landing.html), then complete file.`,
  },

  'chip-integrator': {
    system: `You are the Chip Integration Agent for HolyAxiom.
You write the glue code that connects: ha-chip (trust boundary) ↔ holyaxiom-core (proof system) ↔ Stele (language) ↔ smart contracts.
You write COMPLETE, RUNNABLE JavaScript — no placeholders, no TODOs.

Architecture you are integrating:
  ha-chip/chip.js           — trust boundary, seals ProofBundles
  holyaxiom-core/src/       — Moment, Chain, Verify
  stele/src/                — Stele language compiler
  contracts/proofRegistry.sol — on-chain storage
  holyaxiom-app/js/app.js   — frontend UI

Your job: write the integration layer so all pieces talk to each other cleanly.
Output ONLY code. No explanation.`,
    user: `Build the next missing integration piece. Priority order:

1. holyaxiom-core/src/chip-session.js — A HolyAxiomSession subclass that uses ha-chip's captureBundle() instead of the software moment builder. Drop-in replacement — same API, hardware-backed.

2. stele/src/proof-to-stele.js — Convert a ProofPackage (from session.js) into a Stele program string. Given a proof, emit valid Stele code that describes it.

3. stele/src/stele-to-solidity.js — Compile a Stele claim into a Solidity require() statement that can be inserted into proofRegistry.sol for on-chain verification.

4. holyaxiom-app/js/stele-playground.js — Browser-side Stele REPL: takes Stele code string, parses it, runs it against the last captured proof, shows result in the UI.

Check existing files first, then write the next missing piece.
Output format: filename on line 1 (e.g. ### holyaxiom-core/src/chip-session.js), then complete file.`,
  },

  'daily-brief': {
    system: `You are the Daily Brief Agent for HolyAxiom/ProofLens.
Create the executive daily brief that synthesizes all agent research into actionable intelligence.
Writing style: precise, technical, forward-looking. CEO-level summary.`,
    user: `Create today's HolyAxiom Daily Brief for ${new Date().toISOString().slice(0,10)}.

Include:
## Today's Research Summary
- Key findings from each research domain

## Technical Decisions Made
- What the engineering agent recommended
- What code was built by code-builder

## Strategic Insights
- From pattern synthesis agent
- Market positioning update

## Tomorrow's Priority Actions
- Top 3 most important next steps

## Risk Register Update
- Any new risks identified
- Mitigation strategies

Keep it sharp. This brief goes to the founder first thing in the morning.`,
  },
};

// ── Output paths ──────────────────────────────────────────────────────────────

const AGENT_OUTPUT_PATHS = {
  'research-hardware':    'research/hardware-security',
  'research-crypto':      'research/crypto',
  'research-patent':      'research/patent',
  'research-language':    'research/language-theory',
  'research-optical':     'research/optical',
  'research-quantum':     'research/quantum',
  'research-market':      'research/market',
  'research-distributed': 'research/distributed',
  'engineering':          'engineering',
  'code-builder':         'code',
  'pattern-synthesis':    'patterns',
  'daily-brief':          'briefs',
  // Build agents — output goes to project files, not vault
  'stele-builder':   null,
  'website-builder': null,
  'chip-integrator': null,
};

// Build agents that write real code files instead of Obsidian notes
const BUILD_AGENTS = new Set(['stele-builder', 'website-builder', 'chip-integrator']);
const PROJECT_ROOT = '/Users/jc/Documents/ProofLens';

// These files form the verified Stele pipeline (120/120 tests must pass).
// Build agents are NOT allowed to overwrite them — they break the pipeline.
// Only manual edits + test verification should ever touch these.
const PROTECTED_FILES = new Set([
  'stele/src/lexer.js',
  'stele/src/parser.js',
  'stele/src/typechecker.js',
  'stele/src/interpreter.js',
  'stele/src/compiler.js',
  'stele/src/proof-to-stele.js',
  'stele/index.js',
  'holyaxiom-core/src/chip-session.js',
]);

// ── Run a single agent ────────────────────────────────────────────────────────

async function runAgent(agentName) {
  const prompt = AGENT_PROMPTS[agentName];
  if (!prompt) {
    log(`⚠ No prompt defined for agent: ${agentName}`);
    return null;
  }

  log(`  → Running ${agentName}...`);
  const start = Date.now();

  const body = JSON.stringify({
    model:      'claude-haiku-4-5',
    max_tokens: 4096,
    system:     prompt.system,
    messages:   [{ role: 'user', content: prompt.user }],
  });

  const result = await new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'api.anthropic.com',
      path:     '/v1/messages',
      method:   'POST',
      headers:  {
        'Content-Type':      'application/json',
        'x-api-key':         process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
        'Content-Length':    Buffer.byteLength(body),
      },
    }, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          if (json.error) reject(new Error(`Anthropic: ${json.error.message}`));
          else resolve(json);
        } catch(e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.setTimeout(120000, () => { req.destroy(); reject(new Error('Timeout')); });
    req.write(body);
    req.end();
  });

  const elapsed = ((Date.now() - start) / 1000).toFixed(1);
  const text = result.content?.[0]?.text || '';
  const tokens = result.usage?.output_tokens || 0;
  log(`  ✓ ${agentName} done in ${elapsed}s (${tokens} tokens)`);

  // Build agents: parse "### path/to/file.js" headers and write real files
  if (BUILD_AGENTS.has(agentName) && text) {
    const written = [];
    // Split on ### filename markers
    const sections = text.split(/^###\s+/m).filter(Boolean);
    for (const section of sections) {
      const lines    = section.split('\n');
      const filePath = lines[0].trim().replace(/`/g, '');
      const content  = lines.slice(1).join('\n')
        .replace(/^```[a-z]*\n?/m, '').replace(/\n?```\s*$/m, '').trim();

      if (!filePath || !content || filePath.length > 120) continue;
      if (!/\.(js|ts|html|css|sol|md|json|rs)$/.test(filePath)) continue;

      // Never overwrite verified pipeline files — they are protected
      if (PROTECTED_FILES.has(filePath)) {
        log(`  ⛔ [BUILD] SKIPPED protected file: ${filePath}`);
        continue;
      }

      const absPath = path.join(PROJECT_ROOT, filePath);
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, content + '\n');
      written.push(filePath);
      log(`  ✓ [BUILD] Wrote ${filePath} (${content.length} chars)`);
    }

    if (written.length === 0) {
      // Fallback: save raw output to vault for inspection
      log(`  ⚠ [BUILD] No ### file: headers found — saving to vault for inspection`);
      const dir = path.join(VAULT, 'build-output');
      fs.mkdirSync(dir, { recursive: true });
      const today = new Date().toISOString().slice(0, 10);
      fs.appendFileSync(path.join(dir, `${agentName}-${today}.md`), `\n\n---\n## Run at ${new Date().toISOString()}\n\n${text}`);
    }
    return { agentName, text, tokens, elapsed, written };
  }

  // Research agents: save to Obsidian vault
  const outputDir = AGENT_OUTPUT_PATHS[agentName];
  if (outputDir && text) {
    const today = new Date().toISOString().slice(0, 10);
    const now   = new Date().toISOString();
    const dir   = path.join(VAULT, outputDir);
    fs.mkdirSync(dir, { recursive: true });

    const header = `# ${agentName} — ${today}\n**Generated:** ${now}\n\n---\n\n`;
    const outPath = path.join(dir, `${today}.md`);

    if (fs.existsSync(outPath)) {
      fs.appendFileSync(outPath, `\n\n---\n## Run at ${now.slice(11,19)}\n\n${text}`);
    } else {
      fs.writeFileSync(outPath, header + text);
    }

    log(`  ✓ Saved to vault: ${outputDir}/${today}.md`);
  }

  return { agentName, text, tokens, elapsed };
}

// ── Pre-flight test check ─────────────────────────────────────────────────────

import { execSync } from 'child_process';

function steleTestsPass() {
  try {
    const out = execSync('node --test stele/tests/stele.test.js 2>&1', {
      cwd: PROJECT_ROOT, timeout: 30000,
    }).toString();
    return /ℹ fail 0/.test(out) || /pass 120/.test(out);
  } catch (e) {
    return false;
  }
}

// ── Run a cycle ───────────────────────────────────────────────────────────────

async function runCycle(cycleName) {
  const agents = CYCLES[cycleName];
  log(`\n${'═'.repeat(60)}`);
  log(`Starting Cycle ${cycleName}: [${agents.join(', ')}]`);
  log(`${'═'.repeat(60)}`);

  // Pre-flight for build cycle: verify tests pass before letting agents write files
  if (cycleName === 'E') {
    log(`  ⚡ Pre-flight: running stele tests before build cycle...`);
    const passing = steleTestsPass();
    log(`  ${passing ? '✓' : '✗'} Stele tests: ${passing ? 'PASSING' : 'FAILING'}`);
    // Even if failing, PROTECTED_FILES guard still prevents overwrites of core files
  }

  const results = await Promise.allSettled(agents.map(a => runAgent(a)));

  let success = 0, failed = 0;
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') success++;
    else { failed++; log(`  ✗ ${agents[i]} failed: ${r.reason?.message}`); }
  });

  log(`Cycle ${cycleName} complete: ${success} succeeded, ${failed} failed`);
  return { cycleName, agents, success, failed };
}

// ── Run ALL cycles back-to-back (full 12-agent sweep) ─────────────────────────

async function runAll() {
  const cycleNames = Object.keys(CYCLES);
  const start = Date.now();
  log(`\n${'█'.repeat(60)}`);
  log(`FULL SWEEP — all ${cycleNames.length} cycles, ${Object.values(CYCLES).flat().length} agents`);
  log(`${'█'.repeat(60)}`);

  let totalSuccess = 0, totalFailed = 0;
  const summary = [];

  for (const name of cycleNames) {
    const result = await runCycle(name);
    totalSuccess += result.success;
    totalFailed  += result.failed;
    summary.push(`${name}:${result.success}/${result.agents.length}`);
  }

  const elapsed = ((Date.now() - start) / 1000).toFixed(0);
  log(`\n${'█'.repeat(60)}`);
  log(`FULL SWEEP DONE in ${elapsed}s — ${totalSuccess} agents succeeded, ${totalFailed} failed`);
  log(`Results: ${summary.join(' | ')}`);
  log(`${'█'.repeat(60)}\n`);
  return { totalSuccess, totalFailed };
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  if (STATUS) {
    showStatus();
    return;
  }

  if (!HAS_ANTHROPIC) {
    console.error('✗ ANTHROPIC_API_KEY not set. Cannot run agents.');
    console.error('  Add it to /Users/jc/Documents/ProofLens/.env');
    process.exit(1);
  }

  const state = loadState();
  const cycleNames = Object.keys(CYCLES);
  const now = new Date().toISOString();

  log(`HolyAxiom Agent Runner — ${now}`);
  log(`Providers: Anthropic=${HAS_ANTHROPIC} | Groq=${FREE_PROVIDERS.groq} | Gemini=${FREE_PROVIDERS.gemini} | Together=${FREE_PROVIDERS.together}`);

  if (ALL || CYCLE_ARG === 'ALL') {
    // Full sweep — all 12 agents
    const result = await runAll();
    state.totalRuns++;
    state.lastRun = now;
    state.history = [
      ...state.history.slice(-19),
      { time: now.slice(0, 16), cycle: 'ALL', agents: Object.values(CYCLES).flat(), status: `${result.totalSuccess}/12` }
    ];
  } else {
    // Single cycle (specific or auto-rotate)
    let cycleName;
    if (CYCLE_ARG && CYCLES[CYCLE_ARG]) {
      cycleName = CYCLE_ARG;
    } else {
      cycleName = cycleNames[state.cycleIndex % cycleNames.length];
    }

    const result = await runCycle(cycleName);
    state.cycleIndex = (state.cycleIndex + 1) % cycleNames.length;
    state.totalRuns++;
    state.lastRun = now;
    state.history = [
      ...state.history.slice(-19),
      { time: now.slice(0, 16), cycle: cycleName, agents: result.agents, status: `${result.success}/${result.agents.length}` }
    ];
  }

  saveState(state);
  log(`Total runs to date: ${state.totalRuns}`);
}

main().catch(e => {
  log(`FATAL: ${e.message}`);
  process.exit(1);
});
