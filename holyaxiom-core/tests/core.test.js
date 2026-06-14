/**
 * HolyAxiom Core — Test Suite
 *
 * Tests for: crypto, Moment, MomentChain, Verifier
 * Runs in Node.js 18+ with the built-in test runner.
 *
 *   node --test holyaxiom-core/tests/core.test.js
 */

import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

import { sha256Hex, chainHash, merkleRoot, verifyHash } from '../src/crypto.js';
import { Moment, MOMENT_VERSION }                        from '../src/moment.js';
import { MomentChain, SEGMENT_SIZE }                    from '../src/chain.js';
import { Verifier, verifier }                           from '../src/verify.js';

// ─── Shared test infrastructure ───────────────────────────────────────────────

// A real ECDSA P-256 key pair for signing test moments
let TEST_KEY_PAIR = null;
let TEST_PUB_HEX  = null;

before(async () => {
  TEST_KEY_PAIR = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true, ['sign', 'verify']
  );
  const raw = await crypto.subtle.exportKey('raw', TEST_KEY_PAIR.publicKey);
  TEST_PUB_HEX = hexEncode(new Uint8Array(raw));
});

/**
 * Build a signed Moment for testing.
 * All fields are deterministic given the inputs.
 */
async function buildTestMoment(opts = {}) {
  const sessionId = opts.sessionId ?? 'test-session';
  const seq       = opts.seq       ?? 0;
  const prevId    = opts.prevId    ?? null;
  const timestamp = opts.timestamp ?? 1716422400000 + seq * 1000;

  const partial = {
    version:           MOMENT_VERSION,
    id:                null,
    sessionId,
    seq,
    prevId,
    timestamp,
    timeSource:        opts.timeSource  ?? 'system-clock',
    timeUncertainty_ms: opts.uncertainty ?? 500,
    location:          opts.location ?? { lat: 37.7749, lon: -122.4194, alt: 10, accuracy_m: 50, source: 'gps-api' },
    motion:            opts.motion   ?? { x: 0.1, y: 0.0, z: 9.8, source: 'accelerometer' },
    mediaHash:         opts.mediaHash ?? null,
    entropy:           opts.entropy  ?? { sources: ['web-crypto-rng', 'gps', 'system-clock'], combined: 'a'.repeat(64) },
    signature:         null,
    hash:              null,
  };

  const m    = new Moment(partial);
  const hash = await sha256Hex(m.canonical());
  m.id   = hash;
  m.hash = hash;

  if (opts.sign !== false) {
    const dataBytes = new TextEncoder().encode(hash);
    const sigBytes  = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      TEST_KEY_PAIR.privateKey,
      dataBytes
    );
    m.signature = {
      signature:    hexEncode(new Uint8Array(sigBytes)),
      algorithm:    'ECDSA-P256',
      publicKeyHex: TEST_PUB_HEX,
      keyId:        'test-key-001',
    };
  }

  return m;
}

/**
 * Build a chain of N signed moments.
 * Segments are closed only at exact SEGMENT_SIZE boundaries (matching MomentChain.append behaviour).
 * Remaining moments are NOT closed into a segment — that only happens in chain.finalize().
 */
async function buildTestChain(n, opts = {}) {
  const chain = new MomentChain(opts.sessionId ?? 'test-session');
  let prevId  = null;
  for (let i = 0; i < n; i++) {
    const m = await buildTestMoment({ seq: i, prevId, sessionId: chain.sessionId, ...opts });
    prevId = m.id;
    chain.moments.push(m);
    if (chain.moments.length % SEGMENT_SIZE === 0) {
      await chain._closeSegment(chain.moments.length - SEGMENT_SIZE);
    }
  }
  return chain;
}

