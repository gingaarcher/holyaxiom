/**
 * ha-chip/entropy-pool.js
 *
 * Runs ON the micro chip — never in the main CPU.
 *
 * Accumulates entropy from MULTIPLE physical sources simultaneously.
 * Each source is XORED and hash-mixed into the pool continuously.
 * The pool is never readable from outside — only consumable via
 * sealed proof bundles.
 *
 * In silicon: this maps to a dedicated entropy accumulator register
 * clocked independently of the main application processor.
 *
 * Sources (by priority):
 *   1. CSAC PPS jitter    — nanosecond timing noise from atomic clock
 *   2. ADC thermal noise  — raw ADC readings have quantization noise
 *   3. Accelerometer LSB  — least-significant bits of MEMS readings
 *   4. GPS sub-ms timing  — sub-millisecond satellite timing noise
 *   5. Optical sensor     — camera sensor noise pattern (PRNU)
 */

const crypto = globalThis.crypto ?? require('crypto').webcrypto;

export class EntropyPool {

  constructor() {
    this._pool       = new Uint8Array(256);   // 256-byte rolling pool
    this._writePos   = 0;
    this._mixCount   = 0;
    this._sources    = new Map();             // source_id → { count, lastValue }
    this._sealed     = false;                 // once sealed, pool is consumed
    this._consumers  = 0;
  }

  // ── Feed from a sensor source ─────────────────────────────────────────────
  // Called by sensor-bus.js every time a new raw sensor reading arrives.
  // data: Uint8Array (raw bytes off the wire — unprocessed)
  // source: string identifier

  ingest(data, source) {
    if (this._sealed) throw new ChipError('Pool is sealed — cannot ingest after seal');
    if (!(data instanceof Uint8Array)) data = new Uint8Array(data);

    // XOR raw bytes into pool at write position (wraps around)
    for (let i = 0; i < data.length; i++) {
      this._pool[this._writePos % 256] ^= data[i];
      this._writePos++;
    }

    // Track source stats
    const existing = this._sources.get(source) ?? { count: 0, lastValue: null };
    this._sources.set(source, {
      count:     existing.count + data.length,
      lastValue: data[data.length - 1],
    });

    this._mixCount++;

    // Re-mix pool every 64 ingests (avalanche effect)
    if (this._mixCount % 64 === 0) this._mix();
  }

  // ── Feed a single integer (e.g. ADC reading, LSB of accelerometer) ────────

  ingestInt(value, source) {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setUint32(0, value >>> 0, false);
    this.ingest(bytes, source);
  }

  // ── Ingest timing jitter (CSAC PPS, GPS sub-ms, etc.) ────────────────────

  ingestTiming(nanoseconds, source) {
    // Use only the lower 16 bits — these carry the jitter noise
    const jitter = nanoseconds & 0xFFFF;
    this.ingestInt(jitter, source);
  }

  // ── Get pool quality score ─────────────────────────────────────────────────
  // Higher = more diverse entropy. Required minimum: 3 sources, 1000 bytes.

  get quality() {
    const sourceCount = this._sources.size;
    const totalBytes  = [...this._sources.values()].reduce((s, v) => s + v.count, 0);
    const diversity   = Math.min(sourceCount / 4, 1.0);   // 0-1
    const volume      = Math.min(totalBytes / 1000, 1.0); // 0-1
    return Math.round((diversity * 0.5 + volume * 0.5) * 100);
  }

  get sourceList() { return [...this._sources.keys()]; }
  get isReady()    { return this.quality >= 60 && this._sources.size >= 2; }

  // ── Extract 32 bytes of entropy (hashed — one-way) ────────────────────────
  // This is the ONLY way to read from the pool.
  // Each extraction changes the pool state (forward-secret).

  async extract(label = '') {
    if (!this.isReady) throw new ChipError(`Pool not ready (quality=${this.quality}, sources=${this._sources.size})`);

    const labelBytes = new TextEncoder().encode(label + this._consumers);
    const combined   = new Uint8Array(this._pool.length + labelBytes.length);
    combined.set(this._pool);
    combined.set(labelBytes, this._pool.length);

    const digest = await crypto.subtle.digest('SHA-256', combined);
    const output = new Uint8Array(digest);

    // Re-key the pool with the hash output (forward secrecy)
    for (let i = 0; i < 32; i++) this._pool[i] ^= output[i];
    this._consumers++;

    return output;
  }

  // ── Internal avalanche mix ────────────────────────────────────────────────

  async _mix() {
    // SHA-256(pool || writePos || mixCount) → overwrites first 32 bytes
    const header = new Uint8Array(8);
    new DataView(header.buffer).setUint32(0, this._writePos, false);
    new DataView(header.buffer).setUint32(4, this._mixCount, false);

    const combined = new Uint8Array(this._pool.length + header.length);
    combined.set(this._pool);
    combined.set(header, this._pool.length);

    const digest = await crypto.subtle.digest('SHA-256', combined);
    this._pool.set(new Uint8Array(digest), 0);
  }

  // ── Status for diagnostics (no raw data exposed) ─────────────────────────

  status() {
    return {
      quality:    this.quality,
      isReady:    this.isReady,
      sources:    this.sourceList,
      mixCount:   this._mixCount,
      consumers:  this._consumers,
      poolSize:   this._pool.length,
    };
  }
}

export class ChipError extends Error {
  constructor(msg) { super(msg); this.name = 'ChipError'; }
}
