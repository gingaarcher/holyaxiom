/**
 * HolyAxiom — The Moment
 *
 * THE irreducible primitive of HolyAxiom.
 *
 * A Moment = physical measurement + time position + cryptographic proof
 *
 * Properties:
 *   A — Anchored:     Every Moment links to prior Moments (hash chain)
 *   B — Bound:        Every Moment is signed by a specific device key
 *   C — Calibrated:   Time reference has quantified uncertainty
 *   D — Diverse:      Entropy pulled from ≥3 independent physical sources
 *   E — Evidenced:    Raw sensor readings are included, not just hashes
 */

import { getHardware } from './hardware.js';
import { sha256, sha256Hex } from './crypto.js';

export const MOMENT_VERSION = 1;

export class Moment {

  constructor(data) {
    // Core identity
    this.version     = MOMENT_VERSION;
    this.id          = data.id;           // SHA-256 of canonical form
    this.sessionId   = data.sessionId;
    this.seq         = data.seq;          // sequence number in session
    this.prevId      = data.prevId;       // previous Moment's id (null for genesis)

    // Time position (Property C)
    this.timestamp   = data.timestamp;   // unix_ms
    this.timeSource  = data.timeSource;  // 'system-clock' | 'csac' | 'gps'
    this.timeUncertainty_ms = data.timeUncertainty_ms;

    // Physical measurements (Property E)
    this.location    = data.location;    // { lat, lon, alt, accuracy_m, source }
    this.motion      = data.motion;      // { x, y, z, source }
    this.mediaHash   = data.mediaHash;   // SHA-256 hex of media chunk

    // Entropy contributors (Property D)
    this.entropy     = data.entropy;     // { sources: string[], combined: hex }

    // Cryptographic proof (Property B)
    this.signature   = data.signature;   // { sig: hex, algorithm, publicKeyHex, keyId }

    // Computed
    this.hash        = data.hash;        // SHA-256 of this Moment's canonical JSON
  }

  // ── Canonical form (what gets hashed and signed) ───────────────────────────

  canonical() {
    // Note: `id` is intentionally excluded — id IS the SHA-256 of this canonical
    // form, so including it would be circular.  `prevId` is included because it
    // is content (it links to the prior Moment), not derived from this Moment.
    return JSON.stringify({
      v:          this.version,
      session:    this.sessionId,
      seq:        this.seq,
      prev:       this.prevId,
      ts:         this.timestamp,
      ts_src:     this.timeSource,
      ts_unc:     this.timeUncertainty_ms,
      lat:        this.location?.lat,
      lon:        this.location?.lon,
      alt:        this.location?.alt,
      gps_acc:    this.location?.accuracy_m,
      ax:         this.motion?.x,
      ay:         this.motion?.y,
      az:         this.motion?.z,
      media:      this.mediaHash,
      entropy:    this.entropy?.combined,
    });
  }

  // ── Verification ───────────────────────────────────────────────────────────

  async verify() {
    const errors = [];

    // Check hash matches content
    const expectedHash = await sha256Hex(this.canonical());
    if (expectedHash !== this.hash) {
      errors.push(`hash mismatch: expected ${expectedHash}, got ${this.hash}`);
    }

    // Check signature
    if (this.signature) {
      const valid = await this._verifySignature();
      if (!valid) errors.push('signature invalid');
    } else {
      errors.push('no signature (unsigned moment)');
    }

    return { valid: errors.length === 0, errors };
  }

  async _verifySignature() {
    try {
      const pubKeyBytes = hexToBytes(this.signature.publicKeyHex);
      const pubKey = await crypto.subtle.importKey(
        'raw', pubKeyBytes,
        { name: 'ECDSA', namedCurve: 'P-256' },
        false, ['verify']
      );
      const sigBytes  = hexToBytes(this.signature.signature);
      const dataBytes = new TextEncoder().encode(this.hash);
      return await crypto.subtle.verify(
        { name: 'ECDSA', hash: { name: 'SHA-256' } },
        pubKey, sigBytes, dataBytes
      );
    } catch { return false; }
  }

  // ── Serialization ──────────────────────────────────────────────────────────

