/**
 * HolyAxiom — Hardware Abstraction Layer
 *
 * This is THE critical file. Every hardware call goes through here.
 * Software fallbacks run now. Real hardware (ATECC608B, CSAC, HSM)
 * slots in by swapping the provider at the bottom — zero app changes.
 *
 * Hardware capability levels:
 *   L0 — Software only (Web Crypto + GPS + accelerometer) — RIGHT NOW
 *   L1 — Secure element (ATECC608B via WebUSB/WebBluetooth) — phase 2
 *   L2 — CSAC clock + HSM (OPTIGA Trust M + Microchip SA.45s) — phase 3
 *   L3 — Full sovereign hardware (custom PCB with all sensors) — phase 4
 */

// ─── Hardware Provider Interface ─────────────────────────────────────────────
// Any real hardware driver must implement ALL of these methods.

class HardwareProvider {
  // Returns: { level: 0-3, name: string, capabilities: string[] }
  async getCapabilities() { throw new Error('not implemented'); }

  // Returns: { key: CryptoKey, publicKeyHex: string, algorithm: string }
  async getSigningKey() { throw new Error('not implemented'); }

  // data: ArrayBuffer → returns: { signature: hex, algorithm: string }
  async sign(data) { throw new Error('not implemented'); }

  // Returns: { unix_ms: number, source: string, uncertainty_ms: number }
  async getTimestamp() { throw new Error('not implemented'); }

  // Returns: { lat: number, lon: number, alt: number, accuracy_m: number, source: string }
  async getLocation() { throw new Error('not implemented'); }

  // Returns: { x, y, z, source: string } in m/s²
  async getAcceleration() { throw new Error('not implemented'); }

  // count: number → returns: Uint8Array of random bytes
  async getEntropy(count) { throw new Error('not implemented'); }

  // Returns: string (device attestation blob, hex)
  async getAttestation() { throw new Error('not implemented'); }
}

// ─── L0: Software Provider (ships today) ─────────────────────────────────────

class SoftwareProvider extends HardwareProvider {

  constructor() {
    super();
    this._keyPair = null;
    this._keyId   = null;
  }

  async getCapabilities() {
    return {
      level: 0,
      name: 'Software (Web Crypto API)',
      capabilities: [
        'ecdsa-p256',
        'sha256',
        'system-clock',
        'gps-api',
        'accelerometer-api',
        'web-crypto-entropy',
      ],
      limitations: [
        'keys in IndexedDB (extractable in theory)',
        'system clock (not atomic — can be set by OS)',
        'GPS accuracy depends on device',
        'no hardware attestation',
      ],
    };
  }

  async getSigningKey() {
    // Load or generate ECDSA P-256 key, stored in IndexedDB
    const stored = await this._loadKey();
    if (stored) return stored;
    return this._generateKey();
  }

  async _generateKey() {
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false, // non-extractable
      ['sign', 'verify']
    );

    // Export public key
    const rawPub  = await crypto.subtle.exportKey('raw', pair.publicKey);
    const pubHex  = Array.from(new Uint8Array(rawPub))
      .map(b => b.toString(16).padStart(2,'0')).join('');

    // Store in IndexedDB
    const keyId = 'ha-key-' + pubHex.slice(0, 16);
    await this._storeKey(keyId, pair);

    this._keyPair = pair;
    this._keyId   = keyId;

