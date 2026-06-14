/**
 * ha-chip/tests/chip-sim.test.js
 *
 * End-to-end chip simulation test.
 * Runs the full stack: EntropyPool → SensorBus → AIAttestor → ProofSealer
 * without any browser APIs — pure Node.js simulation.
 *
 * Run: node ha-chip/tests/chip-sim.test.js
 */

// Node 18+ has globalThis.crypto built-in. Polyfill only missing globals.
if (!globalThis.performance) globalThis.performance = { now: () => Date.now() };
if (!globalThis.navigator)   globalThis.navigator   = undefined;
if (!globalThis.window)      globalThis.window      = undefined;
if (!globalThis.indexedDB)   globalThis.indexedDB   = undefined;

import { EntropyPool }  from '../entropy-pool.js';
import { AIAttestor }   from '../ai-attestor.js';
import { ProofSealer }  from '../proof-sealer.js';

// ── Test helpers ──────────────────────────────────────────────────────────────

let passed = 0, failed = 0;

function test(name, fn) {
  return fn().then(() => {
    console.log(`  ✅ ${name}`);
    passed++;
  }).catch(e => {
    console.log(`  ❌ ${name}: ${e.message}`);
    failed++;
  });
}

function assert(condition, msg) {
  if (!condition) throw new Error(msg ?? 'Assertion failed');
}

function assertEqual(a, b, msg) {
  if (a !== b) throw new Error(msg ?? `Expected ${JSON.stringify(a)} === ${JSON.stringify(b)}`);
}

// ── Tests ──────────────────────────────────────────────────────────────────────

console.log('\n🔬 HolyAxiom Chip Simulation Tests\n' + '─'.repeat(50));

// 1. Entropy pool
console.log('\n[EntropyPool]');

await test('pool starts at 0 quality', async () => {
  const pool = new EntropyPool();
  assertEqual(pool.quality, 0, 'fresh pool should have 0 quality');
  assert(!pool.isReady, 'fresh pool should not be ready');
});

await test('pool quality increases as sources are added', async () => {
  const pool = new EntropyPool();
  const data  = crypto.getRandomValues(new Uint8Array(100));
  pool.ingest(data, 'source-a');
  assert(pool.quality > 0, 'quality should increase after ingest');
  assert(pool.sourceList.includes('source-a'), 'source-a should be tracked');
});

await test('pool with 2+ sources becomes ready after enough data', async () => {
  const pool = new EntropyPool();
  for (let i = 0; i < 20; i++) {
    pool.ingest(crypto.getRandomValues(new Uint8Array(50)), 'clock');
    pool.ingest(crypto.getRandomValues(new Uint8Array(50)), 'gps');
  }
  assert(pool.isReady, `pool should be ready (quality=${pool.quality})`);
});

await test('extract returns 32 bytes', async () => {
  const pool = new EntropyPool();
  for (let i = 0; i < 25; i++) {
    pool.ingest(crypto.getRandomValues(new Uint8Array(50)), 'a');
    pool.ingest(crypto.getRandomValues(new Uint8Array(50)), 'b');
  }
  const bytes = await pool.extract('test');
  assertEqual(bytes.length, 32, 'extract should return 32 bytes');
});

await test('two extractions produce different values (forward secrecy)', async () => {
  const pool = new EntropyPool();
  for (let i = 0; i < 25; i++) {
    pool.ingest(crypto.getRandomValues(new Uint8Array(50)), 'a');
    pool.ingest(crypto.getRandomValues(new Uint8Array(50)), 'b');
  }
  const a = await pool.extract('x');
  const b = await pool.extract('y');
  const same = a.every((v, i) => v === b[i]);
  assert(!same, 'two extractions must differ (forward secrecy)');
});

// 2. AI Attestor
console.log('\n[AIAttestor]');

function makeSnapshot(overrides = {}) {
  return {
    clock:   { unix_ms: Date.now(), source: 'system-clock', uncertainty_ms: 1, atomic: false, ...overrides.clock },
    gps:     { lat: 37.7749, lon: -122.4194, alt: 15, accuracy_m: 5, source: 'gps', ...overrides.gps },
    imu:     { x: 0.01, y: 0.02, z: 9.8, gx: 0, gy: 0, gz: 0, source: 'imu', ...overrides.imu },
    audio:   { rms: 0.02, source: 'adc' },
    optical: { source: 'camera', quality: 'active' },
    entropy: { sources: ['clock', 'gps', 'imu'], quality: 75 },
    ...overrides,
  };
}

await test('clean snapshot passes attestation', async () => {
  const att = new AIAttestor();
  const snap = makeSnapshot();
  const result = att.attest(snap);
  assert(result.score > 50, `score should be > 50 (got ${result.score})`);
});

