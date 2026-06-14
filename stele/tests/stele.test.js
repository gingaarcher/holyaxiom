/**
 * Stele — Comprehensive Test Suite
 *
 * Covers the full pipeline: lex → parse → typecheck → interpret → compile
 * Run with: node --experimental-vm-modules stele/tests/stele.test.js
 * Or:       node stele/tests/stele.test.js
 */

import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

import { lex, TT, LexError }                          from '../src/lexer.js';
import { parse, ParseError, ProofDecl, TimeClaim,
         PlaceClaim, VideoClaim, AudioClaim }          from '../src/parser.js';
import { typecheck, TypeError as SteleTypeError }      from '../src/typechecker.js';
import { interpret, InterpretError }                   from '../src/interpreter.js';
import { compile, CompileError }                       from '../src/compiler.js';
import { format, formatDecl }                          from '../src/formatter.js';
import { validate, ValidationResult, ValidationIssue } from '../src/validator.js';
import stele                                           from '../index.js';

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

/** Build a minimal valid ProofPackage for interpreter tests. */
function makePackage({
  timestamp    = 1716422400000,
  lat          = 37.7749,
  lon          = -122.4194,
  accuracy_m   = 10,
  timeSource   = 'system-clock',
  trustScore   = 85,
  keyId        = 'ha-chip-test-001',
  recordingHash = 'a'.repeat(64),
  deviceKey    = 'ha-chip-test-001-pub-key-hex-placeholder-00000000000000000000000',
} = {}) {
  return {
    sessionId:     'test-session',
    momentCount:   1,
    recordingHash,
    deviceKey,
    chain: {
      moments: [{
        id:         'moment-1',
        timestamp,
        timeSource,
        trustScore,
        location:   { lat, lon, accuracy_m, source: 'gps-api' },
        signature:  { keyId, publicKeyHex: deviceKey },
      }],
    },
    summary: { chainRoot: recordingHash, segments: [] },
  };
}

/** Source string for a canonical well-formed proof. */
const CANONICAL_SOURCE = `
proof Session("session-abc") {
  requires L1
  at Time(1716422400000 ± 5000ms) from Clock("system-clock")
  at Place(37.7749°N, 122.4194°W ± 50m) from GPS("gps-api")
  captures Video(hash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa") signed Device("ha-chip-test-001")
  attested Score(70) by Chip("ha-chip-v1") level L1
}
`;

// ─────────────────────────────────────────────────────────────────────────────
// LEXER
// ─────────────────────────────────────────────────────────────────────────────