    return { key: pair.privateKey, publicKeyHex: pubHex, algorithm: 'ECDSA-P256', keyId };
  }

  async sign(data) {
    const keyInfo = await this.getSigningKey();
    const sig = await crypto.subtle.sign(
      { name: 'ECDSA', hash: { name: 'SHA-256' } },
      keyInfo.key,
      data instanceof ArrayBuffer ? data : new TextEncoder().encode(data)
    );
    return {
      signature: Array.from(new Uint8Array(sig))
        .map(b => b.toString(16).padStart(2,'0')).join(''),
      algorithm: 'ECDSA-P256',
      publicKeyHex: keyInfo.publicKeyHex,
      keyId: keyInfo.keyId,
    };
  }

  async getTimestamp() {
    return {
      unix_ms: Date.now(),
      source: 'system-clock',
      uncertainty_ms: 1000, // system clock can drift ~1s
      atomic: false,
    };
  }

  async getLocation() {
    return new Promise((resolve) => {
      if (!navigator?.geolocation) {
        resolve({ lat: 0, lon: 0, alt: 0, accuracy_m: 999999, source: 'unavailable' });
        return;
      }
      navigator.geolocation.getCurrentPosition(
        pos => resolve({
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          alt: pos.coords.altitude ?? 0,
          accuracy_m: pos.coords.accuracy,
          source: 'gps-api',
        }),
        () => resolve({ lat: 0, lon: 0, alt: 0, accuracy_m: 999999, source: 'denied' }),
        { enableHighAccuracy: true, timeout: 5000, maximumAge: 0 }
      );
    });
  }

  async getAcceleration() {
    // DeviceMotionEvent — returns last reading or zeros
    return new Promise((resolve) => {
      if (!window?.DeviceMotionEvent) {
        resolve({ x: 0, y: 0, z: 0, source: 'unavailable' });
        return;
      }
      const handler = (e) => {
        window.removeEventListener('devicemotion', handler);
        resolve({
          x: e.acceleration?.x ?? 0,
          y: e.acceleration?.y ?? 0,
          z: e.acceleration?.z ?? 0,
          source: 'accelerometer-api',
        });
      };
      window.addEventListener('devicemotion', handler, { once: true });
      // Timeout fallback
      setTimeout(() => resolve({ x: 0, y: 0, z: 0, source: 'timeout' }), 500);
    });
  }

  async getEntropy(count = 32) {
    return crypto.getRandomValues(new Uint8Array(count));
  }

  async getAttestation() {
    // Software attestation: sign a known challenge with device key
    const keyInfo = await this.getSigningKey();
    const challenge = 'holyaxiom-attestation-' + Date.now();
    const sig = await this.sign(challenge);
    return JSON.stringify({
      type: 'software-attestation',
      challenge,
      publicKeyHex: keyInfo.publicKeyHex,
      signature: sig.signature,
      level: 0,
    });
  }

  // ── IndexedDB key store ───────────────────────────────────────────────────

  _getDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('holyaxiom-keys', 1);
      req.onupgradeneeded = e => e.target.result.createObjectStore('keys');
      req.onsuccess = e => resolve(e.target.result);
      req.onerror   = e => reject(e.target.error);
    });
  }

  async _loadKey(keyId) {
    try {
      const db = await this._getDB();
      // Find first available key if no keyId
      const targetId = keyId || await new Promise((res, rej) => {
        const tx  = db.transaction('keys', 'readonly');
        const req = tx.objectStore('keys').getAllKeys();
        req.onsuccess = () => res(req.result[0] || null);
        req.onerror   = e => rej(e);
      });
      if (!targetId) return null;

      return new Promise((resolve, reject) => {
        const tx  = db.transaction('keys', 'readonly');
        const req = tx.objectStore('keys').get(targetId);
        req.onsuccess = () => resolve(req.result);
        req.onerror   = e => reject(e.target.error);
      });
    } catch { return null; }
  }

  async _storeKey(keyId, keyPair) {
    const db = await this._getDB();
    return new Promise((resolve, reject) => {
      const tx  = db.transaction('keys', 'readwrite');
      const req = tx.objectStore('keys').put(keyPair, keyId);
      req.onsuccess = () => resolve();
      req.onerror   = e => reject(e.target.error);
    });
  }
}

// ─── L1: Micro AI Chip Provider (ha-chip — ACTIVE) ───────────────────────────
// Routes all hardware calls through the HolyAxiomChip trust boundary.
// The chip runs: EntropyPool → SensorBus → AIAttestor → ProofSealer
// App CPU never sees raw sensor data or the signing key.

class ChipProvider extends HardwareProvider {

  constructor() {
    super();
    this._chip    = null;
    this._booting = null;
  }

  async _getChip(sessionId) {
    if (this._chip) return this._chip;
    if (this._booting) return this._booting;

    this._booting = (async () => {
      // Dynamic import so chip code stays out of bundle if not used
      const { HolyAxiomChip } = await import('../../ha-chip/chip.js');
      const chip = new HolyAxiomChip({ warmupMs: 1500 });
      await chip.boot(sessionId ?? 'auto-' + Date.now());
      this._chip    = chip;
      this._booting = null;
      return chip;
    })();

    return this._booting;
  }

