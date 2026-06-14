/**
 * HolyAxiom — Verifier
 *
 * Verifies proofs without needing the original device.
 * This runs on verifier machines (courts, media orgs, fact-checkers).
 *
 * Verification levels:
 *   CRYPTOGRAPHIC  — hash chain + signatures are mathematically valid
 *   PHYSICAL       — sensor readings are physically plausible
 *   TEMPORAL       — timestamps are consistent and within bounds
 *   CHAIN          — on-chain anchor matches local chain root
 *
 * A proof that passes all four levels is as strong as it gets
 * without hardware attestation (L1+).
 */

import { sha256Hex, merkleRoot } from './crypto.js';
import { Moment }                from './moment.js';
import { MomentChain, SEGMENT_SIZE } from './chain.js';

export class Verifier {

  // ── Verify a full chain ────────────────────────────────────────────────────

  async verifyChain(chain) {
    const results = {
      cryptographic: await this._verifyCryptographic(chain),
      physical:      await this._verifyPhysical(chain),
      temporal:      await this._verifyTemporal(chain),
      summary:       null,
    };

    const allPassed = Object.values(results)
      .filter(r => r !== null)
      .every(r => r.passed);

    results.summary = {
      passed:       allPassed,
      trustScore:   this._chainTrustScore(chain, results),
      trustLabel:   null,
      momentCount:  chain.moments?.length ?? 0,
      duration_s:   chain.moments?.length > 0
        ? ((chain.lastMoment.timestamp - chain.moments[0].timestamp) / 1000).toFixed(1)
        : 0,
    };
    results.summary.trustLabel = this._trustLabel(results.summary.trustScore);

    return results;
  }

  // ── Verify a single Moment ────────────────────────────────────────────────

  async verifyMoment(moment) {
    return moment.verify();
  }

  // ── Cross-check against blockchain ────────────────────────────────────────

  async verifyOnChain(chain, onChainRecord) {
    const payload   = await chain.getSubmissionPayload();
    const rootMatch = payload.chainRoot === onChainRecord.chainRoot;
    const timeMatch = Math.abs(payload.startTime - onChainRecord.blockTimestamp) < 60000; // within 60s

    return {
      passed: rootMatch,
      chainRoot: { local: payload.chainRoot, onChain: onChainRecord.chainRoot, match: rootMatch },
      timing: { submittedAt: onChainRecord.blockTimestamp, recordingStart: payload.startTime, withinBounds: timeMatch },
    };
  }

  // ─── Private verification passes ────────────────────────────────────────

  async _verifyCryptographic(chain) {
    const errors = [];
    const moments = chain.moments ?? [];

    for (let i = 0; i < moments.length; i++) {
      const m = moments[i];

      // Recompute hash from canonical form
      const canonical = m.canonical();
      const expectedHash = await sha256Hex(canonical);
      if (expectedHash !== m.hash) {
        errors.push(`Moment ${i} (${m.shortId}): hash mismatch — content was modified`);
        continue;
      }

      // Check prev-link
      const expectedPrev = i === 0 ? null : moments[i-1].id;
      if (m.prevId !== expectedPrev) {
        errors.push(`Moment ${i}: chain broken — prevId does not match prior Moment`);
      }

      // Verify signature
      const sigResult = await m._verifySignature?.();
      if (sigResult === false) {
        errors.push(`Moment ${i}: signature invalid`);
      }

      // Check consistent device key throughout chain
      if (i > 0 && m.signature?.publicKeyHex !== moments[0].signature?.publicKeyHex) {
        errors.push(`Moment ${i}: device key changed mid-recording — suspicious`);
      }
    }

    // Verify Merkle segments
    const segments = chain.segments ?? [];
    for (const seg of segments) {
      const slice  = moments.slice(seg.startSeq, seg.endSeq + 1);
      const hashes = slice.map(m => m.hash);
      const root   = await merkleRoot(hashes);
      if (root !== seg.merkleRoot) {
        errors.push(`Segment ${seg.index}: Merkle root invalid — segment was tampered`);
      }
    }

    return { passed: errors.length === 0, errors, level: 'CRYPTOGRAPHIC' };
  }

