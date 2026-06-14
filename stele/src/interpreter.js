/**
 * Stele — Interpreter
 *
 * Evaluates a parsed + typechecked Stele AST against a real ProofPackage.
 * Returns: { valid, passed, failed, warnings, score }
 */

export class InterpretError extends Error {
  constructor(msg) { super(`Interpret error: ${msg}`); }
}

export class ClaimResult {
  constructor(claim, passed, actual, expected, message) {
    this.claim    = claim;
    this.passed   = passed;
    this.actual   = actual;
    this.expected = expected;
    this.message  = message;
  }
}

export class Interpreter {

  evaluate(proofDecls, proofPackage) {
    const allResults = [];
    const warnings   = [];

    for (const decl of proofDecls) {
      const results = this._evalProof(decl, proofPackage);
      allResults.push(...results);
    }

    const passed = allResults.filter(r => r.passed);
    const failed = allResults.filter(r => !r.passed);

    return {
      valid:    failed.length === 0,
      passed,
      failed,
      warnings,
      score:    allResults.length > 0 ? Math.round(passed.length / allResults.length * 100) : 0,
    };
  }

  _evalProof(decl, pkg) {
    const results = [];
    const moments = pkg.chain?.moments ?? [];
    if (moments.length === 0) {
      throw new InterpretError('ProofPackage has no moments — cannot evaluate claims');
    }

    const firstMoment = moments[0];
    const lastMoment  = moments[moments.length - 1];

    for (const stmt of decl.statements) {
      switch (stmt.type) {
        case 'AtStatement': {
          if (stmt.claim.type === 'TimeClaim')  results.push(this._checkTime(stmt, firstMoment, lastMoment));
          else if (stmt.claim.type === 'PlaceClaim') results.push(this._checkPlace(stmt, moments));
          break;
        }
        case 'CapturesStatement':  results.push(this._checkCaptures(stmt, pkg));    break;
        case 'AttestedStatement':  results.push(this._checkAttestation(stmt, moments)); break;
        case 'RequiresStatement':  results.push(this._checkRequires(stmt, moments));    break;
      }
    }

    return results;
  }

  // ── Time ─────────────────────────────────────────────────────────────────────

  _checkTime(stmt, firstMoment) {
    const { unixMs, toleranceMs } = stmt.claim;
    const actualTs = firstMoment.timestamp;
    const delta    = Math.abs(actualTs - unixMs);
    const passed   = delta <= toleranceMs;

    const expectedSrc = stmt.source.id;
    const actualSrc   = firstMoment.timeSource;
    const srcMatch    = !expectedSrc || actualSrc === expectedSrc;

    return new ClaimResult(
      'TimeClaim', passed && srcMatch,
      { timestamp: actualTs, source: actualSrc },
      { timestamp: unixMs, tolerance: toleranceMs, source: expectedSrc },
      passed && srcMatch
        ? `✓ Time matches: proof at ${new Date(actualTs).toISOString()} (within ±${toleranceMs}ms)`
        : !passed
          ? `✗ Time mismatch: proof is ${delta}ms away from claimed ${new Date(unixMs).toISOString()} (tolerance ±${toleranceMs}ms)`
          : `✗ Clock source mismatch: expected '${expectedSrc}', got '${actualSrc}'`
    );
  }

  // ── Place ─────────────────────────────────────────────────────────────────────

  _checkPlace(stmt, moments) {
    const { lat, lon, toleranceM } = stmt.claim;
    let minDist = Infinity, closestMoment = null;

    for (const m of moments) {
      if (!m.location || m.location.accuracy_m > 999000) continue;
      const dist = haversineMeters({ lat, lon }, m.location);
      if (dist < minDist) { minDist = dist; closestMoment = m; }
    }

    if (!closestMoment) {
      return new ClaimResult('PlaceClaim', false,
        { dist: null }, { lat, lon, toleranceM },
        '✗ No GPS readings found in proof chain'
      );
    }

    const passed = minDist <= toleranceM;
    return new ClaimResult(
      'PlaceClaim', passed,
      { lat: closestMoment.location.lat, lon: closestMoment.location.lon, dist: minDist },
      { lat, lon, toleranceM },
      passed
        ? `✓ Location matches: ${minDist.toFixed(1)}m from claimed point (within ±${toleranceM}m)`
        : `✗ Location mismatch: closest reading is ${minDist.toFixed(1)}m away (tolerance ±${toleranceM}m)`
    );
  }

