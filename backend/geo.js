/**
 * ProofLens — Geographic Proof Anchoring
 *
 * Captures GPS coordinates at capture time and embeds them in the proof.
 * Provides accuracy grading — high accuracy GPS is stronger evidence than
 * coarse network location.
 *
 * Phase 2 add-on: sky polarization overlay for outdoor proofs.
 * Phase 3 (Tier 3 hardware): dedicated GNSS module, not phone GPS.
 *
 * Accuracy grades:
 *   A+ — <5m accuracy    (dedicated GNSS or clear sky)
 *   A  — <15m accuracy   (outdoor phone GPS, clear)
 *   B  — <50m accuracy   (urban canyon, some sky)
 *   C  — <200m accuracy  (indoor, weak signal)
 *   D  — >200m / network location
 */

class ProofLensGeo {

  constructor() {
    this.lastFix  = null;
    this.watching = false;
    this._watchId = null;
  }

  // ─── Start continuous GPS watch ───────────────────────────────────────────

  startWatch() {
    if (!('geolocation' in navigator)) {
      console.warn('[Geo] Geolocation API not available');
      return false;
    }

    this._watchId = navigator.geolocation.watchPosition(
      pos  => { this.lastFix = this._parseFix(pos); },
      err  => { console.warn('[Geo] Watch error:', err.message); },
      {
        enableHighAccuracy: true,
        timeout: 10000,
        maximumAge: 5000,
      }
    );

    this.watching = true;
    return true;
  }

  stopWatch() {
    if (this._watchId !== null) {
      navigator.geolocation.clearWatch(this._watchId);
      this._watchId = null;
      this.watching = false;
    }
  }

  // ─── One-shot capture ─────────────────────────────────────────────────────

  async captureNow(timeoutMs = 8000) {
    // If we have a recent fix from the watcher, use it
    if (this.lastFix && (Date.now() - this.lastFix.capturedAt) < 5000) {
      return this.lastFix;
    }

    // Otherwise do a one-shot request
    return new Promise((resolve, reject) => {
      if (!('geolocation' in navigator)) {
        return reject(new Error('Geolocation not available'));
      }

      const timer = setTimeout(() => reject(new Error('GPS timeout')), timeoutMs);

      navigator.geolocation.getCurrentPosition(
        pos => {
          clearTimeout(timer);
          resolve(this._parseFix(pos));
        },
        err => {
          clearTimeout(timer);
          reject(new Error('GPS error: ' + err.message));
        },
        { enableHighAccuracy: true, timeout: timeoutMs - 1000 }
      );
    });
  }

  // ─── Parse a GeolocationPosition ─────────────────────────────────────────

  _parseFix(pos) {
    const c = pos.coords;
    return {
      lat:         c.latitude,
      lng:         c.longitude,
      altMeters:   c.altitude ?? null,
      accuracyM:   c.accuracy,
      altAccuracyM: c.altitudeAccuracy ?? null,
      headingDeg:  c.heading ?? null,
      speedMs:     c.speed ?? null,
      grade:       this._grade(c.accuracy),
      capturedAt:  Date.now(),
      posixTimestamp: pos.timestamp,
    };
  }

  // ─── Accuracy grading ─────────────────────────────────────────────────────

  _grade(accuracyM) {
    if (accuracyM < 5)   return 'A+';
    if (accuracyM < 15)  return 'A';
    if (accuracyM < 50)  return 'B';
    if (accuracyM < 200) return 'C';
    return 'D';
  }

  gradeDescription(grade) {
    const map = {
      'A+': 'Centimeter-level accuracy — outdoor, clear sky, dedicated GNSS',
      'A':  'Sub-15m accuracy — outdoor, good satellite lock',
      'B':  'Sub-50m accuracy — urban or partial sky view',
      'C':  'Sub-200m accuracy — indoor or weak signal',
      'D':  'Coarse location — network-based, unreliable for evidence',
    };
    return map[grade] || 'Unknown';
  }