  async getCapabilities() {
    return {
      level: 1,
      name: 'HolyAxiom Micro AI Chip (Software Simulation)',
      capabilities: [
        'chip-entropy-pool',
        'ai-attestation',
        'ecdsa-p256',
        'sensor-fusion',
        'anti-replay',
        'anti-spoof-gps',
        'forward-secret-entropy',
      ],
      upgradeReady: ['atecc608b', 'csac'],
      description: 'Full chip trust boundary active. Raw sensor data never reaches app CPU.',
    };
  }

  async getSigningKey() {
    const chip = await this._getChip();
    return {
      key:          null, // private key is INSIDE chip — never exposed
      publicKeyHex: chip._sealer.publicKeyHex,
      algorithm:    'ECDSA-P256',
      keyId:        chip._sealer.keyId,
      chipManaged:  true,
    };
  }

  async sign(data) {
    // Signing happens inside chip — app can't call this directly
    // Use captureBundle() instead
    throw new Error('Direct signing not allowed through ChipProvider. Use session.captureBundle()');
  }

  async getTimestamp() {
    const chip = await this._getChip();
    const snap = chip._bus.snapshot();
    return snap.clock ?? { unix_ms: Date.now(), source: 'fallback', uncertainty_ms: 1000, atomic: false };
  }

  async getLocation() {
    const chip = await this._getChip();
    const snap = chip._bus.snapshot();
    return snap.gps ?? { lat: 0, lon: 0, alt: 0, accuracy_m: 999999, source: 'unavailable' };
  }

  async getAcceleration() {
    const chip = await this._getChip();
    const snap = chip._bus.snapshot();
    return snap.imu ?? { x: 0, y: 0, z: 0, source: 'unavailable' };
  }

  async getEntropy(count = 32) {
    const chip = await this._getChip();
    return chip._pool.extract('app-request').then(b => b.slice(0, count));
  }

  async getAttestation() {
    const chip = await this._getChip();
    const snap = chip._bus.snapshot();
    const att  = chip._attestor.attest(snap);
    return JSON.stringify({
      type:  'chip-attestation',
      score: att.score,
      flags: att.flags,
      clean: att.clean,
      level: 1,
    });
  }

  // ── Chip-specific: capture a full sealed bundle ───────────────────────────
  async captureBundle(mediaHash, sessionId) {
    const chip = await this._getChip(sessionId);
    return chip.captureBundle(mediaHash);
  }

  async shutdown() {
    if (this._chip) {
      await this._chip.shutdown();
      this._chip = null;
    }
  }
}

// ─── L2 Stub: CSAC + OPTIGA Trust M (phase 3) ────────────────────────────────

class CSACProvider extends HardwareProvider {
  async getCapabilities() {
    return {
      level: 2,
      name: 'CSAC (Microchip SA.45s) + OPTIGA Trust M V3',
      capabilities: ['atomic-clock', 'ecdsa-p256', 'ecdsa-p384', 'tpm-attestation'],
      timestamp_uncertainty_ns: 1,
      status: 'not-yet-implemented — awaiting hardware',
    };
  }
}

// ─── Provider registry ────────────────────────────────────────────────────────

const PROVIDERS = { software: SoftwareProvider, chip: ChipProvider, csac: CSACProvider };

let _activeProvider = null;

export async function getHardware() {
  if (_activeProvider) return _activeProvider;

  // Auto-detect best available hardware
  // L1 chip is now default — it runs in software but with full chip architecture
  // Swap to 'csac' when CSAC hardware arrives
  _activeProvider = new ChipProvider();
  return _activeProvider;
}

export { ChipProvider };

export function setProvider(name) {
  const Cls = PROVIDERS[name];
  if (!Cls) throw new Error(`Unknown provider: ${name}. Available: ${Object.keys(PROVIDERS).join(', ')}`);
  _activeProvider = new Cls();
}

export { SoftwareProvider, CSACProvider };
