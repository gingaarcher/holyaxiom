/**
 * HolyAxiom — Hash Chain
 *
 * Chains Moments together cryptographically.
 * Breaking the chain (inserting, deleting, or modifying any Moment)
 * invalidates every subsequent Moment's hash — mathematically provable.
 *
 * Chain structure:
 *   Genesis Moment (seq=0, prevId=null)
 *     ↓  prevId = genesis.id
 *   Moment 1 (seq=1, prevId=genesis.id)
 *     ↓  prevId = moment1.id
 *   Moment N ...
 *
 * Segment Merkle roots are computed every SEGMENT_SIZE Moments
 * and submitted on-chain. This means you only need to store roots
 * on-chain, not every Moment — scalable to hours of video.
 */

import { merkleRoot, sha256Hex } from './crypto.js';
import { Moment, MomentBuilder } from './moment.js';

export const SEGMENT_SIZE = 30; // Moments per Merkle segment (~1 second at 30fps)

export class MomentChain {

  constructor(sessionId) {
    this.sessionId  = sessionId;
    this.moments    = [];       // ordered array of Moment objects
    this.segments   = [];       // Merkle roots for every SEGMENT_SIZE moments
    this._builder   = null;
  }

  get length()      { return this.moments.length; }
  get lastMoment()  { return this.moments[this.moments.length - 1] ?? null; }
  get lastId()      { return this.lastMoment?.id ?? null; }

  // ── Append a new Moment to the chain ──────────────────────────────────────

  async append(mediaChunk) {
    if (!this._builder) {
      this._builder = new MomentBuilder(this.sessionId, 0, null);
    } else {
      this._builder.seq    = this.moments.length;
      this._builder.prevId = this.lastId;
    }

    const moment = await this._builder.build(mediaChunk);
    this.moments.push(moment);

    // Close segment when we hit SEGMENT_SIZE
    if (this.moments.length % SEGMENT_SIZE === 0) {
      await this._closeSegment();
    }

    return moment;
  }

  // ── Finalize chain (close any open segment) ────────────────────────────────

  async finalize() {
    const remainder = this.moments.length % SEGMENT_SIZE;
    if (remainder > 0) {
      await this._closeSegment(this.moments.length - remainder);
    }
    return this._buildSummary();
  }

  // ── Verification ───────────────────────────────────────────────────────────

  async verify() {
    const errors = [];

    for (let i = 0; i < this.moments.length; i++) {
      const m = this.moments[i];

      // Sequence check
      if (m.seq !== i) errors.push(`Moment ${i}: seq=${m.seq} (expected ${i})`);

      // Chain link check
      const expectedPrev = i === 0 ? null : this.moments[i - 1].id;
      if (m.prevId !== expectedPrev) {
        errors.push(`Moment ${i}: prevId broken (expected ${expectedPrev?.slice(0,8)}, got ${m.prevId?.slice(0,8)})`);
      }

      // Hash integrity
      const result = await m.verify();
      if (!result.valid) errors.push(`Moment ${i}: ${result.errors.join(', ')}`);
    }

    // Verify segment roots
    for (let s = 0; s < this.segments.length; s++) {
      const start = s * SEGMENT_SIZE;
      const end   = Math.min(start + SEGMENT_SIZE, this.moments.length);
      const hashes = this.moments.slice(start, end).map(m => m.hash);
      const expectedRoot = await merkleRoot(hashes);
      if (expectedRoot !== this.segments[s].merkleRoot) {
        errors.push(`Segment ${s}: Merkle root mismatch`);
      }
    }

    return { valid: errors.length === 0, errors, momentCount: this.moments.length };
  }

  // ── Blockchain submission payload ─────────────────────────────────────────

  async getSubmissionPayload() {
    const summary = await this._buildSummary();
    return {
      sessionId:   this.sessionId,
      momentCount: this.moments.length,
      chainRoot:   summary.chainRoot,       // submit this on-chain
      segments:    this.segments,            // store off-chain (IPFS / local)
      startTime:   this.moments[0]?.timestamp,
      endTime:     this.lastMoment?.timestamp,
      deviceKey:   this.moments[0]?.signature?.publicKeyHex,
    };
  }

  // ── Internal ───────────────────────────────────────────────────────────────

  async _closeSegment(startIdx) {
    const start  = startIdx ?? (this.moments.length - SEGMENT_SIZE);
    const end    = Math.min(start + SEGMENT_SIZE, this.moments.length);
    const slice  = this.moments.slice(start, end);
    const hashes = slice.map(m => m.hash);
    const root   = await merkleRoot(hashes);

    this.segments.push({
      index:       this.segments.length,
      startSeq:    start,
      endSeq:      end - 1,
      momentCount: slice.length,
      merkleRoot:  root,
      startTime:   slice[0].timestamp,
      endTime:     slice[slice.length - 1].timestamp,
    });
  }

  async _buildSummary() {
    // Chain root = Merkle root of all segment roots (or all moment hashes if < SEGMENT_SIZE)
    const roots = this.segments.length > 0
      ? this.segments.map(s => s.merkleRoot)
      : this.moments.map(m => m.hash);
    const chainRoot = await merkleRoot(roots);

    return {
      sessionId:   this.sessionId,
      chainRoot,
      momentCount: this.moments.length,
      segmentCount: this.segments.length,
      startTime:   this.moments[0]?.timestamp ?? null,
      endTime:     this.lastMoment?.timestamp ?? null,
      duration_ms: (this.lastMoment?.timestamp ?? 0) - (this.moments[0]?.timestamp ?? 0),
    };
  }

  // ── Serialization ─────────────────────────────────────────────────────────

  toJSON() {
    return {
      sessionId: this.sessionId,
      moments:   this.moments.map(m => m.toJSON()),
      segments:  this.segments,
    };
  }

  static fromJSON(obj) {
    const chain = new MomentChain(obj.sessionId);
    chain.moments  = obj.moments.map(Moment.fromJSON);
    chain.segments = obj.segments ?? [];
    return chain;
  }
}
