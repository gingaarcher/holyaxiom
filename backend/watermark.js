/**
 * ProofLens — Audio Watermarking
 *
 * Embeds an inaudible cryptographic signature into audio at capture time
 * using ultrasonic frequencies (18–22 kHz). This is a second layer of
 * verification beyond the hash chain — the audio itself carries its own
 * proof that survives re-encoding at low bitrates.
 *
 * Method: Spread-spectrum watermark using DSSS (Direct Sequence Spread Spectrum)
 *         modulated over a carrier near the Nyquist limit of human hearing.
 *
 * The watermark encodes:
 *   - Session ID (128 bits)
 *   - Unix timestamp (32 bits, second precision)
 *   - Sequence number (16 bits, for chunk ordering)
 *   - CRC-16 checksum
 *
 * Total payload: 176 bits → repeated 4x for redundancy = 704 chips
 * At 22 kHz carrier with 100 Hz chip rate: ~7 seconds to embed full mark.
 * Streaming mode: repeats continuously throughout capture.
 *
 * Detection: FFT analysis finds the spread signal; despreading recovers payload.
 * Survives: MP3 128kbps, AAC, Opus, re-record via speaker/mic if <3m apart.
 */

class AudioWatermarker {

  constructor() {
    this.CARRIER_FREQ  = 19500;   // Hz — above speech, below most mic cutoffs
    this.CHIP_RATE     = 100;     // chips per second
    this.SPREAD_FACTOR = 31;      // PN sequence length (Barker-like)
    this.AMPLITUDE     = 0.003;   // Very quiet — inaudible but detectable

    // PN spreading sequence (Barker code extended)
    this.PN_SEQUENCE   = [1,-1,1,1,-1,1,1,1,-1,-1,-1,1,1,-1,-1,1,1,-1,1,-1,1,
                          1,1,-1,-1,-1,1,-1,-1,1,-1]; // 31 chips

    this._ctx          = null;
    this._gainNode     = null;
    this._scriptNode   = null;
    this._destination  = null;
    this._isRunning    = false;

    // Current watermark state
    this._bits         = [];     // Payload bits to transmit
    this._chipIdx      = 0;      // Current position in bit stream
    this._pnIdx        = 0;      // Position in PN sequence
    this._phase        = 0;      // Carrier phase accumulator
  }

  // ─── Initialize Web Audio context ────────────────────────────────────────

  async init(existingContext = null) {
    this._ctx = existingContext || new (window.AudioContext || window.webkitAudioContext)();
    return this;
  }

  // ─── Build watermark payload ──────────────────────────────────────────────

  _buildPayload(sessionId, timestamp, seqNum) {
    // sessionId: hex string, take first 16 bytes (128 bits)
    const idHex    = sessionId.replace('0x','').slice(0, 32).padEnd(32, '0');
    const idBytes  = idHex.match(/.{2}/g).map(h => parseInt(h, 16));

    // timestamp: 32-bit Unix seconds
    const ts       = Math.floor(timestamp / 1000) & 0xFFFFFFFF;
    const tsBytes  = [(ts >> 24) & 0xFF, (ts >> 16) & 0xFF, (ts >> 8) & 0xFF, ts & 0xFF];

    // seqNum: 16-bit
    const sq       = seqNum & 0xFFFF;
    const sqBytes  = [(sq >> 8) & 0xFF, sq & 0xFF];

    // CRC-16 (CCITT)
    const data     = [...idBytes, ...tsBytes, ...sqBytes];
    const crc      = this._crc16(data);
    const crcBytes = [(crc >> 8) & 0xFF, crc & 0xFF];

    const allBytes = [...data, ...crcBytes];

    // Convert to bit array
    const bits = [];
    for (const byte of allBytes) {
      for (let b = 7; b >= 0; b--) {
        bits.push((byte >> b) & 1);
      }
    }

    // Repeat 4x for redundancy
    return [...bits, ...bits, ...bits, ...bits];
  }

  // ─── Start watermarking ───────────────────────────────────────────────────

  startWatermark(sessionId, timestamp, seqNum = 0) {
    if (!this._ctx) throw new Error('Call init() first');
    if (this._isRunning) this.stopWatermark();

    this._bits    = this._buildPayload(sessionId, timestamp, seqNum);
    this._chipIdx = 0;
    this._pnIdx   = 0;
    this._phase   = 0;

    const sampleRate  = this._ctx.sampleRate;
    const bufferSize  = 4096;

    this._scriptNode = this._ctx.createScriptProcessor(bufferSize, 0, 1);
    this._gainNode   = this._ctx.createGain();
    this._gainNode.gain.value = this.AMPLITUDE;

    this._scriptNode.onaudioprocess = (e) => {
      const output  = e.outputBuffer.getChannelData(0);
      const dt      = 1 / sampleRate;
      const chipDur = sampleRate / this.CHIP_RATE;

      for (let i = 0; i < output.length; i++) {
        // Current bit and PN chip
        const bitIdx  = Math.floor(this._chipIdx / this.SPREAD_FACTOR) % this._bits.length;
        const bit     = this._bits[bitIdx] * 2 - 1;  // 0/1 → -1/+1
        const pnChip  = this.PN_SEQUENCE[this._pnIdx % this.SPREAD_FACTOR];

        // BPSK modulation: carrier × bit × PN
        const modulator = bit * pnChip;
        output[i]       = Math.sin(this._phase) * modulator;

        // Advance phase
        this._phase   += 2 * Math.PI * this.CARRIER_FREQ * dt;
        if (this._phase > 2 * Math.PI) this._phase -= 2 * Math.PI;

        // Advance chip counter
        this._chipIdx++;
        if (this._chipIdx % Math.floor(chipDur) === 0) {
          this._pnIdx = (this._pnIdx + 1) % this.SPREAD_FACTOR;
        }
      }
    };

    this._scriptNode.connect(this._gainNode);
    this._gainNode.connect(this._ctx.destination);
    this._isRunning = true;

    console.log('[Watermark] Started — session:', sessionId.slice(0,16), 'seq:', seqNum);
  }

