/**
 * HolyAxiom — ChipSession
 *
 * HolyAxiomSession subclass that uses ha-chip for hardware-backed
 * moment capture. Drop-in replacement with identical API.
 */

import { HolyAxiomSession } from './session.js';
import { Moment, MOMENT_VERSION } from './moment.js';
import { MomentChain, SEGMENT_SIZE } from './chain.js';
import { sha256Hex } from './crypto.js';
import { HolyAxiomChip, ChipRefusalError, ProofSealer } from '../../ha-chip/chip.js';

// ─────────────────────────────────────────────────────────────────────────────

export class ChipMoment extends Moment {

  constructor(data) {
    super(data);
    this.sealedBundle    = data.sealedBundle    ?? null;
    this.chipAttestation = data.chipAttestation ?? null;
  }

  canonical() {
    if (this.sealedBundle) {
      return JSON.stringify(this.sealedBundle.bundle, null, 0);
    }
    return super.canonical();
  }

  async _verifySignature() {
    if (this.sealedBundle) {
      const r = await ProofSealer.verify(this.sealedBundle);
      return r.valid;
    }
    return super._verifySignature();
  }

  get trustScore() {
    const base = super.trustScore;
    if (!this.chipAttestation) return base;
    return Math.min(base + Math.round((this.chipAttestation.score / 100) * 15), 100);
  }

  toJSON() {
    return {
      ...super.toJSON(),
      sealedBundle:    this.sealedBundle,
      chipAttestation: this.chipAttestation,
    };
  }

  static fromJSON(obj) {
    return obj.sealedBundle ? new ChipMoment(obj) : Moment.fromJSON(obj);
  }
}

// ─────────────────────────────────────────────────────────────────────────────

export class ChipSession extends HolyAxiomSession {

  constructor(opts = {}) {
    super(opts);
    this._chip         = null;
    this._chipInfo     = null;
    this._refusedCount = 0;
    this._chipOpts     = {
      warmupMs:       opts.chipWarmupMs    ?? 2000,
      minAttestScore: opts.minAttestScore  ?? 30,
    };
  }

  async start() {
    this._chip = new HolyAxiomChip(this.sessionId);
    await this._chip.boot();
    this._chipInfo = this._chip.status();
    return super.start();
  }

  async stop() {
    const result = await super.stop();
    if (this._chip) {
      await this._chip.stop();
      this._chip = null;
    }
    return result;
  }

  async _tick() {
    if (!this._chip) return super._tick();
    try {
      const mediaHash = this._latestMediaHash ?? null;
      const sealed    = await this._chip.captureBundle(mediaHash);
      const moment    = ChipSession._bundleToMoment(sealed, this.sessionId, this.chain.length, this.chain.lastId);
      this.chain.add(moment);
      this.opts.onMoment?.(moment);
    } catch (err) {
      if (err instanceof ChipRefusalError) {
        this._refusedCount++;
        this.opts.onError?.(err);
      } else {
        throw err;
      }
    }
  }

  getChipStatus() {
    return this._chip?.status() ?? null;
  }

  get refusedCount() {
    return this._refusedCount;
  }

  static _bundleToMoment(sealed, sessionId, seq, prevId) {
    return new ChipMoment({
      version:    MOMENT_VERSION,
      id:         sealed.hash,
      sessionId,
      seq,
      prevId:     prevId ?? null,
      timestamp:  sealed.bundle.timestamp,
      timeSource: sealed.bundle.timeSource ?? 'ha-chip',
      timeUncertainty_ms: sealed.bundle.timeUncertainty_ms ?? 200,
      location:   sealed.bundle.location ?? null,
      motion:     sealed.bundle.motion ?? null,
      mediaHash:  sealed.bundle.mediaHash ?? null,
      sealedBundle:    sealed,
      chipAttestation: sealed.attestation ?? null,
    });
  }

  static async verifyBundle(sealed) {
    return ProofSealer.verify(sealed);
  }

  static chainFromJSON(json) {
    const chain = MomentChain.fromJSON(json);
    chain._moments = chain._moments.map(m => ChipMoment.fromJSON(m.toJSON()));
    return chain;
  }

  static async verifyChipChain(chain) {
    const moments = chain.moments ?? [];
    const results = await Promise.all(
      moments.map(async m => {
        if (m instanceof ChipMoment && m.sealedBundle) {
          return ProofSealer.verify(m.sealedBundle);
        }
        return { valid: true, reason: 'software-moment' };
      })
    );
    const invalid = results.filter(r => !r.valid);
    return {
      valid:   invalid.length === 0,
      checked: results.length,
      invalid: invalid.map(r => r.reason),
    };
  }
}
