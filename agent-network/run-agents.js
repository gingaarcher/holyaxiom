/**
 * ProofLens / HolyAxiom — Multi-Provider Agent Orchestrator
 *
 * Runs all 13 agents across free-tier AI providers simultaneously.
 * Each agent gets routed to the best provider for its task type.
 *
 * Provider distribution (free tiers):
 *   Groq        → fast research agents (14,400 req/day FREE)
 *   Gemini      → long-doc / patent agents (1,500 req/day FREE)
 *   Together.ai → code + engineering agents (~$5 free credit)
 *   Perplexity  → web-search enabled research (paid API, ~$5/mo)
 *   Anthropic   → daily brief + manager ONLY (reserve tokens)
 *
 * Usage:
 *   node agent-network/run-agents.js
 *   node agent-network/run-agents.js --agents hardware,language,code
 *   node agent-network/run-agents.js --check   (check which keys are set)
 *   node agent-network/run-agents.js --brief   (run daily brief only)
 */

// Load .env file if present (before anything else)
const dotenvPath = require('path').join(__dirname, '..', '.env');
if (require('fs').existsSync(dotenvPath)) {
  require('fs').readFileSync(dotenvPath, 'utf8').split('\n').forEach(line => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const [key, ...vals] = trimmed.split('=');
    if (key && vals.length && !process.env[key]) {
      process.env[key] = vals.join('=').trim();
    }
  });
}

const fs   = require('fs');
const path = require('path');
const { MultiProviderClient }    = require('./multi-provider');
const { PROVIDERS, AGENT_ROUTING } = require('./provider-config');

// ─── Config ───────────────────────────────────────────────────────────────────

const VAULT = '/Users/jc/Documents/ObsidianBrain/05-Memory/agent-outputs';
const DATE  = new Date().toISOString().slice(0, 10);
const client = new MultiProviderClient();

// ─── Parse CLI args ───────────────────────────────────────────────────────────

const args    = process.argv.slice(2);
const CHECK   = args.includes('--check');
const BRIEF   = args.includes('--brief');
const FILTER  = args.find(a => a.startsWith('--agents='))?.replace('--agents=', '').split(',');

// ─── Provider check mode ──────────────────────────────────────────────────────

if (CHECK) {
  const status = MultiProviderClient.checkProviders();
  console.log('\n  Provider Status\n  ' + '─'.repeat(60));
  for (const [name, info] of Object.entries(status)) {
    const icon    = info.configured ? '✓' : '✗';
    const freeTag = info.free ? ' [FREE]' : '';
    console.log(`  ${icon} ${name.padEnd(12)}${freeTag}`);
    if (!info.configured) {
      console.log(`      → Set ${info.keyEnvVar}`);
      console.log(`      → Get key: ${info.getKey}`);
    }
  }
  console.log('\n  Agent Routing:\n  ' + '─'.repeat(60));
  for (const [agent, route] of Object.entries(AGENT_ROUTING)) {
    const prov = PROVIDERS[route.provider];
    const key  = prov?.apiKey ? '✓' : '✗ (no key)';
    console.log(`  ${key} ${agent.padEnd(25)} → ${route.provider}/${route.model}`);
  }
  console.log();
  process.exit(0);
}

// ─── Agent definitions ────────────────────────────────────────────────────────

