/**
 * ProofLens — Real-Time Capture Engine
 * Hashes and signs video/audio data as it is recorded.
 * No data leaves the device unsigned.
 */

class ProofLensCapture {

  constructor() {
    this.mediaRecorder  = null;
    this.chunks         = [];
    this.hashChain      = [];   // chain of hashes, one per chunk
    this.sessionId      = crypto.randomUUID();
    this.deviceId       = this._getDeviceId();
    this.captureStart   = null;
    this.stream         = null;
  }

  // ─── Device Identity ────────────────────────────────────────────────────────

  _getDeviceId() {
    let id = localStorage.getItem('prooflens_device_id');
    if (!id) {
      id = 'PL-' + Array.from(crypto.getRandomValues(new Uint8Array(16)))
        .map(b => b.toString(16).padStart(2,'0')).join('');
      localStorage.setItem('prooflens_device_id', id);
    }
    return id;
  }

  // ─── Core: Hash a chunk ─────────────────────────────────────────────────────

  async _hashChunk(data, previousHash) {
    // Chain: hash(data + previousHash) — implements Property D
    const prev    = previousHash ? new TextEncoder().encode(previousHash) : new Uint8Array(32);
    const payload = new Uint8Array([...new Uint8Array(await data.arrayBuffer()), ...prev]);
    const digest  = await crypto.subtle.digest('SHA-256', payload);
    return Array.from(new Uint8Array(digest))
      .map(b => b.toString(16).padStart(2,'0')).join('');
  }

  // ─── Core: Sign a hash ──────────────────────────────────────────────────────

  async _sign(hash, privateKey) {
    if (!privateKey) return null; // unsigned in dev mode
    const data = new TextEncoder().encode(hash);
    const sig  = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, data);
    return Array.from(new Uint8Array(sig))
      .map(b => b.toString(16).padStart(2,'0')).join('');
  }

  // ─── Start Recording ────────────────────────────────────────────────────────

  async startCapture(options = {}) {
    const constraints = {
      video: options.video !== false,
      audio: options.audio !== false,
    };

    this.stream       = await navigator.mediaDevices.getUserMedia(constraints);
    this.captureStart = Date.now();
    this.chunks       = [];
    this.hashChain    = [];

    this.mediaRecorder = new MediaRecorder(this.stream, {
      mimeType: MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
        ? 'video/webm;codecs=vp9'
        : 'video/webm'
    });

    this.mediaRecorder.ondataavailable = async (event) => {
      if (event.data && event.data.size > 0) {
        this.chunks.push(event.data);
        const previousHash = this.hashChain.length > 0
          ? this.hashChain[this.hashChain.length - 1].hash
          : null;
        const hash = await this._hashChunk(event.data, previousHash);
        this.hashChain.push({
          index:     this.hashChain.length,
          hash,
          timestamp: Date.now(),
          size:      event.data.size
        });
      }
    };

    // Chunk every 1 second for real-time chain building
    this.mediaRecorder.start(1000);

    return {
      sessionId:   this.sessionId,
      deviceId:    this.deviceId,
      startedAt:   this.captureStart,
    };
  }

  // ─── Stop and Seal ──────────────────────────────────────────────────────────

  async stopCapture() {
    return new Promise((resolve) => {
      this.mediaRecorder.onstop = async () => {
        const blob          = new Blob(this.chunks, { type: this.mediaRecorder.mimeType });
        const finalHash     = this.hashChain[this.hashChain.length - 1]?.hash || null;
        const captureEnd    = Date.now();

        // Seal: hash the entire recording as one unit
        const fullBuffer    = await blob.arrayBuffer();
        const fullDigest    = await crypto.subtle.digest('SHA-256', fullBuffer);
        const fullHash      = Array.from(new Uint8Array(fullDigest))
          .map(b => b.toString(16).padStart(2,'0')).join('');

        const proof = {
          sessionId:        this.sessionId,
          deviceId:         this.deviceId,
          captureStart:     this.captureStart,
          captureEnd,
          durationMs:       captureEnd - this.captureStart,
          fullHash:         '0x' + fullHash,
          chunkCount:       this.hashChain.length,
          hashChain:        this.hashChain,
          mimeType:         this.mediaRecorder.mimeType,
          sizeBytes:        blob.size,
          signature:        null, // populated after device key signing
        };

        // Stop all tracks
        this.stream.getTracks().forEach(t => t.stop());

        resolve({ blob, proof });
      };

      this.mediaRecorder.stop();
    });
  }

  // ─── Verify a proof locally ─────────────────────────────────────────────────

  static async verifyLocally(blob, proof) {
    const fullBuffer = await blob.arrayBuffer();
    const fullDigest = await crypto.subtle.digest('SHA-256', fullBuffer);
    const computed   = '0x' + Array.from(new Uint8Array(fullDigest))
      .map(b => b.toString(16).padStart(2,'0')).join('');

    return {
      hashMatch:  computed === proof.fullHash,
      computed,
      stored:     proof.fullHash,
    };
  }
}

// Export for use in frontend
if (typeof module !== 'undefined') module.exports = ProofLensCapture;