function hexEncode(bytes) {
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

// ─── Crypto ───────────────────────────────────────────────────────────────────

describe('Crypto primitives', () => {

  it('sha256Hex produces a 64-character lowercase hex string', async () => {
    const h = await sha256Hex('hello');
    assert.equal(h.length, 64);
    assert.match(h, /^[0-9a-f]{64}$/);
  });

  it('sha256Hex is deterministic', async () => {
    const a = await sha256Hex('hello world');
    const b = await sha256Hex('hello world');
    assert.equal(a, b);
  });

  it('sha256Hex differs for different inputs', async () => {
    const a = await sha256Hex('hello');
    const b = await sha256Hex('world');
    assert.notEqual(a, b);
  });

  it('sha256Hex of empty string matches RFC standard', async () => {
    const h = await sha256Hex('');
    assert.equal(h, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });

  it('sha256Hex accepts ArrayBuffer', async () => {
    const buf = new TextEncoder().encode('test').buffer;
    const h   = await sha256Hex(buf);
    assert.equal(h.length, 64);
    assert.match(h, /^[0-9a-f]{64}$/);
  });

  it('chainHash depends on both data and prevHash', async () => {
    const h1 = await chainHash('data', null);
    const h2 = await chainHash('data', 'a'.repeat(64));
    const h3 = await chainHash('other', null);
    assert.notEqual(h1, h2);
    assert.notEqual(h1, h3);
    assert.notEqual(h2, h3);
  });

  it('chainHash is deterministic', async () => {
    const h1 = await chainHash('payload', 'b'.repeat(64));
    const h2 = await chainHash('payload', 'b'.repeat(64));
    assert.equal(h1, h2);
  });

  it('merkleRoot of empty array returns 64 zeros', async () => {
    const root = await merkleRoot([]);
    assert.equal(root, '0'.repeat(64));
  });

  it('merkleRoot of one element returns that element', async () => {
    const h    = 'a'.repeat(64);
    const root = await merkleRoot([h]);
    assert.equal(root, h);
  });

  it('merkleRoot of two elements is deterministic', async () => {
    const hashes = ['a'.repeat(64), 'b'.repeat(64)];
    const root1  = await merkleRoot(hashes);
    const root2  = await merkleRoot(hashes);
    assert.equal(root1, root2);
    assert.equal(root1.length, 64);
  });

  it('merkleRoot of different inputs differs', async () => {
    const r1 = await merkleRoot(['a'.repeat(64), 'b'.repeat(64)]);
    const r2 = await merkleRoot(['a'.repeat(64), 'c'.repeat(64)]);
    assert.notEqual(r1, r2);
  });

  it('merkleRoot of odd number of elements handles duplication', async () => {
    const hashes = ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)];
    const root   = await merkleRoot(hashes);
    assert.equal(root.length, 64);
    assert.match(root, /^[0-9a-f]{64}$/);
  });

  it('verifyHash accepts matching hash', async () => {
    const h   = await sha256Hex('hello');
    const ok  = await verifyHash('hello', h);
    assert.equal(ok, true);
  });

  it('verifyHash rejects wrong hash', async () => {
    const ok = await verifyHash('hello', 'f'.repeat(64));
    assert.equal(ok, false);
  });
});

// ─── Moment ───────────────────────────────────────────────────────────────────

