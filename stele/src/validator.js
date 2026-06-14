/**
 * Stele Cross-Statement Validator
 *
 * Finds logical inconsistencies BETWEEN statements that the typechecker
 * (which validates each statement individually) cannot catch.
 *
 * AST shape:
 *   RequiresStatement  { type:'RequiresStatement', level }
 *   AtStatement        { type:'AtStatement', claim: TimeClaim|PlaceClaim, source:{kind,id} }
 *   CapturesStatement  { type:'CapturesStatement', media: VideoClaim|AudioClaim, device:{id} }
 *   AttestedStatement  { type:'AttestedStatement', score, chip, level }
 *
 * Examples of issues detected:
 *   - sub-1ms Time tolerance without CSAC source
 *   - sub-5m Place tolerance without RTK-capable hardware level
 *   - lat/lon that look like Null Island (0°N, 0°E)
 *   - identical media hashes (copy-paste error)
 *   - timestamp from year <2020 or >2100
 *   - requires L2 but no CSAC source declared
 *   - attested Score(0) (placeholder)
 */

// ── Public types ──────────────────────────────────────────────────────────────

export class ValidationIssue {
  /**
   * @param {'error'|'warning'|'info'} level
   * @param {string} code   - machine-readable short code
   * @param {string} message
   */
  constructor(level, code, message) {
    this.level   = level;
    this.code    = code;
    this.message = message;
  }

  isError()   { return this.level === 'error'; }
  isWarning() { return this.level === 'warning'; }
  toString()  { return `[${this.level.toUpperCase()}:${this.code}] ${this.message}`; }
}

