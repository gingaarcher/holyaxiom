/**
 * HolyAxiom — Recording Session
 *
 * Orchestrates a full recording: opens camera/mic, captures media,
 * builds the Moment chain in real time, and returns a proof package.
 *
 * Usage:
 *   const session = new HolyAxiomSession();
 *   await session.start();            // open camera
 *   // ... user records ...
 *   const proof = await session.stop(); // returns ProofPackage
 */

import { MomentChain } from './chain.js';
import { sha256Hex }   from './crypto.js';

export const CHUNK_INTERVAL_MS = 1000; // one Moment per second

export class HolyAxiomSession {

  constructor(opts = {}) {
    this.sessionId   = 'ha-' + crypto.randomUUID();
    this.chain       = new MomentChain(this.sessionId);
    this.opts        = {
      video: true,
      audio: true,
      chunkInterval: opts.chunkInterval ?? CHUNK_INTERVAL_MS,
      onMoment: opts.onMoment ?? null,   // callback(moment) for live UI updates
      onError:  opts.onError  ?? console.error,
    };
    this.stream      = null;
    this.recorder    = null;
    this._timer      = null;
    this._chunks     = [];   // raw media chunks
    this._recording  = false;
    this.startedAt   = null;
    this.stoppedAt   = null;
  }

  get isRecording() { return this._recording; }
  get duration_ms()  {
    if (!this.startedAt) return 0;
    return (this.stoppedAt ?? Date.now()) - this.startedAt;
  }

  // ── Start recording ───────────────────────────────────────────────────────

  async start() {
    if (this._recording) throw new Error('Already recording');

    // Request camera + microphone
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: this.opts.video ? { facingMode: 'environment', width: { ideal: 1920 } } : false,
      audio: this.opts.audio,
    });

    // Set up MediaRecorder
    const mimeType = this._bestMimeType();
    this.recorder  = new MediaRecorder(this.stream, { mimeType });
    this.recorder.ondataavailable = e => {
      if (e.data?.size > 0) this._chunks.push(e.data);
    };

    this.recorder.start(this.opts.chunkInterval);
    this._recording = true;
    this.startedAt  = Date.now();

    // Every chunkInterval, grab the latest chunk and build a Moment
    this._timer = setInterval(() => this._tick(), this.opts.chunkInterval);

    return { sessionId: this.sessionId, stream: this.stream };
  }

  // ── Stop recording ────────────────────────────────────────────────────────

  async stop() {
    if (!this._recording) throw new Error('Not recording');

    clearInterval(this._timer);
    this._timer = null;
    this._recording = false;
    this.stoppedAt  = Date.now();

    // Stop media recorder
    await new Promise(resolve => {
      this.recorder.onstop = resolve;
      this.recorder.stop();
    });

    // Final tick to capture any remaining chunk
    await this._tick();

    // Stop all tracks
    this.stream.getTracks().forEach(t => t.stop());

    // Finalize chain
    const summary = await this.chain.finalize();

    // Build full recording blob
    const recordingBlob = new Blob(this._chunks, { type: this._bestMimeType() });
    const recordingHash = await sha256Hex(await recordingBlob.arrayBuffer());

    return new ProofPackage({
      sessionId:    this.sessionId,
      chain:        this.chain,
      summary,
      recordingBlob,
      recordingHash,
      recordingMime: this._bestMimeType(),
      duration_ms:  this.duration_ms,
      momentCount:  this.chain.length,
      startedAt:    this.startedAt,
      stoppedAt:    this.stoppedAt,
    });
  }

  // ── Internal tick: grabs latest media chunk and builds a Moment ───────────

  async _tick() {
    try {
      const chunk = this._chunks[this._chunks.length - 1] ?? null;
      const mediaBuffer = chunk ? await chunk.arrayBuffer() : null;
      const moment = await this.chain.append(mediaBuffer);

      if (this.opts.onMoment) this.opts.onMoment(moment);
    } catch(e) {
      this.opts.onError(`Moment build failed: ${e.message}`);
    }
  }

  _bestMimeType() {
    const types = [
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
      'video/mp4',
    ];
    return types.find(t => MediaRecorder.isTypeSupported?.(t)) ?? 'video/webm';
  }
}

// ─── Proof Package ─────────────────────────────────────────────────────────────

export class ProofPackage {

  constructor(data) {
    this.sessionId     = data.sessionId;
    this.chain         = data.chain;
    this.summary       = data.summary;
    this.recordingBlob = data.recordingBlob;
    this.recordingHash = data.recordingHash;
    this.recordingMime = data.recordingMime;
    this.duration_ms   = data.duration_ms;
    this.momentCount   = data.momentCount;
    this.startedAt     = data.startedAt;
    this.stoppedAt     = data.stoppedAt;
    this.createdAt     = Date.now();
  }

  get chainRoot()   { return this.summary?.chainRoot; }
  get durationSec() { return (this.duration_ms / 1000).toFixed(1); }
  get deviceKey()   { return this.chain.moments[0]?.signature?.publicKeyHex ?? null; }

  // What gets submitted to the blockchain
  blockchainPayload() {
    return {
      sessionId:    this.sessionId,
      chainRoot:    this.chainRoot,
      recordingHash: this.recordingHash,
      momentCount:  this.momentCount,
      startTime:    this.startedAt,
      endTime:      this.stoppedAt,
      deviceKey:    this.deviceKey,
    };
  }

  // Export proof as downloadable JSON (for offline storage / court submission)
  exportJSON() {
    return JSON.stringify({
      version:       1,
      exportedAt:    new Date().toISOString(),
      sessionId:     this.sessionId,
      chainRoot:     this.chainRoot,
      recordingHash: this.recordingHash,
      duration_ms:   this.duration_ms,
      momentCount:   this.momentCount,
      chain:         this.chain.toJSON(),
    }, null, 2);
  }

  // Save proof manifest to localStorage
  saveLocal() {
    const manifest = {
      sessionId:     this.sessionId,
      chainRoot:     this.chainRoot,
      recordingHash: this.recordingHash,
      duration_ms:   this.duration_ms,
      momentCount:   this.momentCount,
      startedAt:     this.startedAt,
      stoppedAt:     this.stoppedAt,
      createdAt:     this.createdAt,
      chainJSON:     this.chain.toJSON(),
    };
    const key = `ha-proof-${this.sessionId}`;
    localStorage.setItem(key, JSON.stringify(manifest));

    // Update index
    const index = JSON.parse(localStorage.getItem('ha-proof-index') ?? '[]');
    index.unshift({ sessionId: this.sessionId, chainRoot: this.chainRoot, createdAt: this.createdAt });
    localStorage.setItem('ha-proof-index', JSON.stringify(index.slice(0, 1000)));

    return key;
  }
}