  async _verifyPhysical(chain) {
    const errors   = [];
    const warnings = [];
    const moments  = chain.moments ?? [];

    for (let i = 1; i < moments.length; i++) {
      const prev = moments[i - 1];
      const curr = moments[i];

      // GPS plausibility: speed of light is 3×10^8 m/s, humans top out at ~340 m/s (airplane)
      if (prev.location && curr.location) {
        const dt_s = (curr.timestamp - prev.timestamp) / 1000;
        const dist = haversineMeters(prev.location, curr.location);
        const speedMs = dt_s > 0 ? dist / dt_s : 0;
        if (speedMs > 400) {
          errors.push(`Moment ${i}: GPS jump of ${dist.toFixed(0)}m in ${dt_s.toFixed(1)}s (${speedMs.toFixed(0)} m/s) — physically impossible`);
        } else if (speedMs > 100) {
          warnings.push(`Moment ${i}: fast movement detected (${speedMs.toFixed(0)} m/s) — possible vehicle`);
        }
      }

      // Timestamp monotonicity
      if (curr.timestamp <= prev.timestamp) {
        errors.push(`Moment ${i}: timestamp went backwards — clock manipulation detected`);
      }
    }

    // GPS accuracy check
    const accuracyReadings = moments.filter(m => m.location?.accuracy_m < 999999).map(m => m.location.accuracy_m);
    const avgAccuracy = accuracyReadings.length > 0
      ? accuracyReadings.reduce((a,b) => a + b, 0) / accuracyReadings.length
      : null;

    return {
      passed: errors.length === 0,
      errors, warnings,
      level: 'PHYSICAL',
      stats: {
        avgGpsAccuracy_m: avgAccuracy,
        gpsGrade: avgAccuracy === null ? 'N/A' : avgAccuracy < 5 ? 'A+' : avgAccuracy < 15 ? 'A' : avgAccuracy < 50 ? 'B' : avgAccuracy < 100 ? 'C' : 'D',
      },
    };
  }

  async _verifyTemporal(chain) {
    const errors   = [];
    const warnings = [];
    const moments  = chain.moments ?? [];

    if (moments.length === 0) return { passed: true, errors: [], level: 'TEMPORAL' };

    const first    = moments[0];
    const last     = moments[moments.length - 1];
    const duration = last.timestamp - first.timestamp;

    // Check intervals are reasonable (1 frame shouldn't span more than 10 seconds)
    for (let i = 1; i < moments.length; i++) {
      const gap = moments[i].timestamp - moments[i-1].timestamp;
      if (gap > 10000) warnings.push(`Moment ${i}: ${(gap/1000).toFixed(1)}s gap — possible pause or dropped frames`);
      if (gap < 0)     errors.push(`Moment ${i}: negative time gap — impossible`);
    }

    // Clock source quality
    const atomicCount  = moments.filter(m => m.timeSource === 'csac').length;
    const gpsCount     = moments.filter(m => m.timeSource === 'gps').length;
    const sysCount     = moments.filter(m => m.timeSource === 'system-clock').length;

    if (sysCount === moments.length) {
      warnings.push('All timestamps from system clock — clock could have been manually adjusted');
    }

    return {
      passed: errors.length === 0,
      errors, warnings,
      level: 'TEMPORAL',
      stats: {
        duration_s:  (duration / 1000).toFixed(1),
        startISO:    new Date(first.timestamp).toISOString(),
        endISO:      new Date(last.timestamp).toISOString(),
        clockSources: { atomic: atomicCount, gps: gpsCount, system: sysCount },
      },
    };
  }

  _chainTrustScore(chain, results) {
    let score = 0;
    if (results.cryptographic?.passed) score += 40;
    if (results.physical?.passed)      score += 25;
    if (results.temporal?.passed)      score += 20;

    // GPS quality bonus
    const grade = results.physical?.stats?.gpsGrade;
    if (grade === 'A+') score += 10;
    else if (grade === 'A') score += 7;
    else if (grade === 'B') score += 4;

    // Hardware bonus (future)
    const firstMoment = chain.moments?.[0];
    if (firstMoment?.signature?.algorithm?.includes('hardware')) score += 5;

    return Math.min(score, 100);
  }

  _trustLabel(score) {
    if (score >= 90) return 'SOVEREIGN';
    if (score >= 75) return 'HIGH';
    if (score >= 55) return 'MEDIUM';
    if (score >= 35) return 'LOW';
    return 'MINIMAL';
  }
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

export const verifier = new Verifier();