describe('Moment', () => {

  it('canonical() returns consistent JSON', async () => {
    const m = await buildTestMoment({ sign: false });
    const c1 = m.canonical();
    const c2 = m.canonical();
    assert.equal(c1, c2);
    const parsed = JSON.parse(c1);
    assert.equal(parsed.v, MOMENT_VERSION);
  });

  it('canonical() includes key fields', async () => {
    const loc = { lat: 51.5074, lon: -0.1278, accuracy_m: 15, source: 'gps' };
    const m   = await buildTestMoment({ sign: false, location: loc, timestamp: 1716422400000 });
    const obj = JSON.parse(m.canonical());
    assert.equal(obj.ts,  1716422400000);
    assert.equal(obj.lat, 51.5074);
    assert.equal(obj.lon, -0.1278);
  });

  it('toJSON / fromJSON round-trips all fields', async () => {
    const m    = await buildTestMoment();
    const json = m.toJSON();
    const m2   = Moment.fromJSON(json);
    assert.equal(m2.id,         m.id);
    assert.equal(m2.sessionId,  m.sessionId);
    assert.equal(m2.seq,        m.seq);
    assert.equal(m2.timestamp,  m.timestamp);
    assert.equal(m2.hash,       m.hash);
    assert.deepEqual(m2.location, m.location);
    assert.deepEqual(m2.signature?.keyId, m.signature?.keyId);
  });

  it('trustScore: minimum (no sig, bad GPS, sparse entropy, no prevId)', async () => {
    // accuracy_m=9999 → neither < 10 nor < 100 → 0 GPS points
    // entropy 1 source → 0 diversity points
    // timeSource='system-clock' → +5
    // no signature → 0; no prevId → 0
    const m = await buildTestMoment({
      sign:       false,
      location:   { lat: 0, lon: 0, accuracy_m: 9999, source: 'unavailable' },
      entropy:    { sources: ['web-crypto-rng'], combined: 'a'.repeat(64) },
      timeSource: 'system-clock',
    });
    m.signature = null;
    m.prevId    = null;
    assert.equal(m.trustScore, 5);
  });

  it('trustScore: signed increases score', async () => {
    const m = await buildTestMoment({ sign: false });
    m.signature = null;
    const before = m.trustScore;
    m.signature  = { publicKeyHex: TEST_PUB_HEX };
    const after  = m.trustScore;
    assert.ok(after > before, `expected score to increase: ${before} → ${after}`);
  });

  it('trustScore: good GPS increases score', async () => {
    const m1 = await buildTestMoment({ location: { lat: 0, lon: 0, accuracy_m: 200, source: 'gps' } });
    const m2 = await buildTestMoment({ location: { lat: 0, lon: 0, accuracy_m: 5, source: 'gps' } });
    assert.ok(m2.trustScore > m1.trustScore, `GPS-A should outscore GPS-D: ${m1.trustScore} vs ${m2.trustScore}`);
  });

  it('trustScore: CSAC clock gives higher score than system-clock', async () => {
    const mSys  = await buildTestMoment({ timeSource: 'system-clock' });
    const mCsac = await buildTestMoment({ timeSource: 'csac' });
    assert.ok(mCsac.trustScore > mSys.trustScore);
  });

  it('trustScore: chained moment (prevId set) scores higher', async () => {
    const m1 = await buildTestMoment({ prevId: null });
    const m2 = await buildTestMoment({ prevId: 'a'.repeat(64) });
    assert.ok(m2.trustScore > m1.trustScore);
  });

  it('trustLabel maps score ranges correctly', async () => {
    function labelFor(score) {
      const m = new Moment({ version:1, id:'a', sessionId:'s', seq:0, prevId:null,
        timestamp:0, timeSource:'s', timeUncertainty_ms:0, location:null, motion:null,
        mediaHash:null, entropy:null, signature:null, hash:'a'.repeat(64) });
      // Override trustScore by injecting known ingredients
      Object.defineProperty(m, 'trustScore', { get: () => score });
      return m.trustLabel;
    }
    assert.equal(labelFor(95),  'SOVEREIGN');
    assert.equal(labelFor(75),  'HIGH');
    assert.equal(labelFor(55),  'MEDIUM');
    assert.equal(labelFor(40),  'LOW');
    assert.equal(labelFor(10),  'MINIMAL');
  });

  it('verify() passes a correctly hashed + signed moment', async () => {
    const m      = await buildTestMoment();
    const result = await m.verify();
    assert.equal(result.valid, true, `errors: ${result.errors.join(', ')}`);
    assert.equal(result.errors.length, 0);
  });

  it('verify() fails if hash is tampered', async () => {
    const m      = await buildTestMoment();
    m.hash       = 'f'.repeat(64); // wrong hash
    const result = await m.verify();
    assert.equal(result.valid, false);
    assert.ok(result.errors.some(e => e.includes('hash mismatch')));
  });

  it('verify() fails if signature is invalid', async () => {
    const m    = await buildTestMoment();
    m.signature = { ...m.signature, signature: 'bad'.padEnd(64, '0') };
    const result = await m.verify();
    assert.equal(result.valid, false);
    assert.ok(result.errors.some(e => e.includes('signature')));
  });

  it('verify() fails if moment has no signature', async () => {
    const m      = await buildTestMoment({ sign: false });
    m.signature  = null;
    const result = await m.verify();
    assert.equal(result.valid, false);
    assert.ok(result.errors.some(e => e.includes('signature')));
  });

  it('shortId returns first 8 chars + ellipsis', async () => {
    const m = await buildTestMoment();
    assert.match(m.shortId, /^[0-9a-f]{8}…$/);
  });

  it('timestamp_iso returns valid ISO string', async () => {
    const m = await buildTestMoment({ timestamp: 1716422400000 });
    assert.equal(m.timestamp_iso, '2024-05-23T00:00:00.000Z');
  });
});

// ─── MomentChain ─────────────────────────────────────────────────────────────