  // ── Captures ──────────────────────────────────────────────────────────────────

  _checkCaptures(stmt, pkg) {
    const expectedHash   = stmt.media.hash;
    const expectedDevice = stmt.device.id;
    const actualHash     = pkg.recordingHash ?? pkg.summary?.chainRoot;
    const actualDevice   = pkg.deviceKey ?? pkg.chain?.moments?.[0]?.signature?.publicKeyHex;

    const hashMatch   = !expectedHash   || actualHash?.includes(expectedHash) || expectedHash === actualHash;
    const deviceMatch = !expectedDevice || actualDevice?.includes(expectedDevice) || actualDevice?.startsWith(expectedDevice);

    return new ClaimResult(
      'CapturesStatement', hashMatch && deviceMatch,
      { hash: actualHash?.slice(0,16) + '…', device: actualDevice?.slice(0,16) + '…' },
      { hash: expectedHash?.slice(0,16) + '…', device: expectedDevice },
      hashMatch && deviceMatch
        ? '✓ Recording hash and device key match'
        : !hashMatch
          ? `✗ Recording hash mismatch`
          : `✗ Device key mismatch: expected '${expectedDevice}'`
    );
  }

  // ── Attestation ───────────────────────────────────────────────────────────────

  _checkAttestation(stmt, moments) {
    const avgTrust = moments.reduce((s, m) => s + (m.trustScore ?? 0), 0) / moments.length;
    const passed   = avgTrust >= stmt.score;

    return new ClaimResult(
      'AttestedStatement', passed,
      { averageTrustScore: Math.round(avgTrust) },
      { score: stmt.score, chip: stmt.chip, level: stmt.level },
      passed
        ? `✓ Attestation score ${Math.round(avgTrust)}/100 meets claimed minimum ${stmt.score}`
        : `✗ Attestation score ${Math.round(avgTrust)}/100 below claimed ${stmt.score}`
    );
  }

  // ── Requires ──────────────────────────────────────────────────────────────────

  _checkRequires(stmt, moments) {
    const levelOrder = { L0: 0, L1: 1, L2: 2, L3: 3 };
    const required   = levelOrder[stmt.level] ?? 0;

    const hasChipSig  = moments.some(m => m.signature?.keyId?.startsWith('ha-chip-'));
    const hasAtomicTs = moments.some(m => m.timeSource === 'csac');
    const inferredLvl = hasAtomicTs ? 2 : hasChipSig ? 1 : 0;

    const passed = inferredLvl >= required;
    const names  = ['L0', 'L1', 'L2', 'L3'];

    return new ClaimResult(
      'RequiresStatement', passed,
      { inferredLevel: names[inferredLvl] },
      { requiredLevel: stmt.level },
      passed
        ? `✓ Hardware level ${names[inferredLvl]} meets requirement ${stmt.level}`
        : `✗ Proof is ${names[inferredLvl]} but claims require ${stmt.level}`
    );
  }
}

// ── Public API ────────────────────────────────────────────────────────────────

export function interpret(proofDecls, proofPackage) {
  return new Interpreter().evaluate(proofDecls, proofPackage);
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function haversineMeters(a, b) {
  const R = 6371000;
  const dLat = (b.lat - a.lat) * Math.PI / 180;
  const dLon = (b.lon - a.lon) * Math.PI / 180;
  const lat1 = a.lat * Math.PI / 180;
  const lat2 = b.lat * Math.PI / 180;
  const h = Math.sin(dLat/2)**2 + Math.cos(lat1)*Math.cos(lat2)*Math.sin(dLon/2)**2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