await test('low entropy triggers LOW_ENTROPY flag', async () => {
  const att = new AIAttestor();
  const snap = makeSnapshot({ entropy: { sources: ['clock'], quality: 10 } });
  const result = att.attest(snap);
  assert(result.flags.includes('LOW_ENTROPY'), 'should flag LOW_ENTROPY');
});

await test('GPS jump vs stationary IMU triggers SPOOFED_GPS', async () => {
  const att = new AIAttestor();

  // First reading — stationary
  att.attest(makeSnapshot());

  // Wait a tick, then claim we teleported 10km
  await new Promise(r => setTimeout(r, 10));
  const result = att.attest(makeSnapshot({
    gps: { lat: 37.8749, lon: -122.4194, alt: 15, accuracy_m: 5, source: 'gps' }, // ~11km jump
    imu: { x: 0.01, y: 0.01, z: 9.8, gx: 0, gy: 0, gz: 0, source: 'imu' },       // stationary
  }));

  assert(result.flags.includes('SPOOFED_GPS'), `should flag SPOOFED_GPS (flags: ${result.flags.join(', ')})`);
});

// 3. ProofSealer
console.log('\n[ProofSealer]');

await test('sealer initializes and produces a public key', async () => {
  const sealer = new ProofSealer();
  const info   = await sealer.init();
  assert(info.publicKeyHex.length === 130, `pubkey should be 130 hex chars (got ${info.publicKeyHex.length})`);
  assert(info.keyId.startsWith('ha-chip-'), 'keyId should start with ha-chip-');
});

await test('seal produces a valid signed bundle', async () => {
  const sealer = new ProofSealer();
  await sealer.init();

  const attestation = { clean: true, score: 85, flags: [], evidence: {} };
  const snapshot    = makeSnapshot();

  const sealed = await sealer.seal({
    snapshot, attestation,
    mediaHash: 'a'.repeat(64),
    prevBundleHash: null,
    seq: 0, sessionId: 'test-session',
  });

  assert(sealed.hash.length === 64, 'hash should be 64 hex chars');
  assert(sealed.signature.value.length > 100, 'signature should be long');
  assertEqual(sealed.bundle.seq, 0, 'seq should be 0');
});

await test('sealed bundle verifies correctly', async () => {
  const sealer = new ProofSealer();
  await sealer.init();

  const sealed = await sealer.seal({
    snapshot: makeSnapshot(),
    attestation: { clean: true, score: 90, flags: [], evidence: {} },
    mediaHash: 'b'.repeat(64),
    prevBundleHash: null,
    seq: 1, sessionId: 'test-session',
  });

  const result = await ProofSealer.verify(sealed);
  assert(result.valid, `Verification should pass (error: ${result.error})`);
});

await test('tampered bundle fails verification', async () => {
  const sealer = new ProofSealer();
  await sealer.init();

  const sealed = await sealer.seal({
    snapshot: makeSnapshot(),
    attestation: { clean: true, score: 90, flags: [], evidence: {} },
    mediaHash: 'c'.repeat(64),
    prevBundleHash: null,
    seq: 2, sessionId: 'test-session',
  });

  // Tamper with the bundle
  sealed.bundle.gps.lat = 99.9999; // attacker changes location

  const result = await ProofSealer.verify(sealed);
  assert(!result.valid, 'tampered bundle should fail verification');
});

// 4. Chain integrity
console.log('\n[Chain Integrity]');

await test('bundle chain links are connected', async () => {
  const sealer = new ProofSealer();
  await sealer.init();
  const att = { clean: true, score: 85, flags: [], evidence: {} };

  const b0 = await sealer.seal({ snapshot: makeSnapshot(), attestation: att, mediaHash: 'd'.repeat(64), prevBundleHash: null, seq: 0, sessionId: 's' });
  const b1 = await sealer.seal({ snapshot: makeSnapshot(), attestation: att, mediaHash: 'e'.repeat(64), prevBundleHash: b0.hash, seq: 1, sessionId: 's' });
  const b2 = await sealer.seal({ snapshot: makeSnapshot(), attestation: att, mediaHash: 'f'.repeat(64), prevBundleHash: b1.hash, seq: 2, sessionId: 's' });

  assertEqual(b1.bundle.prevHash, b0.hash, 'b1.prevHash should equal b0.hash');
  assertEqual(b2.bundle.prevHash, b1.hash, 'b2.prevHash should equal b1.hash');
});

// ── Summary ───────────────────────────────────────────────────────────────────

console.log('\n' + '─'.repeat(50));
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log('❌ Some tests failed');
  process.exit(1);
} else {
  console.log('✅ All tests passed — chip simulation verified');
  process.exit(0);
}