describe('MomentChain', () => {

  it('starts empty', () => {
    const chain = new MomentChain('test');
    assert.equal(chain.length, 0);
    assert.equal(chain.lastMoment, null);
    assert.equal(chain.lastId, null);
  });

  it('sessionId is preserved', () => {
    const chain = new MomentChain('my-session');
    assert.equal(chain.sessionId, 'my-session');
  });

  it('toJSON / fromJSON round-trip preserves all moments', async () => {
    const chain  = await buildTestChain(3);
    const json   = chain.toJSON();
    const chain2 = MomentChain.fromJSON(json);
    assert.equal(chain2.sessionId, chain.sessionId);
    assert.equal(chain2.moments.length, 3);
    assert.equal(chain2.moments[0].id, chain.moments[0].id);
    assert.equal(chain2.moments[2].id, chain.moments[2].id);
    assert.deepEqual(chain2.segments, chain.segments);
  });

  it('chainRoot is a 64-char hex string', async () => {
    const chain   = await buildTestChain(2);
    const summary = await chain._buildSummary();
    assert.equal(summary.chainRoot.length, 64);
    assert.match(summary.chainRoot, /^[0-9a-f]{64}$/);
  });

  it('chainRoot differs for different chains', async () => {
    const c1 = await buildTestChain(2, { sessionId: 'a' });
    const c2 = await buildTestChain(2, { sessionId: 'b' });
    const s1 = await c1._buildSummary();
    const s2 = await c2._buildSummary();
    assert.notEqual(s1.chainRoot, s2.chainRoot);
  });

  it('chainRoot is deterministic for same chain', async () => {
    const chain = await buildTestChain(3);
    const s1    = await chain._buildSummary();
    const s2    = await chain._buildSummary();
    assert.equal(s1.chainRoot, s2.chainRoot);
  });

  it('segment is created every SEGMENT_SIZE moments', async () => {
    const chain = await buildTestChain(SEGMENT_SIZE);
    assert.equal(chain.segments.length, 1);
  });

  it('no segment created for fewer than SEGMENT_SIZE moments', async () => {
    const chain = await buildTestChain(3);
    assert.equal(chain.segments.length, 0);
    // But _buildSummary still works using moment hashes directly
    const summary = await chain._buildSummary();
    assert.equal(summary.chainRoot.length, 64);
  });

  it('two segments after 2×SEGMENT_SIZE moments', async () => {
    const chain = await buildTestChain(SEGMENT_SIZE * 2);
    assert.equal(chain.segments.length, 2);
  });

  it('verify() passes a well-formed chain of 3', async () => {
    const chain  = await buildTestChain(3);
    const result = await chain.verify();
    assert.equal(result.valid, true, `errors: ${result.errors.join(', ')}`);
    assert.equal(result.errors.length, 0);
  });

  it('verify() fails when a prevId link is broken', async () => {
    const chain   = await buildTestChain(3);
    chain.moments[1] = Moment.fromJSON({ ...chain.moments[1].toJSON(), prevId: 'wrong'.padEnd(64, '0') });
    const result  = await chain.verify();
    assert.equal(result.valid, false);
    assert.ok(result.errors.some(e => e.toLowerCase().includes('broken') || e.toLowerCase().includes('previd')));
  });

  it('verify() fails when a moment hash is tampered', async () => {
    const chain   = await buildTestChain(2);
    const tampered = { ...chain.moments[0].toJSON(), hash: 'f'.repeat(64), id: 'f'.repeat(64) };
    chain.moments[0] = Moment.fromJSON(tampered);
    const result  = await chain.verify();
    assert.equal(result.valid, false);
  });

  it('verify() fails when seq is wrong', async () => {
    const chain   = await buildTestChain(3);
    const m       = chain.moments[1].toJSON();
    m.seq = 99;
    chain.moments[1] = Moment.fromJSON(m);
    const result  = await chain.verify();
    assert.equal(result.valid, false);
    assert.ok(result.errors.some(e => e.includes('seq')));
  });

  it('getSubmissionPayload returns a chainRoot', async () => {
    const chain   = await buildTestChain(3);
    const payload = await chain.getSubmissionPayload();
    assert.ok(payload.chainRoot);
    assert.equal(payload.chainRoot.length, 64);
    assert.equal(payload.momentCount, 3);
    assert.equal(payload.sessionId, chain.sessionId);
  });
});

// ─── Verifier ─────────────────────────────────────────────────────────────────

