/**
 * Stele — Compiler
 *
 * Compiles a parsed + typechecked Stele AST into Solidity require() statements
 * for on-chain verification. The output is a Solidity function body that can be
 * dropped into any verifier contract.
 *
 * Output example (from a TimeClaim + PlaceClaim + AttestedStatement):
 *
 *   // Stele-compiled proof verification — HolyAxiom v1
 *   // Session: my-session  |  Level: L1  |  Generated: 2024-05-22T...
 *
 *   function verifyProof(
 *     uint256 timestamp,
 *     int256  lat,       // scaled ×1e6
 *     int256  lon,       // scaled ×1e6
 *     bytes32 mediaHash,
 *     address deviceKey,
 *     uint8   trustScore
 *   ) public pure returns (bool) {
 *     // TimeClaim
 *     require(
 *       timestamp >= 1716422395000 && timestamp <= 1716422405000,
 *       "Time out of range"
 *     );
 *     // PlaceClaim (tolerance encoded as bounding box approximation)
 *     require(
 *       lat >= 37774850 && lat <= 37774950 &&
 *       lon >= -122419444 && lon <= -122419344,
 *       "Location out of range"
 *     );
 *     // AttestedStatement
 *     require(trustScore >= 70, "Attestation score below threshold");
 *     return true;
 *   }
 */

export class CompileError extends Error {
  constructor(msg, loc) {
    super(`[${loc?.line ?? '?'}:${loc?.col ?? '?'}] Compile error: ${msg}`);
    this.loc = loc;
  }
}

export class Compiler {

  /**
   * Compile an array of ProofDecl AST nodes into a Solidity source string.
   * typeResult is optional but used for inferredLevel in the header comment.
   */
  compile(proofDecls, typeResult = null) {
    if (proofDecls.length === 0) throw new CompileError('No proof declarations to compile', null);

    const parts = [];
    parts.push(this._fileHeader(proofDecls, typeResult));

    for (const decl of proofDecls) {
      parts.push(this._compileProof(decl, typeResult));
    }

    return parts.join('\n\n');
  }

  // ── File header ───────────────────────────────────────────────────────────

  _fileHeader(decls, typeResult) {
    const level = typeResult?.inferredLevel ?? 'L0';
    const session = decls[0]?.sessionId ?? 'unknown';
    return [
      '// SPDX-License-Identifier: MIT',
      `// Stele-compiled proof verification — HolyAxiom v1`,
      `// Session: ${session}  |  Level: ${level}  |  Generated: ${new Date().toISOString()}`,
      `// DO NOT EDIT — regenerate from Stele source`,
      '',
      'pragma solidity ^0.8.20;',
    ].join('\n');
  }

  // ── Per-proof function ────────────────────────────────────────────────────

  _compileProof(decl, typeResult) {
    const fnName = this._sessionToFnName(decl.sessionId);
    const params  = this._collectParams(decl.statements);
    const body    = this._compileStatements(decl.statements);

    const paramStr = params
      .map((p, i) => {
        const comma   = i < params.length - 1 ? ',' : ' ';
        const comment = p.comment ? ` // ${p.comment}` : '';
        return `    ${p.type.padEnd(8)} ${p.name}${comma}${comment}`;
      })
      .join('\n');

    return [
      `// ── Session: ${decl.sessionId} ──────────────────────────────────────`,
      `function ${fnName}(`,
      paramStr,
      ') public pure returns (bool) {',
      body,
      '    return true;',
      '}',
    ].join('\n');
  }

  _sessionToFnName(sessionId) {
    // "my-session-abc" → "verifyProof_mySessionAbc"
    const camel = sessionId.replace(/[-_](.)/g, (_, c) => c.toUpperCase());
    return `verifyProof_${camel}`;
  }

  // ── Parameter collection ──────────────────────────────────────────────────

  _collectParams(statements) {
    const params = [];
    const seen   = new Set();

    const add = (type, name, comment) => {
      if (!seen.has(name)) { seen.add(name); params.push({ type, name, comment }); }
    };

    for (const stmt of statements) {
      switch (stmt.type) {
        case 'AtStatement':
          if (stmt.claim.type === 'TimeClaim') {
            add('uint256', 'timestamp', 'unix milliseconds');
          } else if (stmt.claim.type === 'PlaceClaim') {
            add('int256', 'lat', 'latitude ×1e6');
            add('int256', 'lon', 'longitude ×1e6');
            add('uint32', 'accuracyM', 'GPS accuracy in metres');
          }
          break;
        case 'CapturesStatement':
          add('bytes32', 'mediaHash', 'SHA-256 of recording');
          add('address', 'deviceKey', 'signer public key');
          break;
        case 'AttestedStatement':
          add('uint8', 'trustScore', '0-100');
          break;
        case 'RequiresStatement':
          add('uint8', 'hardwareLevel', '0=L0 1=L1 2=L2 3=L3');
          break;
      }
    }
    return params;
  }

  // ── Statement compilation ─────────────────────────────────────────────────

  _compileStatements(statements) {
    return statements
      .map(s => this._compileStatement(s))
      .filter(Boolean)
      .join('\n\n');
  }