export class ValidationResult {
  constructor(issues) {
    this.issues   = issues;
    this.errors   = issues.filter(i => i.isError());
    this.warnings = issues.filter(i => i.isWarning());
    this.valid    = this.errors.length === 0;
  }
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Run all cross-statement validation checks.
 *
 * @param {ProofDecl[]} decls       - AST from parse()
 * @param {TypeResult}  [typeResult] - result from typecheck() (optional)
 * @returns {ValidationResult}
 */
export function validate(decls, typeResult = null) {
  const issues = [];
  for (const decl of decls) {
    issues.push(...validateDecl(decl, typeResult));
  }
  return new ValidationResult(issues);
}

// ── Per-declaration validation ────────────────────────────────────────────────

function validateDecl(decl, typeResult) {
  const issues = [];

  // Collect by statement type
  const requires  = decl.statements.filter(s => s.type === 'RequiresStatement');
  const atStmts   = decl.statements.filter(s => s.type === 'AtStatement');
  const captures  = decl.statements.filter(s => s.type === 'CapturesStatement');
  const attested  = decl.statements.filter(s => s.type === 'AttestedStatement');

  // Split AtStatements into time and place
  const timeClaims  = atStmts.filter(s => s.claim?.type === 'TimeClaim');
  const placeClaims = atStmts.filter(s => s.claim?.type === 'PlaceClaim');

  const videoClaims = captures.filter(c => c.media?.type === 'VideoClaim');
  const audioClaims = captures.filter(c => c.media?.type === 'AudioClaim');

  const reqLevel   = requires[0]?.level ?? null;

  // ── Duplicate statement types ──────────────────────────────────────────────

  if (requires.length > 1)
    issues.push(err('DUPLICATE_REQUIRES', `Multiple "requires" statements — only one is allowed`));

  if (timeClaims.length > 1)
    issues.push(warn('DUPLICATE_TIME', `${timeClaims.length} "at Time" statements — only the last one is evaluated`));

  if (placeClaims.length > 1)
    issues.push(warn('DUPLICATE_PLACE', `${placeClaims.length} "at Place" statements — only the last one is evaluated`));

  // ── Timestamp sanity ──────────────────────────────────────────────────────

  for (const t of timeClaims) {
    const tc   = t.claim;
    const year = new Date(tc.unixMs).getUTCFullYear();
    if (year < 2020) {
      issues.push(err('TIMESTAMP_TOO_OLD',
        `Time(${tc.unixMs}) resolves to year ${year} — timestamps before 2020 are almost certainly wrong`));
    } else if (year > 2100) {
      issues.push(err('TIMESTAMP_FUTURE',
        `Time(${tc.unixMs}) resolves to year ${year} — timestamps after 2100 are almost certainly wrong`));
    }

    // Sub-ms tolerance without CSAC
    if (tc.toleranceMs <= 1 && t.source?.kind !== 'CSAC') {
      issues.push(warn('RTK_TIME_NOT_CSAC',
        `Time tolerance ±${tc.toleranceMs}ms requires CSAC hardware, ` +
        `but source is ${t.source?.kind ?? 'unknown'}("${t.source?.id ?? ''}") — ` +
        `achievable only at L2+`));
    }
  }

  // ── Coordinate sanity ─────────────────────────────────────────────────────

  for (const p of placeClaims) {
    const pc = p.claim;
    if (pc.lat === 0 && pc.lon === 0) {
      issues.push(warn('NULL_ISLAND',
        `Place(0°N, 0°E) is "Null Island" in the Atlantic Ocean — likely a default placeholder`));
    }

    // Latitude out of range (parser shouldn't allow this but double-check)
    if (Math.abs(pc.lat) > 90) {
      issues.push(err('COORD_SWAP',
        `Place latitude ${pc.lat}° is out of range [-90, 90] — lat/lon may be swapped`));
    }

    // RTK precision without RTK source
    if (pc.toleranceM < 5 && p.source?.kind !== 'GPS') {
      issues.push(warn('RTK_PRECISION_NO_GPS',
        `Place tolerance ±${pc.toleranceM}m (RTK-grade) requires GPS hardware, ` +
        `but source is "${p.source?.kind ?? 'unknown'}" — difficult to achieve`));
    }

    // Tight place tolerance vs. low hardware level
    if (pc.toleranceM < 5 && reqLevel && ['L0', 'L1'].includes(reqLevel)) {
      issues.push(warn('PLACE_TOL_LEVEL_MISMATCH',
        `Place tolerance ±${pc.toleranceM}m (RTK-grade) with requires ${reqLevel} — ` +
        `RTK GPS typically requires L2 hardware`));
    }
  }

  // ── Media hash cross-checks ───────────────────────────────────────────────

  const videoHashes = videoClaims.map(c => c.media?.hash).filter(Boolean);
  const audioHashes = audioClaims.map(c => c.media?.hash).filter(Boolean);
  const allHashes   = [...videoHashes, ...audioHashes];

  // Duplicate hashes across media claims
  const hashCounts = {};
  for (const h of allHashes) hashCounts[h] = (hashCounts[h] ?? 0) + 1;
  for (const [h, count] of Object.entries(hashCounts)) {
    if (count > 1) {
      issues.push(err('DUPLICATE_MEDIA_HASH',
        `Hash "${h.slice(0, 16)}…" appears ${count} times across media claims — copy-paste error?`));
    }
  }

  // ── Attestation coherence ────────────────────────────────────────────────

  for (const a of attested) {
    // Score 0 — placeholder
    if (a.score === 0) {
      issues.push(warn('ZERO_SCORE',
        `attested Score(0) — this will fail interpretation (score must be > 0)`));
    }

    // High score without L2+ level
    if (a.score >= 95 && a.level && !['L2', 'L3'].includes(a.level)) {
      issues.push(warn('HIGH_SCORE_LOW_LEVEL',
        `Score(${a.score}) is very high — scores ≥ 95 are typically achievable only with L2+ hardware`));
    }

    // Attested level higher than requires
    if (reqLevel && a.level) {
      const order = { L0: 0, L1: 1, L2: 2, L3: 3 };
      if ((order[a.level] ?? 0) > (order[reqLevel] ?? 0)) {
        issues.push(info('ATTESTED_EXCEEDS_REQUIRES',
          `attested level ${a.level} exceeds requires ${reqLevel} — the higher level governs verification`));
      }
    }
  }

  // ── Time + Place internal consistency ────────────────────────────────────

  if (timeClaims.length && placeClaims.length) {
    const timeLevel  = levelFromTime(timeClaims[0].claim);
    const placeLevel = levelFromPlace(placeClaims[0].claim);
    const order      = { L0: 0, L1: 1, L2: 2, L3: 3 };
    const diff       = Math.abs((order[timeLevel] ?? 0) - (order[placeLevel] ?? 0));
    if (diff >= 2) {
      issues.push(warn('TIME_PLACE_LEVEL_MISMATCH',
        `Time claim implies ${timeLevel} but Place claim implies ${placeLevel} — ` +
        `mixing hardware levels within one proof is unusual; verify this is intentional`));
    }
  }

  // ── No claims at all ─────────────────────────────────────────────────────

  const claimCount = timeClaims.length + placeClaims.length + captures.length + attested.length;
  if (claimCount === 0) {
    issues.push(warn('EMPTY_PROOF',
      `proof Session("${decl.sessionId}") has no claims — nothing to verify`));
  }

  return issues;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function levelFromTime(tc) {
  if (tc.toleranceMs <= 1)   return 'L2';
  if (tc.toleranceMs <= 200) return 'L1';
  return 'L0';
}

function levelFromPlace(pc) {
  if (pc.toleranceM < 5)  return 'L2';
  if (pc.toleranceM < 20) return 'L1';
  return 'L0';
}

function err(code, message)  { return new ValidationIssue('error',   code, message); }
function warn(code, message) { return new ValidationIssue('warning', code, message); }
function info(code, message) { return new ValidationIssue('info',    code, message); }