describe('Verifier', () => {

  it('verifyChain returns the right shape', async () => {
    const chain  = await buildTestChain(2);
    const result = await verifier.verifyChain(chain);
    assert.ok('cryptographic' in result);
    assert.ok('physical'      in result);
    assert.ok('temporal'      in result);
    assert.ok('summary'       in result);
  });

  it('verifyChain passes a well-formed 5-moment chain', async () => {
    const chain  = await buildTestChain(5);
    const result = await verifier.verifyChain(chain);
    assert.ok(result.summary.trustScore > 0);
    assert.ok(result.cryptographic?.passed,
      `crypto errors: ${result.cryptographic?.errors?.join(', ')}`);
    assert.ok(result.temporal?.passed);
  });

  it('verifyChain: trustScore is between 0 and 100', async () => {
    const chain  = await buildTestChain(3);
    const result = await verifier.verifyChain(chain);
    const s      = result.summary.trustScore;
    assert.ok(s >= 0 && s <= 100, `score out of range: ${s}`);
  });

  it('verifyChain: trustScore increases with cryptographic + physical + temporal passes', async () => {
    const chain  = await buildTestChain(3);
    const result = await verifier.verifyChain(chain);
    const s      = result.summary.trustScore;
    assert.ok(s >= 60, `expected score ≥60 for fully valid chain, got ${s}`);
  });

  it('physical verification: detects GPS teleportation (>400 m/s)', async () => {
    const chain = new MomentChain('tele-test');
    const m0    = await buildTestMoment({ seq: 0, prevId: null, location: { lat: 37.7749, lon: -122.4194, accuracy_m: 50, source: 'gps' } });
    const m1    = await buildTestMoment({ seq: 1, prevId: m0.id, location: { lat: 89.9, lon: 180.0, accuracy_m: 50, source: 'gps' }, timestamp: 1716422401000 });
    chain.moments.push(m0, m1);
    const result = await verifier.verifyChain(chain);
    assert.equal(result.physical?.passed, false);
    assert.ok(result.physical?.errors?.some(e => e.includes('m/s')));
  });

  it('physical verification: passes normal slow movement', async () => {
    const chain = new MomentChain('slow-test');
    const m0    = await buildTestMoment({ seq: 0, prevId: null, location: { lat: 37.7749, lon: -122.4194, accuracy_m: 20, source: 'gps' }, timestamp: 1716422400000 });
    const m1    = await buildTestMoment({ seq: 1, prevId: m0.id, location: { lat: 37.7750, lon: -122.4195, accuracy_m: 20, source: 'gps' }, timestamp: 1716422401000 });
    chain.moments.push(m0, m1);
    const result = await verifier.verifyChain(chain);
    assert.equal(result.physical?.passed, true);
  });

  it('temporal verification: detects backwards timestamp', async () => {
    const chain = new MomentChain('time-test');
    const m0    = await buildTestMoment({ seq: 0, prevId: null, timestamp: 1716422400000 });
    const m1    = await buildTestMoment({ seq: 1, prevId: m0.id, timestamp: 1716422399000 }); // 1s in the past
    chain.moments.push(m0, m1);
    const result = await verifier.verifyChain(chain);
    assert.equal(result.temporal?.passed, false);
    assert.ok(result.temporal?.errors?.some(e => e.includes('negative') || e.includes('backwards')));
  });

  it('temporal verification: passes strictly increasing timestamps', async () => {
    const chain  = await buildTestChain(4);
    const result = await verifier.verifyChain(chain);
    assert.equal(result.temporal?.passed, true);
  });

  it('temporal stats include startISO and endISO', async () => {
    const chain  = await buildTestChain(3);
    const result = await verifier.verifyChain(chain);
    assert.ok(result.temporal?.stats?.startISO);
    assert.ok(result.temporal?.stats?.endISO);
    assert.match(result.temporal.stats.startISO, /^\d{4}-\d{2}-\d{2}T/);
  });

  it('temporal stats include clock source counts', async () => {
    const chain  = await buildTestChain(3, { timeSource: 'system-clock' });
    const result = await verifier.verifyChain(chain);
    assert.equal(result.temporal?.stats?.clockSources?.system, 3);
    assert.equal(result.temporal?.stats?.clockSources?.atomic, 0);
  });

  it('trustLabel maps score to label correctly', () => {
    const v = new Verifier();
    assert.equal(v._trustLabel(95), 'SOVEREIGN');
    assert.equal(v._trustLabel(80), 'HIGH');
    assert.equal(v._trustLabel(60), 'MEDIUM');
    assert.equal(v._trustLabel(40), 'LOW');
    assert.equal(v._trustLabel(20), 'MINIMAL');
  });

  it('GPS grade reflects average accuracy', async () => {
    // High accuracy → A+ grade
    const chain = new MomentChain('gps-hi');
    const m0    = await buildTestMoment({ seq: 0, prevId: null,  location: { lat: 0, lon: 0, accuracy_m: 3, source: 'gps' } });
    const m1    = await buildTestMoment({ seq: 1, prevId: m0.id, location: { lat: 0, lon: 0, accuracy_m: 4, source: 'gps' }, timestamp: 1716422401000 });
    chain.moments.push(m0, m1);
    const result = await verifier.verifyChain(chain);
    assert.equal(result.physical?.stats?.gpsGrade, 'A+');
  });

  it('GPS grade D for poor accuracy', async () => {
    const chain = new MomentChain('gps-lo');
    const m0    = await buildTestMoment({ seq: 0, prevId: null,  location: { lat: 0, lon: 0, accuracy_m: 500, source: 'gps' } });
    const m1    = await buildTestMoment({ seq: 1, prevId: m0.id, location: { lat: 0, lon: 0, accuracy_m: 600, source: 'gps' }, timestamp: 1716422401000 });
    chain.moments.push(m0, m1);
    const result = await verifier.verifyChain(chain);
    assert.equal(result.physical?.stats?.gpsGrade, 'D');
  });

  it('summary includes momentCount and duration_s', async () => {
    const chain  = await buildTestChain(5);
    const result = await verifier.verifyChain(chain);
    assert.equal(result.summary.momentCount, 5);
    assert.ok(result.summary.duration_s !== undefined);
  });

  it('verifyOnChain passes when chainRoot matches', async () => {
    const chain   = await buildTestChain(3);
    const payload = await chain.getSubmissionPayload();
    const fakeOnChain = { chainRoot: payload.chainRoot, blockTimestamp: payload.startTime + 10000 };
    const result  = await verifier.verifyOnChain(chain, fakeOnChain);
    assert.equal(result.passed, true);
    assert.equal(result.chainRoot.match, true);
  });

  it('verifyOnChain fails when chainRoot does not match', async () => {
    const chain   = await buildTestChain(3);
    const fakeOnChain = { chainRoot: 'f'.repeat(64), blockTimestamp: Date.now() };
    const result  = await verifier.verifyOnChain(chain, fakeOnChain);
    assert.equal(result.passed, false);
    assert.equal(result.chainRoot.match, false);
  });
});