  toJSON() {
    return {
      version: this.version, id: this.id, sessionId: this.sessionId,
      seq: this.seq, prevId: this.prevId, timestamp: this.timestamp,
      timeSource: this.timeSource, timeUncertainty_ms: this.timeUncertainty_ms,
      location: this.location, motion: this.motion, mediaHash: this.mediaHash,
      entropy: this.entropy, signature: this.signature, hash: this.hash,
    };
  }

  static fromJSON(obj) { return new Moment(obj); }

  // ── Display helpers ────────────────────────────────────────────────────────

  get shortId()   { return this.id?.slice(0, 8) + '…'; }
  get timestamp_iso() { return new Date(this.timestamp).toISOString(); }

  get trustScore() {
    let score = 0;
    if (this.signature)                              score += 30; // signed
    if (this.location?.accuracy_m < 10)              score += 20; // GPS A+
    else if (this.location?.accuracy_m < 100)        score += 10; // GPS B
    if (this.timeSource === 'csac')                  score += 30; // atomic clock
    else if (this.timeSource === 'gps')              score += 15; // GPS time
    else if (this.timeSource === 'system-clock')     score += 5;  // basic
    if (this.entropy?.sources?.length >= 3)          score += 10; // diverse entropy
    if (this.prevId)                                 score += 10; // chained
    return Math.min(score, 100);
  }

  get trustLabel() {
    const s = this.trustScore;
    if (s >= 90) return 'SOVEREIGN';
    if (s >= 70) return 'HIGH';
    if (s >= 50) return 'MEDIUM';
    if (s >= 30) return 'LOW';
    return 'MINIMAL';
  }
}

// ─── Moment Builder ───────────────────────────────────────────────────────────

export class MomentBuilder {

  constructor(sessionId, seq = 0, prevId = null) {
    this.sessionId = sessionId;
    this.seq       = seq;
    this.prevId    = prevId;
    this._hw       = null;
  }

  async _hw_() {
    if (!this._hw) this._hw = await getHardware();
    return this._hw;
  }

  /**
   * Build a complete Moment from a media chunk.
   * mediaChunk: ArrayBuffer (video/audio data for this interval)
   */
  async build(mediaChunk) {
    const hw = await this._hw_();

    // Parallel sensor reads for speed
    const [time, location, motion, entropy] = await Promise.all([
      hw.getTimestamp(),
      hw.getLocation(),
      hw.getAcceleration(),
      hw.getEntropy(32),
    ]);

    // Hash the media chunk
    const mediaHash = mediaChunk
      ? await sha256Hex(mediaChunk)
      : null;

    // Combine entropy from all sources into one hash
    const entropyBlob = new Uint8Array([
      ...entropy,
      ...new TextEncoder().encode(time.unix_ms.toString()),
      ...new TextEncoder().encode(location.lat.toFixed(8)),
      ...new TextEncoder().encode(location.lon.toFixed(8)),
      ...(motion.x !== 0 ? new TextEncoder().encode(motion.x.toFixed(4)) : []),
    ]);
    const entropyHex = await sha256Hex(entropyBlob.buffer);

    const entropySources = ['web-crypto-rng', 'system-clock'];
    if (location.source !== 'unavailable') entropySources.push('gps');
    if (motion.source !== 'unavailable')   entropySources.push('accelerometer');

    // Build the partial Moment (no id/hash/sig yet)
    const partial = {
      version: MOMENT_VERSION,
      id:      null,
      sessionId: this.sessionId,
      seq:     this.seq,
      prevId:  this.prevId,
      timestamp: time.unix_ms,
      timeSource: time.source,
      timeUncertainty_ms: time.uncertainty_ms,
      location,
      motion,
      mediaHash,
      entropy: { sources: entropySources, combined: entropyHex },
      signature: null,
      hash: null,
    };

    // Compute canonical form and hash
    const m = new Moment(partial);
    const canonicalStr = m.canonical();
    const hash = await sha256Hex(canonicalStr);

    m.id   = hash; // id IS the hash of canonical
    m.hash = hash;

    // Sign
    const sigResult = await hw.sign(hash);
    m.signature = sigResult;

    return m;
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}