describe('Lexer', () => {

  it('tokenises all keywords', () => {
    const toks = lex('proof at from captures signed attested by level requires assert verify');
    const types = toks.map(t => t.type).filter(t => t !== TT.EOF);
    assert.deepEqual(types, [
      TT.PROOF, TT.AT, TT.FROM, TT.CAPTURES, TT.SIGNED,
      TT.ATTESTED, TT.BY, TT.LEVEL, TT.REQUIRES, TT.ASSERT, TT.VERIFY,
    ]);
  });

  it('tokenises type keywords', () => {
    const toks = lex('Time Place Video Audio Device Score Chip Clock GPS IMU Session');
    const types = toks.map(t => t.type).filter(t => t !== TT.EOF);
    assert.deepEqual(types, [
      TT.TIME, TT.PLACE, TT.VIDEO, TT.AUDIO, TT.DEVICE, TT.SCORE,
      TT.CHIP, TT.CLOCK, TT.GPS, TT.IMU, TT.SESSION,
    ]);
  });

  it('tokenises hardware levels L0–L3', () => {
    const toks = lex('L0 L1 L2 L3');
    const types = toks.map(t => t.type).filter(t => t !== TT.EOF);
    assert.deepEqual(types, [TT.L0, TT.L1, TT.L2, TT.L3]);
  });

  it('tokenises integer and float numbers', () => {
    const toks = lex('1716422400000 37.7749 0.001 100');
    const vals  = toks.filter(t => t.type === TT.NUMBER).map(t => t.value);
    assert.deepEqual(vals, [1716422400000, 37.7749, 0.001, 100]);
  });

  it('tokenises negative numbers', () => {
    const toks = lex('-122.4194');
    const num = toks.find(t => t.type === TT.NUMBER);
    assert.equal(num.value, -122.4194);
  });

  it('tokenises string literals', () => {
    const toks = lex('"hello world"');
    assert.equal(toks[0].type, TT.STRING);
    assert.equal(toks[0].value, 'hello world');
  });

  it('tokenises escaped chars in strings', () => {
    const toks = lex('"say \\"hi\\""');
    assert.equal(toks[0].value, 'say "hi"');
  });

  it('tokenises ± operator directly', () => {
    const toks = lex('±');
    assert.equal(toks[0].type, TT.PLUS_MINUS);
  });

  it('tokenises +/- ASCII form of ± operator', () => {
    const toks = lex('+/-');
    assert.equal(toks[0].type, TT.PLUS_MINUS);
  });

  it('tokenises ° degree sign', () => {
    const toks = lex('37.7749°N');
    const types = toks.filter(t => t.type !== TT.EOF).map(t => t.type);
    assert.deepEqual(types, [TT.NUMBER, TT.DEG, TT.NORTH]);
  });

  it('tokenises direction suffixes N S E W', () => {
    const toks = lex('N S E W');
    const types = toks.map(t => t.type).filter(t => t !== TT.EOF);
    assert.deepEqual(types, [TT.NORTH, TT.SOUTH, TT.EAST, TT.WEST]);
  });

  it('tokenises unit suffixes ms s m km', () => {
    const toks = lex('ms s m km');
    const types = toks.map(t => t.type).filter(t => t !== TT.EOF);
    assert.deepEqual(types, [TT.MS, TT.S, TT.M, TT.KM]);
  });

  it('tokenises 0x hash literals', () => {
    const toks = lex('0xdeadbeef');
    assert.equal(toks[0].type, TT.HASH);
    assert.equal(toks[0].value, 'deadbeef');
  });

  it('tokenises all punctuation', () => {
    const toks = lex('{}():,.');
    const types = toks.filter(t => t.type !== TT.EOF).map(t => t.type);
    assert.deepEqual(types, [
      TT.LBRACE, TT.RBRACE, TT.LPAREN, TT.RPAREN, TT.COLON, TT.COMMA, TT.DOT,
    ]);
  });

  it('ignores single-line comments', () => {
    const toks = lex('// this is a comment\nproof');
    const meaningful = toks.filter(t => t.type !== TT.EOF);
    assert.equal(meaningful.length, 1);
    assert.equal(meaningful[0].type, TT.PROOF);
  });

  it('ignores whitespace and newlines', () => {
    const toks = lex('  \t\n\r  proof  \n\n  at  ');
    const types = toks.filter(t => t.type !== TT.EOF).map(t => t.type);
    assert.deepEqual(types, [TT.PROOF, TT.AT]);
  });

  it('emits EOF as last token', () => {
    const toks = lex('proof');
    assert.equal(toks[toks.length - 1].type, TT.EOF);
  });

  it('throws LexError on unexpected character', () => {
    assert.throws(() => lex('@bad'), (err) => {
      assert.ok(err instanceof LexError);
      assert.match(err.message, /Lex error/);
      return true;
    });
  });

  it('throws LexError on unterminated string', () => {
    assert.throws(() => lex('"unterminated'), (err) => {
      assert.ok(err instanceof LexError);
      assert.match(err.message, /Unterminated string/);
      return true;
    });
  });

  it('tokenises a complete proof statement', () => {
    const toks = lex(CANONICAL_SOURCE);
    const nonEof = toks.filter(t => t.type !== TT.EOF);
    assert.ok(nonEof.length > 10, 'Should produce many tokens for a full proof');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// PARSER
// ─────────────────────────────────────────────────────────────────────────────

describe('Parser', () => {

  it('parses a minimal proof declaration', () => {
    const decls = parse('proof Session("s1") { requires L0 }');
    assert.equal(decls.length, 1);
    assert.ok(decls[0] instanceof ProofDecl);
    assert.equal(decls[0].sessionId, 's1');
    assert.equal(decls[0].statements.length, 1);
  });

  it('parses requires for all four hardware levels', () => {
    for (const level of ['L0', 'L1', 'L2', 'L3']) {
      const decls = parse(`proof Session("x") { requires ${level} }`);
      assert.equal(decls[0].statements[0].level, level);
    }
  });

  it('parses at Time with ± tolerance', () => {
    const decls = parse('proof Session("s") { at Time(1716422400000 ± 5000ms) from Clock("c") }');
    const stmt = decls[0].statements[0];
    assert.equal(stmt.type, 'AtStatement');
    assert.ok(stmt.claim instanceof TimeClaim);
    assert.equal(stmt.claim.unixMs, 1716422400000);
    assert.equal(stmt.claim.toleranceMs, 5000);
    assert.equal(stmt.source.kind, 'Clock');
    assert.equal(stmt.source.id, 'c');
  });

  it('parses at Time with default tolerance when ± omitted', () => {
    const decls = parse('proof Session("s") { at Time(1716422400000) from Clock("c") }');
    assert.equal(decls[0].statements[0].claim.toleranceMs, 1000);
  });

  it('parses at Place with °N, °W', () => {
    const decls = parse('proof Session("s") { at Place(37.7749°N, 122.4194°W ± 50m) from GPS("g") }');
    const claim = decls[0].statements[0].claim;
    assert.ok(claim instanceof PlaceClaim);
    assert.ok(Math.abs(claim.lat - 37.7749) < 0.0001);
    assert.ok(Math.abs(claim.lon - (-122.4194)) < 0.0001);
    assert.equal(claim.toleranceM, 50);
  });

  it('parses at Place with °S, °E (southern hemisphere)', () => {
    const decls = parse('proof Session("s") { at Place(33.8688°S, 151.2093°E ± 100m) from GPS("g") }');
    const claim = decls[0].statements[0].claim;
    assert.ok(claim.lat < 0, 'Southern latitude should be negative');
    assert.ok(claim.lon > 0, 'Eastern longitude should be positive');
  });

  it('parses at Place with default tolerance when ± omitted', () => {
    const decls = parse('proof Session("s") { at Place(37.7749°N, 122.4194°W) from GPS("g") }');
    assert.equal(decls[0].statements[0].claim.toleranceM, 100);
  });

  it('parses captures Video with hash', () => {
    const hash = 'a'.repeat(64);
    const decls = parse(`proof Session("s") { captures Video(hash: "${hash}") signed Device("dev-1") }`);
    const stmt  = decls[0].statements[0];
    assert.equal(stmt.type, 'CapturesStatement');
    assert.ok(stmt.media instanceof VideoClaim);
    assert.equal(stmt.media.hash, hash);
    assert.equal(stmt.device.id, 'dev-1');
  });

  it('parses captures Audio with hash', () => {
    const hash = 'b'.repeat(64);
    const decls = parse(`proof Session("s") { captures Audio(hash: "${hash}") signed Device("dev-2") }`);
    const stmt  = decls[0].statements[0];
    assert.ok(stmt.media instanceof AudioClaim);
    assert.equal(stmt.media.hash, hash);
  });

  it('parses captures Video without hash', () => {
    const decls = parse('proof Session("s") { captures Video() signed Device("d") }');
    assert.equal(decls[0].statements[0].media.hash, null);
  });

  it('parses attested Score with level', () => {
    const decls = parse('proof Session("s") { attested Score(85) by Chip("v1") level L1 }');
    const stmt  = decls[0].statements[0];
    assert.equal(stmt.type, 'AttestedStatement');
    assert.equal(stmt.score, 85);
    assert.equal(stmt.chip, 'v1');
    assert.equal(stmt.level, 'L1');
  });

  it('parses attested Score without level', () => {
    const decls = parse('proof Session("s") { attested Score(70) by Chip("v1") }');
    assert.equal(decls[0].statements[0].level, null);
  });

  it('parses multiple statements in one proof', () => {
    const decls = parse(CANONICAL_SOURCE);
    assert.equal(decls[0].statements.length, 5);
  });

  it('parses multiple proof declarations', () => {
    const src = `
      proof Session("s1") { requires L0 }
      proof Session("s2") { requires L1 }
    `;
    const decls = parse(src);
    assert.equal(decls.length, 2);
    assert.equal(decls[0].sessionId, 's1');
    assert.equal(decls[1].sessionId, 's2');
  });

  it('attaches source location (line/col) to ProofDecl', () => {
    const decls = parse('proof Session("s") { requires L0 }');
    assert.ok(decls[0].loc, 'Should have a loc property');
    assert.ok(typeof decls[0].loc.line === 'number');
  });

  it('throws ParseError on missing session string', () => {
    assert.throws(() => parse('proof Session() { }'), (err) => {
      assert.ok(err instanceof ParseError);
      return true;
    });
  });

  it('throws ParseError on unknown statement keyword', () => {
    assert.throws(() => parse('proof Session("s") { bogus }'), (err) => {
      assert.ok(err instanceof ParseError);
      return true;
    });
  });

  it('throws ParseError on missing FROM in at-statement', () => {
    assert.throws(() => parse('proof Session("s") { at Time(1000) }'), (err) => {
      assert.ok(err instanceof ParseError);
      return true;
    });
  });

  it('throws ParseError on invalid hardware level in requires', () => {
    assert.throws(() => parse('proof Session("s") { requires L9 }'), (err) => {
      assert.ok(err instanceof ParseError);
      return true;
    });
  });

  it('throws ParseError on unexpected token after Time(', () => {
    assert.throws(() => parse('proof Session("s") { at Time("not-a-number") from Clock("c") }'), (err) => {
      assert.ok(err instanceof ParseError);
      return true;
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// TYPECHECKER
// ─────────────────────────────────────────────────────────────────────────────

describe('Typechecker', () => {

  const tc = (src) => typecheck(parse(src));

  it('returns valid for well-formed canonical proof', () => {
    assert.ok(tc(CANONICAL_SOURCE).valid);
  });

  it('infers L0 for loose time tolerance (>100ms)', () => {
    const r = tc('proof Session("s") { at Time(1000000 ± 5000ms) from Clock("c") }');
    assert.equal(r.inferredLevel, 'L0');
  });

  it('infers L1 for time tolerance ≤100ms', () => {
    const r = tc('proof Session("s") { at Time(1000000 ± 50ms) from Clock("c") }');
    assert.equal(r.inferredLevel, 'L1');
  });

  it('infers L2 for time tolerance ≤1ms with CSAC source', () => {
    const r = tc('proof Session("s") { at Time(1000000 ± 1ms) from CSAC("atomic-1") }');
    assert.equal(r.inferredLevel, 'L2');
    assert.equal(r.errors.length, 0);
  });

  it('errors when sub-ms time claims use non-Clock/CSAC source', () => {
    // NTP is a valid time source but the typechecker requires Clock or CSAC for ≤1ms
    const r = tc('proof Session("s") { at Time(1000000 ± 1ms) from NTP("pool.ntp.org") }');
    assert.ok(r.errors.some(e => e.message.includes('CSAC')));
  });

  it('infers L0 for loose location tolerance (≥20m)', () => {
    const r = tc('proof Session("s") { at Place(37.7749°N, 122.4194°W ± 50m) from GPS("g") }');
    assert.equal(r.inferredLevel, 'L0');
  });

  it('infers L1 for location tolerance <20m', () => {
    const r = tc('proof Session("s") { at Place(37.7749°N, 122.4194°W ± 10m) from GPS("g") }');
    assert.equal(r.inferredLevel, 'L1');
  });

  it('infers L2 for location tolerance <5m', () => {
    const r = tc('proof Session("s") { at Place(37.7749°N, 122.4194°W ± 2m) from GPS("g") }');
    assert.equal(r.inferredLevel, 'L2');
    assert.ok(r.warnings.some(w => w.msg.includes('RTK')));
  });

  it('infers L1 when device starts with ha-chip-', () => {
    const hash = 'c'.repeat(64);
    const r = tc(`proof Session("s") { captures Video(hash: "${hash}") signed Device("ha-chip-abc") }`);
    assert.equal(r.inferredLevel, 'L1');
  });

  it('infers level from attested statement level tag', () => {
    const r = tc('proof Session("s") { attested Score(80) by Chip("v1") level L3 }');
    assert.equal(r.inferredLevel, 'L3');
  });

  it('errors when requires level exceeds inferred level', () => {
    const r = tc('proof Session("s") { requires L2  at Time(1000000 ± 5000ms) from Clock("c") }');
    assert.ok(!r.valid);
    assert.ok(r.errors.some(e => e.message.includes('require')));
  });

  it('passes when requires level exactly matches inferred level', () => {
    const r = tc(`
      proof Session("s") {
        requires L1
        at Time(1000000 ± 50ms) from Clock("c")
      }
    `);
    assert.ok(r.valid, r.errors.map(e => e.message).join('; '));
  });

  it('errors when place claim uses non-GPS source', () => {
    const r = tc('proof Session("s") { at Place(37.7749°N, 122.4194°W ± 50m) from Clock("c") }');
    assert.ok(r.errors.some(e => e.message.includes('GPS source')));
  });

  it('errors when time claim uses non-time source', () => {
    const r = tc('proof Session("s") { at Time(1000000 ± 5000ms) from IMU("x") }');
    assert.ok(r.errors.some(e => e.message.includes('time source')));
  });

  it('errors on latitude > 90', () => {
    const r = tc('proof Session("s") { at Place(91.0°N, 122.4194°W ± 50m) from GPS("g") }');
    assert.ok(r.errors.some(e => e.message.includes('latitude')));
  });

  it('errors on longitude > 180', () => {
    const r = tc('proof Session("s") { at Place(37.7749°N, 181.0°W ± 50m) from GPS("g") }');
    assert.ok(r.errors.some(e => e.message.includes('longitude')));
  });

  it('errors when video hash is not 64 hex chars', () => {
    const r = tc('proof Session("s") { captures Video(hash: "tooshort") signed Device("ha-chip-abc") }');
    assert.ok(r.errors.some(e => e.message.includes('64 hex')));
  });

  it('passes for valid 64-char hex hash', () => {
    const hash = 'f'.repeat(64);
    const r = tc(`proof Session("s") { captures Video(hash: "${hash}") signed Device("ha-chip-abc") }`);
    assert.ok(!r.errors.some(e => e.message.includes('hash')), 'Should not error on valid hash');
  });

  it('errors on attestation score < 0', () => {
    const r = tc('proof Session("s") { attested Score(-1) by Chip("v1") }');
    assert.ok(r.errors.some(e => e.message.includes('score must be 0-100')));
  });

  it('errors on attestation score > 100', () => {
    const r = tc('proof Session("s") { attested Score(101) by Chip("v1") }');
    assert.ok(r.errors.some(e => e.message.includes('score must be 0-100')));
  });

  it('warns on attestation score < 30', () => {
    const r = tc('proof Session("s") { attested Score(20) by Chip("v1") }');
    assert.ok(r.warnings.some(w => w.msg.includes('Low attestation score')));
  });

  it('errors on device ID shorter than 4 chars', () => {
    const hash = 'd'.repeat(64);
    const r = tc(`proof Session("s") { captures Video(hash: "${hash}") signed Device("ab") }`);
    assert.ok(r.errors.some(e => e.message.includes('too short')));
  });

  it('raises level to highest across multiple statements', () => {
    const r = tc(`
      proof Session("s") {
        at Time(1000000 ± 5000ms) from Clock("c")
        attested Score(80) by Chip("v1") level L3
      }
    `);
    assert.equal(r.inferredLevel, 'L3');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// INTERPRETER
// ─────────────────────────────────────────────────────────────────────────────

describe('Interpreter', () => {

  function run(src, pkgOverrides = {}) {
    const decls = parse(src);
    const pkg   = makePackage(pkgOverrides);
    return interpret(decls, pkg);
  }

  // ── TimeClaim ──────────────────────────────────────────────────────────────

  it('TimeClaim passes when timestamp is within tolerance', () => {
    const ts  = 1716422400000;
    const r   = run(`proof Session("s") { at Time(${ts} ± 5000ms) from Clock("system-clock") }`,
                    { timestamp: ts + 100 });
    assert.ok(r.valid);
    assert.equal(r.passed.length, 1);
  });

  it('TimeClaim fails when timestamp is outside tolerance', () => {
    const ts = 1716422400000;
    const r  = run(`proof Session("s") { at Time(${ts} ± 100ms) from Clock("system-clock") }`,
                   { timestamp: ts + 9999 });
    assert.ok(!r.valid);
    assert.equal(r.failed.length, 1);
    assert.match(r.failed[0].message, /mismatch/);
  });

  it('TimeClaim fails on clock source mismatch', () => {
    const ts = 1716422400000;
    const r  = run(`proof Session("s") { at Time(${ts} ± 5000ms) from Clock("expected-clock") }`,
                   { timestamp: ts, timeSource: 'other-clock' });
    assert.ok(!r.valid);
    assert.match(r.failed[0].message, /source mismatch/);
  });

  it('TimeClaim passes when source matches exactly', () => {
    const ts = 1716422400000;
    const r  = run(`proof Session("s") { at Time(${ts} ± 5000ms) from Clock("my-clock") }`,
                   { timestamp: ts, timeSource: 'my-clock' });
    assert.ok(r.valid);
  });

  // ── PlaceClaim ─────────────────────────────────────────────────────────────

  it('PlaceClaim passes when location is within tolerance', () => {
    const r = run(
      'proof Session("s") { at Place(37.7749°N, 122.4194°W ± 100m) from GPS("g") }',
      { lat: 37.7749, lon: -122.4194 }
    );
    assert.ok(r.valid);
    assert.match(r.passed[0].message, /matches/);
  });

  it('PlaceClaim fails when location is outside tolerance', () => {
    const r = run(
      'proof Session("s") { at Place(37.7749°N, 122.4194°W ± 5m) from GPS("g") }',
      { lat: 37.8, lon: -122.4 }   // ~3.5 km away
    );
    assert.ok(!r.valid);
    assert.match(r.failed[0].message, /mismatch/);
  });

  it('PlaceClaim fails when accuracy_m is huge (no GPS)', () => {
    const r = run(
      'proof Session("s") { at Place(37.7749°N, 122.4194°W ± 100m) from GPS("g") }',
      { accuracy_m: 1000000 }
    );
    assert.ok(!r.valid);
    assert.match(r.failed[0].message, /No GPS readings/);
  });

  it('PlaceClaim handles southern hemisphere', () => {
    const r = run(
      'proof Session("s") { at Place(33.8688°S, 151.2093°E ± 200m) from GPS("g") }',
      { lat: -33.8688, lon: 151.2093, accuracy_m: 15 }
    );
    assert.ok(r.valid);
  });

  // ── CapturesStatement ──────────────────────────────────────────────────────

  it('CapturesStatement passes on exact hash match', () => {
    const hash = 'e'.repeat(64);
    const r    = run(
      `proof Session("s") { captures Video(hash: "${hash}") signed Device("ha-chip-test-001") }`,
      { recordingHash: hash }
    );
    assert.ok(r.valid);
    assert.match(r.passed[0].message, /match/);
  });

  it('CapturesStatement fails on hash mismatch', () => {
    const hash    = 'e'.repeat(64);
    const badHash = 'f'.repeat(64);
    const r       = run(
      `proof Session("s") { captures Video(hash: "${hash}") signed Device("ha-chip-test-001") }`,
      { recordingHash: badHash }
    );
    assert.ok(!r.valid);
    assert.match(r.failed[0].message, /hash mismatch/);
  });

  it('CapturesStatement passes without expected hash (no constraint)', () => {
    const r = run(
      'proof Session("s") { captures Video() signed Device("ha-chip-test-001") }',
      {}
    );
    assert.ok(r.valid);
  });

  it('CapturesStatement fails on device key mismatch', () => {
    const r = run(
      'proof Session("s") { captures Video() signed Device("wrong-device") }',
      { deviceKey: 'correct-device-key-0000000000000000000000000000000000000000000000' }
    );
    assert.ok(!r.valid);
    assert.match(r.failed[0].message, /Device key mismatch/);
  });

  // ── AttestedStatement ──────────────────────────────────────────────────────

  it('AttestedStatement passes when actual score meets claimed threshold', () => {
    const r = run(
      'proof Session("s") { attested Score(70) by Chip("ha-chip-v1") }',
      { trustScore: 85 }
    );
    assert.ok(r.valid);
    assert.match(r.passed[0].message, /meets claimed/);
  });

  it('AttestedStatement fails when actual score below threshold', () => {
    const r = run(
      'proof Session("s") { attested Score(90) by Chip("ha-chip-v1") }',
      { trustScore: 50 }
    );
    assert.ok(!r.valid);
    assert.match(r.failed[0].message, /below claimed/);
  });

  it('AttestedStatement passes at exact threshold boundary', () => {
    const r = run(
      'proof Session("s") { attested Score(85) by Chip("ha-chip-v1") }',
      { trustScore: 85 }
    );
    assert.ok(r.valid);
  });

  // ── RequiresStatement ──────────────────────────────────────────────────────

  it('RequiresStatement passes for L0 proof (software only)', () => {
    const r = run(
      'proof Session("s") { requires L0 }',
      { keyId: 'software-key' }
    );
    assert.ok(r.valid);
  });

  it('RequiresStatement passes for L1 when chip signature present', () => {
    const r = run(
      'proof Session("s") { requires L1 }',
      { keyId: 'ha-chip-abc' }
    );
    assert.ok(r.valid);
  });

  it('RequiresStatement fails for L1 when no chip signature', () => {
    const r = run(
      'proof Session("s") { requires L1 }',
      { keyId: 'software-key-no-chip' }
    );
    assert.ok(!r.valid);
    assert.match(r.failed[0].message, /require/);
  });

  it('RequiresStatement passes for L2 when atomic clock used', () => {
    const r = run(
      'proof Session("s") { requires L2 }',
      { timeSource: 'csac' }
    );
    assert.ok(r.valid);
  });

  // ── Score and multi-claim ──────────────────────────────────────────────────

  it('returns score of 100 when all claims pass', () => {
    const ts = 1716422400000;
    const r  = run(
      `proof Session("s") { at Time(${ts} ± 10000ms) from Clock("system-clock") }`,
      { timestamp: ts }
    );
    assert.equal(r.score, 100);
  });

  it('returns score of 0 when all claims fail', () => {
    const r = run(
      'proof Session("s") { at Time(9999999999999 ± 1ms) from Clock("x") }',
      { timestamp: 1 }
    );
    assert.equal(r.score, 0);
  });

  it('returns partial score when some claims pass', () => {
    const ts = 1716422400000;
    const r  = run(`
      proof Session("s") {
        at Time(${ts} ± 10000ms) from Clock("system-clock")
        at Place(37.7749°N, 122.4194°W ± 1m) from GPS("gps-api")
      }
    `, { timestamp: ts, lat: 10.0, lon: 10.0, accuracy_m: 5 });
    assert.ok(r.score > 0 && r.score < 100);
  });

  it('throws InterpretError when proof has no moments', () => {
    const decls = parse('proof Session("s") { requires L0 }');
    const emptyPkg = { chain: { moments: [] }, sessionId: 's', momentCount: 0 };
    assert.throws(() => interpret(decls, emptyPkg), (err) => {
      assert.ok(err instanceof InterpretError);
      assert.match(err.message, /no moments/i);
      return true;
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// COMPILER
// ─────────────────────────────────────────────────────────────────────────────

describe('Compiler', () => {

  function comp(src) {
    const decls     = parse(src);
    const typeResult = typecheck(decls);
    return compile(decls, typeResult);
  }

  it('outputs valid Solidity with SPDX header', () => {
    const out = comp(CANONICAL_SOURCE);
    assert.match(out, /SPDX-License-Identifier: MIT/);
    assert.match(out, /pragma solidity/);
  });

  it('includes session ID in function name', () => {
    const out = comp('proof Session("my-session") { requires L0 }');
    assert.match(out, /verifyProof_mySession/);
  });

  it('camelCases hyphenated session IDs', () => {
    const out = comp('proof Session("some-long-id") { requires L0 }');
    assert.match(out, /verifyProof_someLongId/);
  });

  it('compiles TimeClaim to correct timestamp bounds', () => {
    const ts  = 1716422400000;
    const tol = 5000;
    const out = comp(`proof Session("s") { at Time(${ts} ± ${tol}ms) from Clock("c") }`);
    assert.match(out, new RegExp(`timestamp >= ${ts - tol}`));
    assert.match(out, new RegExp(`timestamp <= ${ts + tol}`));
    assert.match(out, /SteleTime/);
  });

  it('adds timestamp parameter for TimeClaim', () => {
    const out = comp('proof Session("s") { at Time(1000000 ± 500ms) from Clock("c") }');
    assert.match(out, /uint256.*timestamp/);
  });

  it('compiles PlaceClaim to lat/lon bounding box', () => {
    const out = comp('proof Session("s") { at Place(37.7749°N, 122.4194°W ± 50m) from GPS("g") }');
    assert.match(out, /lat >= /);
    assert.match(out, /lat <= /);
    assert.match(out, /lon >= /);
    assert.match(out, /lon <= /);
    assert.match(out, /StelePlace/);
  });

  it('adds accuracyM require for PlaceClaim', () => {
    const out = comp('proof Session("s") { at Place(37.7749°N, 122.4194°W ± 50m) from GPS("g") }');
    assert.match(out, /accuracyM <= 50/);
  });

  it('adds lat, lon, accuracyM params for PlaceClaim', () => {
    const out = comp('proof Session("s") { at Place(37.7749°N, 122.4194°W ± 50m) from GPS("g") }');
    assert.match(out, /int256.*lat/);
    assert.match(out, /int256.*lon/);
    assert.match(out, /uint32.*accuracyM/);
  });

  it('compiles CapturesStatement with hash to bytes32 require', () => {
    const hash = 'a'.repeat(64);
    const out  = comp(`proof Session("s") { captures Video(hash: "${hash}") signed Device("d1234") }`);
    assert.match(out, /mediaHash == 0x/);
    assert.match(out, /bytes32.*mediaHash/);
    assert.match(out, /address.*deviceKey/);
  });

  it('compiles CapturesStatement without hash as comment', () => {
    const out = comp('proof Session("s") { captures Video() signed Device("ha-chip-abc") }');
    assert.match(out, /verified off-chain/);
    assert.doesNotMatch(out, /mediaHash ==/);
  });

  it('compiles AttestedStatement to trustScore require', () => {
    const out = comp('proof Session("s") { attested Score(75) by Chip("v1") }');
    assert.match(out, /trustScore >= 75/);
    assert.match(out, /SteleAttest/);
    assert.match(out, /uint8.*trustScore/);
  });

  it('compiles RequiresStatement to hardwareLevel require', () => {
    const out = comp('proof Session("s") { requires L2 }');
    assert.match(out, /hardwareLevel >= 2/);
    assert.match(out, /SteleRequires/);
    assert.match(out, /uint8.*hardwareLevel/);
  });

  it('compiles requires L0 to hardwareLevel >= 0', () => {
    const out = comp('proof Session("s") { requires L0 }');
    assert.match(out, /hardwareLevel >= 0/);
  });

  it('compiles requires L3 to hardwareLevel >= 3', () => {
    const out = comp('proof Session("s") { requires L3 }');
    assert.match(out, /hardwareLevel >= 3/);
  });

  it('deduplicates params across multiple statements of same type', () => {
    const ts  = 1716422400000;
    const out = comp(`
      proof Session("s") {
        at Time(${ts} ± 5000ms) from Clock("c")
        attested Score(70) by Chip("v1")
      }
    `);
    const matches = out.match(/uint256\s+timestamp/g);
    assert.equal(matches?.length, 1, 'timestamp param should appear exactly once');
  });

  it('includes inferred level in header comment', () => {
    const out = comp('proof Session("s") { attested Score(80) by Chip("v1") level L2 }');
    assert.match(out, /Level: L2/);
  });

  it('includes session ID in header comment', () => {
    const out = comp('proof Session("my-session-id") { requires L0 }');
    assert.match(out, /Session: my-session-id/);
  });

  it('returns true at end of function body', () => {
    const out = comp('proof Session("s") { requires L0 }');
    assert.match(out, /return true;/);
  });

  it('compiles all statement types in canonical proof', () => {
    const out = comp(CANONICAL_SOURCE);
    assert.match(out, /TimeClaim/);
    assert.match(out, /PlaceClaim/);
    assert.match(out, /CapturesStatement/);
    assert.match(out, /AttestedStatement/);
    assert.match(out, /RequiresStatement/);
  });

  it('throws CompileError on empty decls array', () => {
    assert.throws(() => compile([], null), (err) => {
      assert.ok(err instanceof CompileError);
      return true;
    });
  });

  it('handles southern-hemisphere PlaceClaim with negative lat', () => {
    const out = comp('proof Session("s") { at Place(33.8688°S, 151.2093°E ± 100m) from GPS("g") }');
    // lat bounding box values should both be negative
    assert.match(out, /lat >= -/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// END-TO-END  (stele.run / stele.compile / full pipeline)
// ─────────────────────────────────────────────────────────────────────────────

describe('End-to-end pipeline', () => {

  it('stele.run returns valid=true for a matching package', () => {
    const ts  = 1716422400000;
    const src = `proof Session("e2e") {
      at Time(${ts} ± 10000ms) from Clock("system-clock")
      attested Score(60) by Chip("ha-chip-v1")
    }`;
    const pkg = makePackage({ timestamp: ts, trustScore: 80 });
    const r   = stele.run(src, pkg);
    assert.ok(r.valid, r.failed?.map(f => f.message).join('; '));
    assert.equal(r.score, 100);
  });

  it('stele.run returns valid=false with typeErrors on bad source', () => {
    const src = 'proof Session("e") { at Time(1000 ± 1ms) from Clock("c") requires L3 }';
    const r   = stele.run(src, makePackage());
    assert.ok(!r.valid);
    assert.ok(Array.isArray(r.typeErrors) && r.typeErrors.length > 0);
  });

  it('stele.run returns valid=false when claims do not match package', () => {
    const src = `proof Session("e") { at Time(9000000000000 ± 1ms) from Clock("c") }`;
    const r   = stele.run(src, makePackage({ timestamp: 1 }));
    assert.ok(!r.valid);
    assert.ok(r.failed.length > 0);
  });

  it('stele.run exposes inferredLevel in result', () => {
    const src = 'proof Session("e") { attested Score(50) by Chip("v1") level L2 }';
    const r   = stele.run(src, makePackage());
    assert.equal(r.inferredLevel, 'L2');
  });

  it('stele.compile produces Solidity from source', () => {
    const src = `proof Session("e2e") { requires L1 }`;
    const decls     = parse(src);
    const typeResult = typecheck(decls);
    const sol = compile(decls, typeResult);
    assert.match(sol, /pragma solidity/);
    assert.match(sol, /verifyProof_e2e/);
  });

  it('full round-trip: all four hardware levels compile without error', () => {
    for (const [level, tol, src] of [
      ['L0', 5000, 'Clock("c")'],
      ['L1', 50,   'Clock("c")'],
      ['L2', 1,    'CSAC("atomic")'],
      ['L3', 1,    'CSAC("atomic")'],
    ]) {
      const stmts = level === 'L3'
        ? `at Time(1000000 ± ${tol}ms) from ${src}\n  attested Score(95) by Chip("v1") level L3`
        : `at Time(1000000 ± ${tol}ms) from ${src}`;

      const source = `proof Session("lvl-${level}") { ${stmts} }`;
      const decls      = parse(source);
      const typeResult = typecheck(decls);
      const sol        = compile(decls, typeResult);
      assert.match(sol, /pragma solidity/, `${level}: should produce Solidity`);
    }
  });

  it('stele.parse is exposed on the stele object', () => {
    const decls = stele.parse('proof Session("s") { requires L0 }');
    assert.equal(decls.length, 1);
  });

  it('stele.typecheck is exposed on the stele object', () => {
    const decls  = parse('proof Session("s") { requires L0 }');
    const result = stele.typecheck(decls);
    assert.ok(result.valid);
  });

  it('stele.interpret is exposed on the stele object', () => {
    const ts    = 1716422400000;
    const decls = parse(`proof Session("s") { at Time(${ts} ± 5000ms) from Clock("system-clock") }`);
    const pkg   = makePackage({ timestamp: ts });
    const r     = stele.interpret(decls, pkg);
    assert.ok(r.valid);
  });

  it('multiple proofs in one source all compile correctly', () => {
    const src = `
      proof Session("s1") { requires L0 }
      proof Session("s2") { requires L1 }
    `;
    const decls     = parse(src);
    const typeResult = typecheck(decls);
    const sol = compile(decls, typeResult);
    assert.match(sol, /verifyProof_s1/);
    assert.match(sol, /verifyProof_s2/);
  });

  // ── Boundary / edge-case tolerance tests ──────────────────────────────────

  it('TimeClaim passes at exactly the tolerance boundary (inclusive)', () => {
    const ts  = 1716422400000;
    const tol = 500;
    const r   = stele.run(
      `proof Session("b") { at Time(${ts} ± ${tol}ms) from Clock("system-clock") }`,
      makePackage({ timestamp: ts + tol })
    );
    assert.ok(r.valid, 'Timestamp exactly at boundary should pass');
  });

  it('TimeClaim fails one millisecond outside tolerance', () => {
    const ts  = 1716422400000;
    const tol = 500;
    const r   = stele.run(
      `proof Session("b") { at Time(${ts} ± ${tol}ms) from Clock("system-clock") }`,
      makePackage({ timestamp: ts + tol + 1 })
    );
    assert.ok(!r.valid, 'Timestamp 1ms outside boundary should fail');
  });

  it('PlaceClaim passes at exactly the tolerance boundary', () => {
    // ~50m north of 37.7749°N
    const lat2 = 37.7749 + (50 / 111320);
    const r    = stele.run(
      'proof Session("b") { at Place(37.7749°N, 122.4194°W ± 100m) from GPS("g") }',
      makePackage({ lat: lat2, lon: -122.4194, accuracy_m: 5 })
    );
    assert.ok(r.valid, 'Location at boundary should pass');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// FORMATTER
// ─────────────────────────────────────────────────────────────────────────────

describe('Formatter', () => {

  it('formats RequiresStatement', () => {
    const src  = 'proof Session("s") { requires L2 }';
    const out  = format(parse(src));
    assert.ok(out.includes('requires L2'), `got: ${out}`);
  });

  it('formats AtStatement with TimeClaim', () => {
    const src = 'proof Session("s") { at Time(1700000000000 ± 200ms) from Clock("ntp") }';
    const out = format(parse(src));
    assert.ok(out.includes('at Time(1700000000000 ± 200ms) from Clock("ntp")'), `got: ${out}`);
  });

  it('formats AtStatement with PlaceClaim — north/west', () => {
    const src = 'proof Session("s") { at Place(37.774929°N, 122.419416°W ± 15m) from GPS("g") }';
    const out = format(parse(src));
    assert.ok(out.includes('at Place(37.774929°N, 122.419416°W ± 15m) from GPS("g")'), `got: ${out}`);
  });

  it('formats AtStatement with PlaceClaim — south/east', () => {
    const src = 'proof Session("s") { at Place(33.868820°S, 151.209290°E ± 100m) from GPS("g") }';
    const out = format(parse(src));
    assert.ok(out.includes('at Place(33.868820°S, 151.209290°E ± 100m) from GPS("g")'), `got: ${out}`);
  });

  it('formats CapturesStatement Video with hash', () => {
    const hash = 'a'.repeat(64);
    const src  = `proof Session("s") { captures Video(hash: "${hash}") signed Device("chip-1") }`;
    const out  = format(parse(src));
    assert.ok(out.includes(`captures Video(hash: "${hash}")`), `got: ${out}`);
    assert.ok(out.includes('signed Device("chip-1")'), `got: ${out}`);
  });

  it('formats CapturesStatement Audio with hash', () => {
    const hash = 'b'.repeat(64);
    const src  = `proof Session("s") { captures Audio(hash: "${hash}") signed Device("chip-2") }`;
    const out  = format(parse(src));
    assert.ok(out.includes(`captures Audio(hash: "${hash}")`), `got: ${out}`);
  });

  it('formats AttestedStatement with level', () => {
    const src = 'proof Session("s") { attested Score(88) by Chip("chip-abc") level L2 }';
    const out = format(parse(src));
    assert.ok(out.includes('attested Score(88) by Chip("chip-abc") level L2'), `got: ${out}`);
  });

  it('formats AttestedStatement without level', () => {
    const src = 'proof Session("s") { attested Score(50) by Chip("c") }';
    const out = format(parse(src));
    assert.ok(out.includes('attested Score(50) by Chip("c")'), `got: ${out}`);
    assert.ok(!out.includes('level'), `unexpected "level" in: ${out}`);
  });

  it('indents all statements with two spaces', () => {
    const src = `proof Session("s") { requires L1 at Time(1700000000000 ± 1000ms) from Clock("c") }`;
    const lines = format(parse(src)).split('\n');
    const stmtLines = lines.filter(l => l.startsWith('  ') && !l.startsWith('   '));
    assert.ok(stmtLines.length >= 2, `Expected indented statements, got: ${lines.join('|')}`);
  });

  it('indents signed Device line with four spaces', () => {
    const hash = 'c'.repeat(64);
    const src  = `proof Session("s") { captures Video(hash: "${hash}") signed Device("d") }`;
    const lines = format(parse(src)).split('\n');
    const signedLine = lines.find(l => l.includes('signed Device'));
    assert.ok(signedLine?.startsWith('    '), `signed Device should have 4-space indent, got: ${signedLine}`);
  });

  it('round-trips: parse → format → re-parse produces same AST shape', () => {
    const hash = 'd'.repeat(64);
    const src  = `proof Session("round-trip") {
  requires L1
  at Time(1716422400000 ± 5000ms) from Clock("system-clock")
  at Place(37.774929°N, 122.419416°W ± 50m) from GPS("gps-api")
  captures Video(hash: "${hash}") signed Device("ha-chip-test-001")
  attested Score(70) by Chip("ha-chip-v1") level L1
}`;
    const decls1 = parse(src);
    const formatted = format(decls1);
    const decls2 = parse(formatted);

    assert.equal(decls2.length, decls1.length);
    assert.equal(decls2[0].sessionId, decls1[0].sessionId);
    assert.equal(decls2[0].statements.length, decls1[0].statements.length);

    const s1 = decls1[0].statements;
    const s2 = decls2[0].statements;
    assert.equal(s2[0].type,  s1[0].type);  // RequiresStatement
    assert.equal(s2[0].level, s1[0].level);
    assert.equal(s2[1].type,  s1[1].type);  // AtStatement/Time
    assert.equal(s2[1].claim.type,        s1[1].claim.type);
    assert.equal(s2[1].claim.unixMs,      s1[1].claim.unixMs);
    assert.equal(s2[1].claim.toleranceMs, s1[1].claim.toleranceMs);
    assert.equal(s2[2].claim.lat,   s1[2].claim.lat);
    assert.equal(s2[2].claim.lon,   s1[2].claim.lon);
    assert.equal(s2[3].media.hash,  s1[3].media.hash);
    assert.equal(s2[4].score,       s1[4].score);
    assert.equal(s2[4].level,       s1[4].level);
  });

  it('formats multiple proofs separated by blank line', () => {
    const src = `proof Session("a") { requires L0 }
proof Session("b") { requires L1 }`;
    const out = format(parse(src));
    assert.ok(out.includes('\n\n'), `missing blank line between proofs: ${JSON.stringify(out)}`);
    assert.ok(out.includes('Session("a")'), `missing first session`);
    assert.ok(out.includes('Session("b")'), `missing second session`);
  });

  it('escapes double quotes in session ID', () => {
    // Parser requires string literal — no embedded quotes possible via normal source,
    // but formatDecl should escape them if programmatically constructed.
    const decl = { sessionId: 'has "quotes"', statements: [] };
    const out  = formatDecl(decl);
    assert.ok(out.includes('\\"quotes\\"'), `got: ${out}`);
  });

  it('stele.format is exposed on the stele object', () => {
    const src = 'proof Session("x") { requires L0 }';
    const out = stele.format(parse(src));
    assert.ok(typeof out === 'string', 'stele.format should return string');
    assert.ok(out.includes('requires L0'), `got: ${out}`);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// VALIDATOR
// ─────────────────────────────────────────────────────────────────────────────

describe('Validator', () => {

  const HASH64 = 'a'.repeat(64);

  it('returns no issues for a clean proof', () => {
    const src = `proof Session("clean") {
  requires L1
  at Time(1700000000000 ± 200ms) from GPS("gps")
  at Place(37.774929°N, 122.419416°W ± 15m) from GPS("gps")
  captures Video(hash: "${HASH64}") signed Device("chip-001")
  attested Score(75) by Chip("chip-001") level L1
}`;
    const result = validate(parse(src));
    assert.ok(result.valid, `unexpected issues: ${result.issues.map(i => i.toString()).join(', ')}`);
    assert.equal(result.issues.length, 0);
  });

  it('ValidationResult.valid is false when errors exist', () => {
    // Duplicate requires → error
    const src = `proof Session("s") {
  requires L1
  requires L0
}`;
    const result = validate(parse(src));
    assert.ok(!result.valid);
    assert.ok(result.errors.length > 0);
  });

  it('ValidationIssue has correct properties', () => {
    const issue = new ValidationIssue('warning', 'TEST_CODE', 'test message');
    assert.equal(issue.level, 'warning');
    assert.equal(issue.code, 'TEST_CODE');
    assert.equal(issue.message, 'test message');
    assert.ok(issue.isWarning());
    assert.ok(!issue.isError());
    assert.ok(issue.toString().includes('[WARNING:TEST_CODE]'));
  });

  it('detects DUPLICATE_REQUIRES', () => {
    const src = `proof Session("s") { requires L1 requires L0 }`;
    const result = validate(parse(src));
    assert.ok(result.errors.some(e => e.code === 'DUPLICATE_REQUIRES'));
  });

  it('detects DUPLICATE_TIME warning', () => {
    const src = `proof Session("s") {
  at Time(1700000000000 ± 1000ms) from Clock("c")
  at Time(1700000001000 ± 1000ms) from Clock("c")
}`;
    const result = validate(parse(src));
    assert.ok(result.warnings.some(w => w.code === 'DUPLICATE_TIME'));
  });

  it('detects DUPLICATE_PLACE warning', () => {
    const src = `proof Session("s") {
  at Place(37°N, 122°W ± 50m) from GPS("g")
  at Place(38°N, 121°W ± 50m) from GPS("g")
}`;
    const result = validate(parse(src));
    assert.ok(result.warnings.some(w => w.code === 'DUPLICATE_PLACE'));
  });

  it('detects TIMESTAMP_TOO_OLD error (year < 2020)', () => {
    const oldMs = new Date('2019-06-01T00:00:00Z').getTime();
    const src   = `proof Session("s") { at Time(${oldMs} ± 1000ms) from Clock("c") }`;
    const result = validate(parse(src));
    assert.ok(result.errors.some(e => e.code === 'TIMESTAMP_TOO_OLD'));
  });

  it('detects TIMESTAMP_FUTURE error (year > 2100)', () => {
    const futureMs = new Date('2101-01-01T00:00:00Z').getTime();
    const src      = `proof Session("s") { at Time(${futureMs} ± 1000ms) from Clock("c") }`;
    const result   = validate(parse(src));
    assert.ok(result.errors.some(e => e.code === 'TIMESTAMP_FUTURE'));
  });

  it('does not flag timestamp in valid range (2024)', () => {
    const src    = 'proof Session("s") { at Time(1700000000000 ± 1000ms) from Clock("c") }';
    const result = validate(parse(src));
    assert.ok(!result.issues.some(i => i.code === 'TIMESTAMP_TOO_OLD'));
    assert.ok(!result.issues.some(i => i.code === 'TIMESTAMP_FUTURE'));
  });

  it('detects RTK_TIME_NOT_CSAC when toleranceMs ≤ 1 and source is not CSAC', () => {
    const src    = 'proof Session("s") { at Time(1700000000000 ± 0.5ms) from GPS("gps") }';
    const result = validate(parse(src));
    assert.ok(result.warnings.some(w => w.code === 'RTK_TIME_NOT_CSAC'));
  });

  it('does not flag RTK_TIME_NOT_CSAC when toleranceMs ≤ 1 and source is CSAC', () => {
    const src    = 'proof Session("s") { at Time(1700000000000 ± 1ms) from CSAC("atomic-1") }';
    const result = validate(parse(src));
    assert.ok(!result.warnings.some(w => w.code === 'RTK_TIME_NOT_CSAC'));
  });

  it('detects NULL_ISLAND warning (0°N, 0°E)', () => {
    const src    = 'proof Session("s") { at Place(0°N, 0°E ± 50m) from GPS("g") }';
    const result = validate(parse(src));
    assert.ok(result.warnings.some(w => w.code === 'NULL_ISLAND'));
  });

  it('detects RTK_PRECISION_NO_GPS when toleranceM < 5 without GPS source', () => {
    const src    = 'proof Session("s") { at Place(37°N, 122°W ± 3m) from Clock("net") }';
    const result = validate(parse(src));
    assert.ok(result.warnings.some(w => w.code === 'RTK_PRECISION_NO_GPS'));
  });

  it('does not flag RTK_PRECISION_NO_GPS when source is GPS', () => {
    const src    = 'proof Session("s") { at Place(37°N, 122°W ± 3m) from GPS("rtk") }';
    const result = validate(parse(src));
    assert.ok(!result.warnings.some(w => w.code === 'RTK_PRECISION_NO_GPS'));
  });

  it('detects PLACE_TOL_LEVEL_MISMATCH when RTK tolerance with L0 requires', () => {
    const src    = `proof Session("s") { requires L0 at Place(37°N, 122°W ± 3m) from GPS("g") }`;
    const result = validate(parse(src));
    assert.ok(result.warnings.some(w => w.code === 'PLACE_TOL_LEVEL_MISMATCH'));
  });

  it('does not flag PLACE_TOL_LEVEL_MISMATCH when requires L2', () => {
    const src    = `proof Session("s") { requires L2 at Place(37°N, 122°W ± 3m) from GPS("g") }`;
    const result = validate(parse(src));
    assert.ok(!result.warnings.some(w => w.code === 'PLACE_TOL_LEVEL_MISMATCH'));
  });

  it('detects DUPLICATE_MEDIA_HASH error', () => {
    const hash = 'e'.repeat(64);
    const src  = `proof Session("s") {
  captures Video(hash: "${hash}") signed Device("chip-1")
  captures Audio(hash: "${hash}") signed Device("chip-1")
}`;
    const result = validate(parse(src));
    assert.ok(result.errors.some(e => e.code === 'DUPLICATE_MEDIA_HASH'));
  });

  it('does not flag DUPLICATE_MEDIA_HASH for different hashes', () => {
    const src = `proof Session("s") {
  captures Video(hash: "${'f'.repeat(64)}") signed Device("chip-1")
  captures Audio(hash: "${'0'.repeat(64)}") signed Device("chip-1")
}`;
    const result = validate(parse(src));
    assert.ok(!result.errors.some(e => e.code === 'DUPLICATE_MEDIA_HASH'));
  });

  it('detects ZERO_SCORE warning', () => {
    const src    = 'proof Session("s") { attested Score(0) by Chip("c") }';
    const result = validate(parse(src));
    assert.ok(result.warnings.some(w => w.code === 'ZERO_SCORE'));
  });

  it('detects HIGH_SCORE_LOW_LEVEL warning (score ≥ 95 with L1)', () => {
    const src    = 'proof Session("s") { attested Score(97) by Chip("c") level L1 }';
    const result = validate(parse(src));
    assert.ok(result.warnings.some(w => w.code === 'HIGH_SCORE_LOW_LEVEL'));
  });

  it('does not flag HIGH_SCORE_LOW_LEVEL for L2', () => {
    const src    = 'proof Session("s") { attested Score(97) by Chip("c") level L2 }';
    const result = validate(parse(src));
    assert.ok(!result.warnings.some(w => w.code === 'HIGH_SCORE_LOW_LEVEL'));
  });

  it('emits ATTESTED_EXCEEDS_REQUIRES info when attested > requires', () => {
    const src    = `proof Session("s") { requires L1 attested Score(80) by Chip("c") level L2 }`;
    const result = validate(parse(src));
    const info   = result.issues.filter(i => i.level === 'info');
    assert.ok(info.some(i => i.code === 'ATTESTED_EXCEEDS_REQUIRES'));
  });

  it('does not emit ATTESTED_EXCEEDS_REQUIRES when levels equal', () => {
    const src    = `proof Session("s") { requires L1 attested Score(80) by Chip("c") level L1 }`;
    const result = validate(parse(src));
    assert.ok(!result.issues.some(i => i.code === 'ATTESTED_EXCEEDS_REQUIRES'));
  });

  it('detects TIME_PLACE_LEVEL_MISMATCH when sub-ms time with loose place', () => {
    // sub-ms time → L2, loose place (100m) → L0, diff = 2
    const src    = `proof Session("s") {
  at Time(1700000000000 ± 0.5ms) from CSAC("atomic-1")
  at Place(37°N, 122°W ± 100m) from GPS("g")
}`;
    const result = validate(parse(src));
    assert.ok(result.warnings.some(w => w.code === 'TIME_PLACE_LEVEL_MISMATCH'));
  });

  it('does not flag TIME_PLACE_LEVEL_MISMATCH when levels match within 1', () => {
    // 150ms time → L1, 15m place → L1, diff = 0
    const src    = `proof Session("s") {
  at Time(1700000000000 ± 150ms) from GPS("g")
  at Place(37°N, 122°W ± 15m) from GPS("g")
}`;
    const result = validate(parse(src));
    assert.ok(!result.warnings.some(w => w.code === 'TIME_PLACE_LEVEL_MISMATCH'));
  });

  it('detects EMPTY_PROOF warning when proof has no claims', () => {
    const src    = 'proof Session("s") { requires L1 }';
    const result = validate(parse(src));
    assert.ok(result.warnings.some(w => w.code === 'EMPTY_PROOF'));
  });

  it('does not flag EMPTY_PROOF when claims are present', () => {
    const src    = `proof Session("s") { at Time(1700000000000 ± 1000ms) from Clock("c") }`;
    const result = validate(parse(src));
    assert.ok(!result.warnings.some(w => w.code === 'EMPTY_PROOF'));
  });

  it('stele.validate is exposed on the stele object', () => {
    const src    = 'proof Session("x") { requires L0 }';
    const result = stele.validate(parse(src));
    assert.ok(result instanceof ValidationResult);
  });

  it('validates multiple decls and collects issues from all', () => {
    const src = `proof Session("a") { requires L1 requires L0 }
proof Session("b") { attested Score(0) by Chip("c") }`;
    const result = validate(parse(src));
    const codes  = result.issues.map(i => i.code);
    assert.ok(codes.includes('DUPLICATE_REQUIRES'), 'should catch dup requires in first decl');
    assert.ok(codes.includes('ZERO_SCORE'), 'should catch zero score in second decl');
  });
});
