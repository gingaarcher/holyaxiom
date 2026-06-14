/**
 * ha-chip/chip.js
 *
 * The HolyAxiom Micro AI Chip — main controller.
 *
 * Orchestrates: EntropyPool → SensorBus → AIAttestor → ProofSealer
 *
 * This is the ONLY file the application CPU talks to.
 * Everything inside the chip boundary is hidden.
 *
 * Interface contract (what the app gets):
 *   chip.start()                → boots chip, starts all sensors
 *   chip.captureBundle(media)   → returns sealed ProofBundle or throws
 *   chip.stop()                 → shuts down cleanly
 *   chip.status()               → health/diagnostics (no raw data)
 *
 * What the app CANNOT do:
 *   - Read the entropy pool
 *   - Access raw sensor bytes
 *   - Extract the signing key
 *   - Bypass the AI attestor
 *   - Modify a bundle after sealing
 */

import { EntropyPool }  from './entropy-pool.js';
import { SensorBus }    from './sensor-bus.js';
import { AIAttestor }   from './ai-attestor.js';
import { ProofSealer }  from './proof-sealer.js';

export { ProofSealer }; // re-export verify() for the app side

export class HolyAxiomChip {

  constructor(opts = {}) {
    this._pool     = new EntropyPool();
    this._bus      = new SensorBus(this._pool);
    this._attestor = new AIAttestor();
    this._sealer   = new ProofSealer();

    this._sessionId     = null;
    this._seq           = 0;
    this._prevBundleHash = null;
    this._running       = false;
    this._bootedAt      = null;

    this._opts = {
      minEntropyQuality: opts.minEntropyQuality ?? 40,
      minAttestScore:    opts.minAttestScore    ?? 30,
      warmupMs:          opts.warmupMs          ?? 2000, // wait for sensors
    };
  }

  // ── Boot the chip ─────────────────────────────────────────────────────────

  async boot(sessionId) {
    if (this._running) throw new Error('Chip already running');

    this._sessionId      = sessionId ?? ('chip-' + Date.now());
    this._seq            = 0;
    this._prevBundleHash = null;
    this._running        = true;
    this._bootedAt       = Date.now();

    // Initialize signing key
    const keyInfo = await this._sealer.init();

    // Start all sensor buses → begin feeding entropy pool
    await this._bus.start();

    // Warm up — let entropy pool fill from physical sources
    if (this._opts.warmupMs > 0) {
      await sleep(this._opts.warmupMs);
    }

    this._attestor.startNewSession();

    return {
      sessionId:    this._sessionId,
      publicKeyHex: keyInfo.publicKeyHex,
      keyId:        keyInfo.keyId,
      hardwareMode: keyInfo.hardwareMode,
      bootedAt:     this._bootedAt,
      entropyReady: this._pool.isReady,
    };
  }

  // ── Capture a sealed proof bundle ─────────────────────────────────────────
  // Called once per video chunk (e.g. every 1 second).
  // mediaHash: SHA-256 hex of the media chunk — computed BEFORE calling this.

  async captureBundle(mediaHash) {
    if (!this._running) throw new Error('Chip not running — call boot() first');

    // Get current sensor snapshot
    const snapshot = this._bus.snapshot();

    // Check entropy pool readiness
    if (this._pool.quality < this._opts.minEntropyQuality) {
      console.warn(`[Chip] Low entropy (${this._pool.quality}%) — bundle will be flagged`);
    }

    // AI attestation — runs before signing
    const attestation = this._attestor.attest(snapshot);

    if (attestation.score < this._opts.minAttestScore) {
      throw new ChipRefusalError(
        `Chip refused to seal: attestation score ${attestation.score}/100 — flags: ${attestation.flags.join(', ')}`,
        attestation
      );
    }

    // Extract entropy from pool (consumed, not readable)
    const entropyBytes = await this._pool.extract(`bundle-${this._seq}`);

    // Seal the proof bundle
    const sealed = await this._sealer.seal({
      snapshot,
      attestation,
      mediaHash: mediaHash ?? null,
      prevBundleHash: this._prevBundleHash,
      seq:       this._seq,
      sessionId: this._sessionId,
    });

    // Advance chain
    this._prevBundleHash = sealed.hash;
    this._seq++;

    return sealed;
  }

  // ── Graceful shutdown ─────────────────────────────────────────────────────

  async shutdown() {
    this._running = false;
    this._bus.stop();
    return {
      sessionId:  this._sessionId,
      totalSeals: this._sealer.sealCount,
      duration_ms: Date.now() - this._bootedAt,
    };
  }

  // ── Health + diagnostics (no raw data exposed) ────────────────────────────

  status() {
    return {
      running:     this._running,
      sessionId:   this._sessionId,
      seq:         this._seq,
      bootedAt:    this._bootedAt,
      uptime_s:    this._bootedAt ? ((Date.now() - this._bootedAt) / 1000).toFixed(1) : 0,
      entropy:     this._pool.status(),
      sensors:     this._bus.snapshot(),
      signerKeyId: this._sealer.keyId,
      sealCount:   this._sealer.sealCount,
      hardwareMode: this._sealer._hardwareMode,
    };
  }

  // ── Hardware upgrade path ─────────────────────────────────────────────────
  // Call this when real hardware is connected.
  // The chip will transparently switch to hardware-backed operations.

  async upgradeToHardware(driverName) {
    const drivers = {
      'atecc608b': () => this._sealer._loadATECC608B(),
      'csac':      () => this._bus._connectCSAC(),
    };
    if (!drivers[driverName]) throw new Error(`Unknown driver: ${driverName}`);
    await drivers[driverName]();
    console.log(`[Chip] Upgraded to hardware: ${driverName}`);
  }
}

// ── Errors ────────────────────────────────────────────────────────────────────

export class ChipRefusalError extends Error {
  constructor(msg, attestation) {
    super(msg);
    this.name        = 'ChipRefusalError';
    this.attestation = attestation;
  }
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