  // ─── Sky polarization model (Phase 2) ────────────────────────────────────
  //
  // At any point in time and GPS position, we can predict the Rayleigh
  // scattering pattern of skylight polarization. This gives an independent
  // optical anchor — the camera pointing at the sky during capture should
  // produce a polarization pattern consistent with the claimed GPS + time.
  //
  // Implementation requires:
  //   1. Camera feed analyzed for polarization angle (linear polarizer filter)
  //   2. Solar position computed from lat/lng/time (VSOP87 or simplified SPA)
  //   3. Predicted Rayleigh pattern vs measured — residual < threshold = pass
  //
  // This is the HolyAxiom optical anchor from Patent II.

  computeSolarPosition(lat, lng, unixMs) {
    // Simplified solar position algorithm (Spencer 1971 approximation)
    // Returns { azimuthDeg, elevationDeg }
    const d      = new Date(unixMs);
    const dayOfYear = this._dayOfYear(d);
    const timeHr    = d.getUTCHours() + d.getUTCMinutes() / 60 + lng / 15; // solar time approx

    const B    = (2 * Math.PI / 365) * (dayOfYear - 1);
    const decl = 0.006918 - 0.399912 * Math.cos(B) + 0.070257 * Math.sin(B)
               - 0.006758 * Math.cos(2*B) + 0.000907 * Math.sin(2*B)
               - 0.002697 * Math.cos(3*B) + 0.00148  * Math.sin(3*B);

    const hourAngle = (timeHr - 12) * 15 * Math.PI / 180; // radians
    const latRad    = lat * Math.PI / 180;

    const sinElev = Math.sin(latRad) * Math.sin(decl) +
                    Math.cos(latRad) * Math.cos(decl) * Math.cos(hourAngle);
    const elevRad = Math.asin(sinElev);

    const cosAz   = (Math.sin(decl) - Math.sin(latRad) * sinElev) /
                    (Math.cos(latRad) * Math.cos(elevRad));
    const azimRad  = Math.acos(Math.max(-1, Math.min(1, cosAz)));

    return {
      azimuthDeg:   (hourAngle > 0 ? azimRad : 2 * Math.PI - azimRad) * 180 / Math.PI,
      elevationDeg: elevRad * 180 / Math.PI,
    };
  }

  _dayOfYear(date) {
    const start = new Date(date.getUTCFullYear(), 0, 0);
    const diff  = date - start;
    return Math.floor(diff / 86400000);
  }

  // ─── Format for proof embedding ──────────────────────────────────────────

  formatForProof(fix) {
    if (!fix) return null;
    return {
      lat:     fix.lat,
      lng:     fix.lng,
      altM:    fix.altMeters,
      accM:    fix.accuracyM,
      grade:   fix.grade,
      ts:      fix.capturedAt,
    };
  }

  // ─── Format as displayable string ────────────────────────────────────────

  formatDisplay(fix) {
    if (!fix) return 'No location';
    const lat = fix.lat.toFixed(6);
    const lng = fix.lng.toFixed(6);
    const alt = fix.altMeters ? ` ${fix.altMeters.toFixed(0)}m` : '';
    return `${lat}, ${lng}${alt} ±${fix.accuracyM.toFixed(0)}m [${fix.grade}]`;
  }

  // ─── Convert to smart contract geo format ────────────────────────────────
  // The contract stores lat/lng as int32 with 6 decimal place precision
  // (multiplied by 1e6), giving ~0.1m resolution globally.

  toContractFormat(fix) {
    return {
      lat:      Math.round(fix.lat * 1e6),   // int32 — multiply back by 1e-6 to recover
      lng:      Math.round(fix.lng * 1e6),   // int32
      altMeters: fix.altMeters ? Math.round(fix.altMeters) : 0,
      accuracyM: Math.round(fix.accuracyM),
      grade:     ['A+','A','B','C','D'].indexOf(fix.grade),  // 0-4 enum
    };
  }
}

const geo = new ProofLensGeo();

if (typeof module !== 'undefined') module.exports = { ProofLensGeo, geo };