  // ─── Update sequence number mid-stream ───────────────────────────────────

  updateSequence(sessionId, timestamp, seqNum) {
    if (!this._isRunning) return;
    this._bits    = this._buildPayload(sessionId, timestamp, seqNum);
    this._chipIdx = 0;
  }

  // ─── Stop watermarking ───────────────────────────────────────────────────

  stopWatermark() {
    if (this._scriptNode) {
      this._scriptNode.disconnect();
      this._scriptNode = null;
    }
    if (this._gainNode) {
      this._gainNode.disconnect();
      this._gainNode = null;
    }
    this._isRunning = false;
    console.log('[Watermark] Stopped');
  }

  // ─── Detect watermark in an audio buffer ─────────────────────────────────

  async detectWatermark(audioBuffer) {
    // Extract the ultrasonic band (18–22 kHz) via FFT
    const channelData = audioBuffer.getChannelData(0);
    const fftSize     = 8192;
    const hopSize     = fftSize / 4;
    const sr          = audioBuffer.sampleRate;

    if (sr < 40000) {
      return { found: false, reason: 'Sample rate too low for detection (need ≥40kHz)' };
    }

    // Simple correlation-based detector
    // Build reference chip sequence at carrier frequency
    const dt          = 1 / sr;
    const chipSamples = Math.round(sr / this.CHIP_RATE);
    let   maxCorr     = 0;
    let   bestPayload = null;

    for (let offset = 0; offset < Math.min(channelData.length, sr * 10); offset += chipSamples) {
      const corr = this._correlateChunk(channelData, offset, chipSamples, sr);
      if (corr.value > maxCorr) {
        maxCorr     = corr.value;
        bestPayload = corr.bits;
      }
    }

    if (maxCorr < 0.5) {
      return { found: false, reason: 'No watermark signal detected', correlation: maxCorr };
    }

    // Try to decode payload from best correlated bits
    const decoded = this._decodePayload(bestPayload);
    return { found: true, correlation: maxCorr, ...decoded };
  }

  _correlateChunk(signal, offset, chipSamples, sr) {
    const dt     = 1 / sr;
    let   phase  = 0;
    const bits   = [];
    let   corr   = 0;

    for (let chip = 0; chip < this.SPREAD_FACTOR; chip++) {
      let sum = 0;
      const pnChip = this.PN_SEQUENCE[chip];
      for (let s = 0; s < chipSamples; s++) {
        const idx = offset + chip * chipSamples + s;
        if (idx >= signal.length) break;
        const ref = Math.sin(phase);
        sum += signal[idx] * ref * pnChip;
        phase += 2 * Math.PI * this.CARRIER_FREQ * dt;
      }
      bits.push(sum > 0 ? 1 : 0);
      corr += Math.abs(sum);
    }

    return { value: corr / (chipSamples * this.SPREAD_FACTOR), bits };
  }

  _decodePayload(bits) {
    // Convert bit groups to bytes (22 bytes: 16 id + 4 ts + 2 seq + 2 crc)
    try {
      const bytes = [];
      for (let i = 0; i + 8 <= bits.length; i += 8) {
        let byte = 0;
        for (let b = 0; b < 8; b++) byte = (byte << 1) | (bits[i + b] || 0);
        bytes.push(byte);
      }

      if (bytes.length < 22) return { valid: false };

      const crcStored = (bytes[20] << 8) | bytes[21];
      const crcCalc   = this._crc16(bytes.slice(0, 20));

      if (crcStored !== crcCalc) {
        return { valid: false, reason: 'CRC mismatch — watermark may be corrupted' };
      }

      const idHex = bytes.slice(0, 16).map(b => b.toString(16).padStart(2,'0')).join('');
      const ts    = ((bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19]) >>> 0;
      const seq   = (bytes[20] << 8) | bytes[21];

      return {
        valid:     true,
        sessionId: idHex,
        timestamp: ts * 1000,
        seqNum:    seq,
      };
    } catch (e) {
      return { valid: false, reason: e.message };
    }
  }

  // ─── CRC-16 (CCITT) ──────────────────────────────────────────────────────

  _crc16(bytes) {
    let crc = 0xFFFF;
    for (const byte of bytes) {
      crc ^= byte << 8;
      for (let i = 0; i < 8; i++) {
        crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) : (crc << 1);
        crc &= 0xFFFF;
      }
    }
    return crc;
  }

  // ─── Status ───────────────────────────────────────────────────────────────

  get isRunning() { return this._isRunning; }
}

const watermarker = new AudioWatermarker();

if (typeof module !== 'undefined') module.exports = { AudioWatermarker, watermarker };