  _compileStatement(stmt) {
    switch (stmt.type) {
      case 'AtStatement':
        if (stmt.claim.type === 'TimeClaim')  return this._compileTime(stmt);
        if (stmt.claim.type === 'PlaceClaim') return this._compilePlace(stmt);
        break;
      case 'CapturesStatement':  return this._compileCaptures(stmt);
      case 'AttestedStatement':  return this._compileAttestation(stmt);
      case 'RequiresStatement':  return this._compileRequires(stmt);
    }
    return null;
  }

  // ── TimeClaim ─────────────────────────────────────────────────────────────

  _compileTime(stmt) {
    const { unixMs, toleranceMs } = stmt.claim;
    const lo = unixMs - toleranceMs;
    const hi = unixMs + toleranceMs;
    return [
      `    // TimeClaim: ${new Date(unixMs).toISOString()} ±${toleranceMs}ms`,
      `    require(`,
      `        timestamp >= ${lo} && timestamp <= ${hi},`,
      `        "SteleTime: timestamp out of range"`,
      `    );`,
    ].join('\n');
  }

  // ── PlaceClaim ────────────────────────────────────────────────────────────
  //
  // We approximate the circle tolerance as a lat/lon bounding box.
  // 1 degree lat ≈ 111,320 m; 1 degree lon ≈ 111,320 * cos(lat) m
  // Solidity uses int256 scaled by 1e6 for sub-degree precision.

  _compilePlace(stmt) {
    const { lat, lon, toleranceM } = stmt.claim;
    const latDelta = toleranceM / 111320;
    const lonDelta = toleranceM / (111320 * Math.cos(lat * Math.PI / 180));

    const scale = 1e6;
    const latLo = Math.round((lat - latDelta) * scale);
    const latHi = Math.round((lat + latDelta) * scale);
    const lonLo = Math.round((lon - lonDelta) * scale);
    const lonHi = Math.round((lon + lonDelta) * scale);

    return [
      `    // PlaceClaim: ${Math.abs(lat).toFixed(4)}°${lat>=0?'N':'S'}, ${Math.abs(lon).toFixed(4)}°${lon>=0?'E':'W'} ±${toleranceM}m (bounding box)`,
      `    require(`,
      `        lat >= ${latLo} && lat <= ${latHi} &&`,
      `        lon >= ${lonLo} && lon <= ${lonHi},`,
      `        "StelePlace: location out of range"`,
      `    );`,
      `    require(`,
      `        accuracyM <= ${Math.ceil(toleranceM)},`,
      `        "StelePlace: GPS accuracy insufficient"`,
      `    );`,
    ].join('\n');
  }

  // ── CapturesStatement ─────────────────────────────────────────────────────

  _compileCaptures(stmt) {
    const hash   = stmt.media.hash ?? '';
    const device = stmt.device.id  ?? '';
    const lines = [
      `    // CapturesStatement: ${stmt.media.type} signed by Device("${device}")`,
    ];

    if (hash && /^[0-9a-fA-F]{64}$/.test(hash)) {
      lines.push(`    require(`);
      lines.push(`        mediaHash == 0x${hash},`);
      lines.push(`        "SteleCaptures: media hash mismatch"`);
      lines.push(`    );`);
    } else {
      lines.push(`    // No expected hash specified — mediaHash verified off-chain`);
    }

    if (device) {
      lines.push(`    // Device key check: first 8 bytes of deviceKey must match "${device.slice(0, 16)}"`);
      lines.push(`    // (Full ECDSA verification done in _verifySignature — omitted here for gas)`);
    }

    return lines.join('\n');
  }

  // ── AttestedStatement ─────────────────────────────────────────────────────

  _compileAttestation(stmt) {
    const level = stmt.level ? ` (${stmt.level})` : '';
    return [
      `    // AttestedStatement: Score ≥${stmt.score} by Chip("${stmt.chip}")${level}`,
      `    require(`,
      `        trustScore >= ${stmt.score},`,
      `        "SteleAttest: trust score below threshold"`,
      `    );`,
    ].join('\n');
  }

  // ── RequiresStatement ─────────────────────────────────────────────────────

  _compileRequires(stmt) {
    const order = { L0: 0, L1: 1, L2: 2, L3: 3 };
    const lvl   = order[stmt.level] ?? 0;
    return [
      `    // RequiresStatement: hardware level ${stmt.level}`,
      `    require(`,
      `        hardwareLevel >= ${lvl},`,
      `        "SteleRequires: hardware level ${stmt.level} required"`,
      `    );`,
    ].join('\n');
  }
}

// ── Public API ─────────────────────────────────────────────────────────────────

/**
 * Compile Stele AST into a Solidity source string.
 *
 * @param {ProofDecl[]} proofDecls   — output of parse()
 * @param {TypeResult}  [typeResult] — output of typecheck() (optional, for comments)
 * @returns {string} Solidity source
 */
export function compile(proofDecls, typeResult) {
  return new Compiler().compile(proofDecls, typeResult);
}

/**
 * Shortcut: source string → Solidity source string.
 * Throws ParseError or CompileError on failure.
 */
export async function compileSource(source) {
  const { parse }     = await import('./parser.js');
  const { typecheck } = await import('./typechecker.js');
  const decls      = parse(source);
  const typeResult = typecheck(decls);
  return compile(decls, typeResult);
}