// ─── End-to-end pipeline ──────────────────────────────────────────────────────

describe('End-to-end: build chain → verify → Merkle root stable', () => {

  it('a 30-moment chain passes full verification', async () => {
    const chain  = await buildTestChain(SEGMENT_SIZE);
    const result = await verifier.verifyChain(chain);
    assert.equal(result.cryptographic.passed, true,
      `crypto errors: ${result.cryptographic.errors.join(', ')}`);
    assert.equal(result.temporal.passed, true);
    assert.ok(result.summary.trustScore >= 40);
  });

  it('chain root changes if any moment is modified', async () => {
    // Build two chains that differ only in moment 2's timestamp
    const SID = 'root-diff-test';
    const c1  = await buildTestChain(4, { sessionId: SID });
    const c2  = new MomentChain(SID);
    let prevId = null;
    for (let i = 0; i < 4; i++) {
      // moment index 2 has a different timestamp in c2
      const ts = 1716422400000 + i * 1000 + (i === 2 ? 5000 : 0);
      const m  = await buildTestMoment({ seq: i, prevId, sessionId: SID, timestamp: ts });
      prevId   = m.id;
      c2.moments.push(m);
    }
    const s1 = await c1._buildSummary();
    const s2 = await c2._buildSummary();
    assert.notEqual(s1.chainRoot, s2.chainRoot,
      'chain root must change when any moment content differs');
  });

  it('JSON serialization round-trips and verifies', async () => {
    const chain  = await buildTestChain(3);
    const json   = chain.toJSON();
    const chain2 = MomentChain.fromJSON(json);
    const result = await verifier.verifyChain(chain2);
    assert.equal(result.cryptographic.passed, true,
      `round-trip verification errors: ${result.cryptographic.errors.join(', ')}`);
  });
});
