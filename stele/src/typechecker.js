/**
 * Stele — Typechecker
 * Validates and type-checks a parsed Stele AST.
 * Returns TypeResult { valid, errors, warnings, inferredLevel }
 */

// eslint-disable-next-line no-shadow
export class TypeError extends Error {
  constructor(msg, loc = null) {
    super(msg);
    this.name = 'SteleTypeError';
    this.loc  = loc;
  }
}

class TypeWarning {
  constructor(msg) { this.msg = msg; }
  toString() { return `[warn] ${this.msg}`; }
}

export class TypeResult {
  constructor(errors, warnings, inferredLevel) {
    this.valid          = errors.length === 0;
    this.errors         = errors;
    this.warnings       = warnings;
    this.inferredLevel  = inferredLevel;
  }
}

// ─────────────────────────────────────────────────────────────────────────────

const LEVEL_ORDER = { L0: 0, L1: 1, L2: 2, L3: 3 };

function maxLevel(a, b) {
  return LEVEL_ORDER[a] >= LEVEL_ORDER[b] ? a : b;
}

const VALID_TIME_SOURCES  = new Set(['Clock', 'GPS', 'CSAC', 'NTP']);
const VALID_PLACE_SOURCES = new Set(['GPS', 'IMU', 'Network']);

export class TypeChecker {

  check(decls) {
    const errors   = [];
    const warnings = [];
    let   inferred = 'L0';

    for (const decl of decls) {
      for (const stmt of decl.statements) {
        const [stmtInferred, stmtErrors, stmtWarnings] = this._checkStatement(stmt);
        errors.push(...stmtErrors);
        warnings.push(...stmtWarnings);
        inferred = maxLevel(inferred, stmtInferred);
      }

      // Validate requires vs inferred (check after we know inferred for this decl)
      let localInferred = 'L0';
      for (const stmt of decl.statements) {
        const [si] = this._checkStatement(stmt);
        localInferred = maxLevel(localInferred, si);
      }
      for (const stmt of decl.statements) {
        if (stmt.type === 'RequiresStatement') {
          if (LEVEL_ORDER[stmt.level] > LEVEL_ORDER[localInferred]) {
            errors.push(new TypeError(
              `'requires ${stmt.level}' cannot be satisfied — inferred level is ${localInferred}`
            ));
          }
        }
      }
    }

    return new TypeResult(errors, warnings, inferred);
  }

  _checkStatement(stmt) {
    const errors   = [];
    const warnings = [];
    let   level    = 'L0';

    switch (stmt.type) {
      case 'AtStatement':
        return this._checkAt(stmt);

      case 'CapturesStatement':
        return this._checkCaptures(stmt);

      case 'AttestedStatement':
        return this._checkAttested(stmt);

      case 'RequiresStatement':
        // Validation against inferred level is done at the decl level
        return ['L0', [], []];

      default:
        return [level, errors, warnings];
    }
  }

  _checkAt(stmt) {
    const errors   = [];
    const warnings = [];
    let   level    = 'L0';
    const { claim, source } = stmt;

    if (claim.type === 'TimeClaim') {
      if (!VALID_TIME_SOURCES.has(source.kind)) {
        errors.push(new TypeError(`Invalid time source '${source.kind}' — must be a valid time source (Clock, GPS, CSAC, NTP)`));
      } else {
        const tol = claim.toleranceMs;
        if (tol <= 1) {
          if (source.kind === 'CSAC') {
            level = maxLevel(level, 'L2');
          } else if (source.kind === 'Clock') {
            level = maxLevel(level, 'L1');
          } else {
            // NTP, GPS with sub-ms claim → error
            errors.push(new TypeError(`Sub-ms time tolerance requires CSAC hardware — '${source.kind}' cannot provide this accuracy`));
          }
        } else if (tol <= 100) {
          level = maxLevel(level, 'L1');
        }
        // > 100ms → L0, no bump
      }
    } else if (claim.type === 'PlaceClaim') {
      if (!VALID_PLACE_SOURCES.has(source.kind)) {
        errors.push(new TypeError(`Invalid place source '${source.kind}' — requires GPS source (GPS, IMU, Network)`));
      } else {
        const tol = claim.toleranceM;
        if (tol < 5) {
          level = maxLevel(level, 'L2');
          warnings.push(new TypeWarning(`RTK precision claimed (< 5m) — ensure RTK-capable GPS hardware`));
        } else if (tol < 20) {
          level = maxLevel(level, 'L1');
        }
        // ≥ 20m → L0
      }

      // Coordinate sanity checks
      if (Math.abs(claim.lat) > 90) {
        errors.push(new TypeError(`Invalid latitude ${claim.lat} — must be in range [-90, 90]`));
      }
      if (Math.abs(claim.lon) > 180) {
        errors.push(new TypeError(`Invalid longitude ${claim.lon} — must be in range [-180, 180]`));
      }
    }

    return [level, errors, warnings];
  }

  _checkCaptures(stmt) {
    const errors   = [];
    const warnings = [];
    let   level    = 'L0';
    const { media, device } = stmt;

    // Hash validation (must be 64 hex chars if present)
    if (media.hash !== null && media.hash !== undefined) {
      if (!/^[0-9a-fA-F]{64}$/.test(media.hash)) {
        errors.push(new TypeError(`Media hash must be exactly 64 hex characters`));
      }
    }

    // Device ID validation
    if (!device.id || device.id.length < 4) {
      errors.push(new TypeError(`Device ID '${device.id}' is too short — must be at least 4 characters`));
    }

    // ha-chip- prefix → L1
    if (device.id && device.id.startsWith('ha-chip-')) {
      level = maxLevel(level, 'L1');
    }

    return [level, errors, warnings];
  }

  _checkAttested(stmt) {
    const errors   = [];
    const warnings = [];
    let   level    = 'L0';
    const { score } = stmt;

    if (score < 0 || score > 100) {
      errors.push(new TypeError(`Attestation score must be 0-100, got ${score}`));
    } else if (score < 30) {
      warnings.push(new TypeWarning(`Low attestation score (${score}) — proof may not be accepted`));
    }

    if (stmt.level) {
      level = maxLevel(level, stmt.level);
    }

    return [level, errors, warnings];
  }
}

// ─────────────────────────────────────────────────────────────────────────────

export function typecheck(decls) {
  return new TypeChecker().check(decls);
}