function save(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

async function runAgent(agentType, outPath, systemPrompt, userPrompt) {
  const route = AGENT_ROUTING[agentType];
  const prov  = PROVIDERS[route?.provider];
  const label = `[${agentType}→${route?.provider || '?'}]`;

  console.log(`  → ${label} starting...`);
  try {
    const text = await client.completeForAgent(agentType, systemPrompt, userPrompt);
    const header = `# ${agentType} — ${DATE}\n**Provider:** ${route?.provider} / ${route?.model}\n\n---\n\n`;
    save(outPath, header + text);
    console.log(`  ✓ ${label} ${text.length} chars → ${outPath.split('/').slice(-2).join('/')}`);
    return { agent: agentType, provider: route?.provider, chars: text.length, ok: true };
  } catch(e) {
    console.error(`  ✗ ${label} FAILED: ${e.message}`);
    return { agent: agentType, provider: route?.provider, ok: false, error: e.message };
  }
}

// ─── All agents ───────────────────────────────────────────────────────────────

const AGENTS = [
  {
    type: 'research-quantum',
    out:  `${VAULT}/research/quantum-physics/${DATE}.md`,
    system: `You are the Quantum Physics Research Agent for HolyAxiom.
Research quantum entropy, Bell inequalities, and physical measurement foundations.
HolyAxiom's core claim: entropy is PHYSICALLY IRREVERSIBLE, not just computationally hard.
Output: detailed markdown research notes with citations where possible.`,
    user: `Date: ${DATE}. Research: How do Bell inequality violations relate to the entropy claims in HolyAxiom?
Specifically: can a classical system ever produce entropy that passes quantum statistical tests?
What is the current state of quantum random number generation hardware?
What entropy tests (NIST SP 800-90B, AIS 31) are relevant to validating HolyAxiom's physical entropy claims?
What's the strongest academic argument FOR and AGAINST the claim that physical entropy is computationally irreplaceable?`,
  },

  {
    type: 'research-crypto',
    out:  `${VAULT}/research/cryptography/${DATE}.md`,
    system: `You are the Cryptography Research Agent for HolyAxiom.
Research hash chains, timestamping standards, blockchain anchoring, and digital signature schemes.
Current stack: ECDSA P-256, SHA-256 hash chain, Base L2 blockchain, proofRegistry.sol v2.
Output: detailed markdown research notes.`,
    user: `Date: ${DATE}. Research focus: RFC 3161 Trusted Timestamping vs blockchain anchoring — which is stronger for legal evidence?
Also: is ECDSA P-256 still the right choice for the device signing key, or should we consider Ed25519?
What are the known weaknesses of SHA-256 hash chains specifically (not preimage, but chain-specific attacks)?
How does Bitcoin's OP_RETURN timestamp anchoring compare to our Base L2 approach for legal defensibility?`,
  },

  {
    type: 'research-hardware',
    out:  `${VAULT}/research/hardware-security/${DATE}.md`,
    system: `You are the Hardware Security Research Agent for HolyAxiom.
DECIDED: Tier 3 hardware only. Full CSAC, HSM, all sensors. Bell-Test is Phase 2. Multi-vendor trust required.
Tier 3 BOM already partially researched: Microchip SA65 CSAC, ATECC608B + Infineon OPTIGA Trust M HSMs.
Output: detailed markdown with specific part numbers and real specs.`,
    user: `Date: ${DATE}. Continue Tier 3 BOM research.
Previous cycle identified CSAC and HSMs. This cycle: complete the SENSOR array.
For each: BRDF spectral sensor, polarimetric camera, high-accuracy IMU, tamper-detection mesh, secure boot chain.
Also: what firmware OS is best for Tier 3? (Zephyr RTOS? FreeRTOS? Custom?)
Threat model: what does a nation-state attacker need to forge a Tier 3 Moment? Is it physically possible?`,
  },

  {
    type: 'research-language',
    out:  `${VAULT}/research/language-theory/${DATE}.md`,
    system: `You are the Programming Language Theory Research Agent for HolyAxiom.
DECIDED: Stele = Idris 2 DSL first, standalone language later.
Previous cycle produced core Idris 2 type designs. This cycle: go deeper into the type theory.
Output: detailed markdown with actual Idris 2 code.`,
    user: `Date: ${DATE}. Stele DSL — deepen the type theory.
Previous cycle sketched Moment<tau,rho> types and linear enforcement.
This cycle: design the EFFECT SYSTEM for Stele.
How should Measure, Witness, and Seal effects be typed in Idris 2?
Specifically: each effect can happen exactly once per Moment (linear). How do you enforce one-shot effects in Idris 2's type system?
Also: what does the LIGHT CONE PREDICATE look like as an Idris 2 type? Two Moments A and B — how do we type-check that B is in A's causal future?`,
  },

  {
    type: 'research-optical',
    out:  `${VAULT}/research/optical-sensing/${DATE}.md`,
    system: `You are the Optical Sensing Research Agent for HolyAxiom.
Research BRDF (bidirectional reflectance distribution function), sky polarization patterns, and optical fingerprinting.
HolyAxiom uses optical sensing as a physical anchor — the scene itself provides an unrepeatable signature.
Output: detailed markdown research notes.`,
    user: `Date: ${DATE}. Research: can BRDF measurements from a consumer-grade camera be used as a cryptographic anchor?
What spatial resolution and spectral range is needed to uniquely fingerprint a scene?
Sky polarization: what information does Rayleigh scattering give us at a given GPS location and time? How unique is it?
What are existing academic papers on "optical fingerprinting" or "scene authentication"?
Are there any commercial systems already doing physical scene authentication via optics?`,
  },

  {
    type: 'research-distributed',
    out:  `${VAULT}/research/distributed-systems/${DATE}.md`,
    system: `You are the Distributed Systems Research Agent for HolyAxiom.
Research consensus mechanisms, decentralized timestamping, and proof verification networks.
Current system: proofRegistry.sol on Base L2, challenge/dispute mechanism, reputation scoring.
Output: detailed markdown research notes.`,
    user: `Date: ${DATE}. Research: how does the challenge/dispute mechanism in proofRegistry.sol compare to existing on-chain arbitration systems (Kleros, UMA, Aragon Court)?
What are the failure modes of our 7-day challenge window?
For the Public Verification API (api-server.js) — what caching and CDN strategy makes sense for a court-ready verification endpoint?
Also: what does "Profiles" (Patent III — decentralized reputation DAG) look like as an on-chain data structure? What's the best graph representation on EVM?`,
  },

  {
    type: 'research-patent',
    out:  `${VAULT}/research/patent-ip/${DATE}.md`,
    system: `You are the Patent and IP Research Agent for HolyAxiom.
Research prior art, patent landscape, and IP strategy for the three HolyAxiom patents.
Patent I: Stele (programming language with spacetime primitives)
Patent II: Proof Lens (hardware device with CSAC, HSE, optical sensors)
Patent III: Profiles (decentralized reputation DAG)
Output: detailed markdown with actionable patent strategy.`,
    user: `Date: ${DATE}. Priority: draft provisional patent claims.
For Patent II (Proof Lens hardware), draft 3-5 independent claims and 5-10 dependent claims.
Focus on what is NOVEL: the combination of CSAC + HSE + multi-sensor entropy fusion + hash chain.
Prior art to avoid: standard video forensics tools, blockchain timestamping (OpenTimestamps), HSM-signed video (existing broadcast systems).
What is the claim language that protects the entropy-binding specifically — the part where physical entropy is inseparable from the digital proof?`,
  },

  {
    type: 'research-market',
    out:  `${VAULT}/research/media-market/${DATE}.md`,
    system: `You are the Market Research Agent for HolyAxiom / ProofLens.
Research market opportunities, competitive landscape, and go-to-market strategy.
ProofLens is a tamper-proof recording system on Base blockchain. Target: journalists, legal teams, law enforcement, activists.
Output: detailed markdown market analysis.`,
    user: `Date: ${DATE}. Research: law enforcement body camera market.
Who are the current vendors (Axon/TASER, Motorola Solutions, Getac)?
What are their current evidence integrity systems? Where do they fail?
Why would a police department or prosecutor's office choose ProofLens over existing systems?
Also: the AI deepfake threat is accelerating. Find 3 recent legal cases where video authenticity was challenged.
What is the legal standard for admitting digital video evidence in US federal courts? Does blockchain anchoring already meet that standard?`,
  },

  {
    type: 'engineering',
    out:  `${VAULT}/engineering/${DATE}-v2.md`,
    system: `You are the Engineering Agent for HolyAxiom. You produce concrete, implementable technical specifications.
DECIDED: Tier 3 hardware, multi-vendor trust, Bell-Test is Phase 2.
Current build: proofRegistry.sol v2, ProofNFT.sol, capture.js, entropy.js, identity.js, geo.js, watermark.js, api-server.js.
Rust core library structure decided: moment.rs, chain.rs, entropy.rs, verify.rs.
Output: detailed engineering specs in markdown.`,
    user: `Date: ${DATE}. Engineering priority: design the Moment binary wire format.
We need an exact binary serialization spec for a Moment that:
1. Is compact enough for on-chain storage (minimize gas)
2. Contains all fields needed for court-ready export
3. Can be verified without external dependencies
4. Has version field for future upgrades
Define: header bytes, field order, types, sizes, total size. Give a hex example.
Also: design the API between the Rust holyaxiom-core library and the JavaScript ProofLens frontend.
What should the WASM exports look like? What functions does JS call into Rust?`,
  },

  {
    type: 'code-builder',
    out:  `${VAULT}/code/${DATE}/rust-chain-verify.md`,
    system: `You are the Code Builder Agent for HolyAxiom. You write real, working, production-quality code.
RULES: No PRNG in production. Audited crypto only (sha2, p256, RustCrypto). Mock entropy clearly labeled.
Previous output: Moment struct, Cargo.toml, basic chain.rs sketch.
Output: working Rust code that compiles.`,
    user: `Date: ${DATE}. Implement chain.rs and verify.rs for holyaxiom-core.

chain.rs must:
- Define HashChain struct containing Vec<ChunkHash>
- verify_chain(&self) -> Result<bool, ChainError> — walks chunks, confirms each chunk.prev_hash == SHA256(prev_chunk.hash)
- root_hash(&self) -> [u8; 32] — SHA256 of all chunk hashes concatenated
- from_proof(proof: &Moment) -> Result<HashChain, ChainError>

verify.rs must:
- verify_moment(moment: &Moment) -> Result<VerificationResult, VerifyError>
- VerificationResult { chain_valid, signature_valid, timestamp_valid, entropy_sufficient, overall: bool }
- verify_signature(hash: &[u8], sig_hex: &str, pubkey_hex: &str) -> Result<bool, CryptoError> — ECDSA P-256
- check_entropy(score: f64) -> bool — threshold 7.0 Shannon bits

Write the full implementation. Real Rust. Must compile with the Cargo.toml from previous cycle.`,
  },
];

// ─── Daily brief agent ────────────────────────────────────────────────────────

async function runDailyBrief() {
  // Read all today's outputs
  const sections = [];

  const readIfExists = (p) => {
    try { return fs.readFileSync(p, 'utf8').slice(0, 1500); } catch { return null; }
  };

  const hw  = readIfExists(`${VAULT}/research/hardware-security/${DATE}.md`);
  const eng = readIfExists(`${VAULT}/engineering/${DATE}.md`) ||
              readIfExists(`${VAULT}/engineering/${DATE}-v2.md`);
  const cod = readIfExists(`${VAULT}/code/${DATE}/moment-rust.md`) ||
              readIfExists(`${VAULT}/code/${DATE}/rust-chain-verify.md`);
  const pat = readIfExists(`${VAULT}/patterns/${DATE}.md`);
  const pat2 = readIfExists(`${VAULT}/research/patent-ip/${DATE}.md`);
  const mkt  = readIfExists(`${VAULT}/research/media-market/${DATE}.md`);
  const lang = readIfExists(`${VAULT}/research/language-theory/${DATE}.md`);

  const context = [
    hw   && `## Hardware Security\n${hw}`,
    eng  && `## Engineering\n${eng}`,
    cod  && `## Code Output\n${cod}`,
    pat  && `## Pattern Synthesis\n${pat}`,
    pat2 && `## Patent Research\n${pat2}`,
    mkt  && `## Market Research\n${mkt}`,
    lang && `## Language Theory\n${lang}`,
  ].filter(Boolean).join('\n\n---\n\n');

  return runAgent(
    'daily-brief',
    `${VAULT}/daily-briefs/${DATE}.md`,
    `You are the HolyAxiom Manager Agent producing John's daily brief.
John is the founder of HolyAxiom. He reads ONE document per day — this brief.
STYLE: Executive. Punchy. No fluff. Big moves first. What changed, what it means, what's next.
Format: Markdown with clear sections. Max 800 words total. John is driving — make it scannable.`,
    `Today is ${DATE}. Synthesize all agent outputs into John's daily brief.

## Today's Agent Outputs (truncated):
${context || 'No outputs found for today yet.'}

## Brief Format:
### 🔥 Top 3 Moves Today
(what actually got built or decided)

### 📡 Research Signals
(most important findings across all 8 research agents — 2-3 bullets each max)

### ⚠️ Red Flags
(risks, blockers, or things that need John's attention)

### 🎯 Next 24h Priority
(what should be built or decided tomorrow — ranked)

### 💡 One Big Idea
(the most interesting cross-domain insight from today's cycle)
`,
  );
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\n  HolyAxiom Agent Network — ${DATE}`);
  console.log(`  ${'─'.repeat(55)}`);

  if (BRIEF) {
    console.log('  Mode: Daily Brief only\n');
    const result = await runDailyBrief();
    client.printStats();
    return;
  }

  // Filter agents if --agents flag given
  const agentsToRun = FILTER
    ? AGENTS.filter(a => FILTER.some(f => a.type.includes(f)))
    : AGENTS;

  console.log(`  Running ${agentsToRun.length} research agents + daily brief`);
  console.log(`  Provider routing: Groq (fast) → Gemini (long) → Together (code) → Anthropic (brief)\n`);

  // Show provider status
  const missing = Object.entries(PROVIDERS)
    .filter(([, cfg]) => !cfg.apiKey)
    .map(([name]) => name);
  if (missing.length) {
    console.log(`  ⚠ No key for: ${missing.join(', ')} (will fallback to Anthropic)\n`);
  }

  const start = Date.now();

  // Run all research + engineering + code agents in parallel
  const results = await Promise.allSettled(
    agentsToRun.map(a => runAgent(a.type, a.out, a.system, a.user))
  );

  // Brief always runs after (needs today's outputs)
  console.log('\n  Running daily brief synthesis...');
  await runDailyBrief();

  const elapsed = ((Date.now() - start) / 1000).toFixed(1);
  const ok  = results.filter(r => r.value?.ok).length;
  const bad = results.filter(r => !r.value?.ok).length;

  console.log(`\n  ${'─'.repeat(55)}`);
  console.log(`  Done in ${elapsed}s — ${ok} succeeded, ${bad} failed`);
  client.printStats();
  console.log();
}

main().catch(e => { console.error('Fatal:', e.message); process.exit(1); });
