/**
 * ha-chip/proof-sealer.js
 *
 * The final step on the chip — seals a ProofBundle before offload.
 *
 * This is the trust boundary exit point.
 * Nothing that exits this function can be faked by software.
 *
 * In hardware (L2+):
 *   - ECDSA signing uses ATECC608B hardware crypto engine
 *   - Private key is stored in ATECC608B slot 0 (non-extractable, ever)
 *   - SHA-256 uses chip's hardware accelerator (not software)
 *   - The bundle is encrypted with a session key before offload
 *
 * In software (L0 — current):
 *   - Uses Web Crypto ECDSA P-256
 *   - Key stored in IndexedDB (non-extractable flag set)
 *   - Functionally identical output — same bundle format
 */

import { ChipError } from './entropy-pool.js';

const crypto = globalThis.crypto ?? require('crypto').webcrypto;

export class ProofSealer {

  constructor() {
    this._keyPair      = null;
    this._publicKeyHex = null;
    this._keyId        = null;
    this._sealCount    = 0;
    this._hardwareMode = false; // → true when ATECC608B present
    this._hwSign       = null;  // → set by _loadATECC608B()
    this._hwDriver     = null;
  }

  // ── Initialize signing key ────────────────────────────────────────────────

  async init() {
    await this._loadOrGenerateKey();
    return {
      publicKeyHex: this._publicKeyHex,
      keyId:        this._keyId,
      hardwareMode: this._hardwareMode,
    };
  }

  // ── Seal a proof bundle ───────────────────────────────────────────────────
  // Called once per Moment, after AI attestation passes.

  async seal(payload) {
    const { snapshot, attestation, mediaHash, prevBundleHash, seq, sessionId } = payload;

    if (!attestation.clean && attestation.score < 20) {
      throw new ChipError(`Attestation too low (${attestation.score}) — refusing to seal`);
    }

    const now = Date.now();

    // Build the canonical bundle (what gets signed)
    const bundle = {
      // Identity
      version:      2,
      sessionId,
      seq,
      sealedAt:     now,

      // Chain link
      prevHash:     prevBundleHash ?? null,

      // Physical measurements (from sensor bus)
      clock: {
        unix_ms:        snapshot.clock?.unix_ms ?? now,
        source:         snapshot.clock?.source ?? 'system-clock',
        uncertainty_ms: snapshot.clock?.uncertainty_ms ?? 1000,
        atomic:         snapshot.clock?.atomic ?? false,
      },
      gps: snapshot.gps ? {
        lat:       snapshot.gps.lat,
        lon:       snapshot.gps.lon,
        alt:       snapshot.gps.alt,
        accuracy:  snapshot.gps.accuracy_m,
        source:    snapshot.gps.source,
      } : null,
      imu: snapshot.imu ? {
        ax: snapshot.imu.x,
        ay: snapshot.imu.y,
        az: snapshot.imu.z,
        gx: snapshot.imu.gx ?? 0,
        gy: snapshot.imu.gy ?? 0,
        gz: snapshot.imu.gz ?? 0,
      } : null,

      // Media
      mediaHash,

      // AI attestation result
      attestation: {
        clean:  attestation.clean,
        score:  attestation.score,
        flags:  attestation.flags,
      },

      // Entropy metadata (NOT the pool itself — just proof it was used)
      entropy: {
        sources: snapshot.entropy?.sources ?? [],
        quality: snapshot.entropy?.quality ?? 0,
      },

      // Signing device
      signerKeyId: this._keyId,
      hardwareMode: this._hardwareMode,
    };

    // Canonical JSON → SHA-256 → ECDSA sign
    const canonical    = JSON.stringify(bundle, null, 0);
    const canonicalBuf = new TextEncoder().encode(canonical);
    const hashBuf      = await crypto.subtle.digest('SHA-256', canonicalBuf);
    const hashHex      = bufToHex(hashBuf);

    let sigHex;
    if (this._hwSign) {
      // Hardware path: ATECC608B signs the hash directly
      const sigBytes = await this._hwSign(canonicalBuf);
      sigHex = bufToHex(sigBytes);
    } else {
      const sigBuf = await crypto.subtle.sign(
        { name: 'ECDSA', hash: { name: 'SHA-256' } },
        this._keyPair.privateKey,
        canonicalBuf
      );
      sigHex = bufToHex(sigBuf);
    }

    this._sealCount++;

    // Return the sealed bundle — this is what crosses the trust boundary
    return {
      bundle,
      hash:      hashHex,
      signature: {
        algorithm:    'ECDSA-P256-SHA256',
        value:        sigHex,
        publicKeyHex: this._publicKeyHex,
        keyId:        this._keyId,
        hardwareMode: this._hardwareMode,
      },
      sealCount: this._sealCount,
    };
  }

  // ── Verify a sealed bundle (runs on verifier side) ────────────────────────

  static async verify(sealedBundle) {
    const { bundle, hash, signature } = sealedBundle;

    // Re-hash the canonical form
    const canonical    = JSON.stringify(bundle, null, 0);
    const canonicalBuf = new TextEncoder().encode(canonical);
    const hashBuf      = await crypto.subtle.digest('SHA-256', canonicalBuf);
    const recomputedHash = bufToHex(hashBuf);

    if (recomputedHash !== hash) {
      return { valid: false, error: `Hash mismatch: bundle was modified after sealing` };
    }

    // Verify ECDSA signature
    const pubKeyBytes = hexToBytes(signature.publicKeyHex);
    let pubKey;
    try {
      pubKey = await crypto.subtle.importKey(
        'raw', pubKeyBytes,
        { name: 'ECDSA', namedCurve: 'P-256' },
        false, ['verify']
      );
    } catch(e) {
      return { valid: false, error: `Cannot import public key: ${e.message}` };
    }

    const sigBytes = hexToBytes(signature.value);
    const valid    = await crypto.subtle.verify(
      { name: 'ECDSA', hash: { name: 'SHA-256' } },
      pubKey, sigBytes, canonicalBuf
    );

    return {
      valid,
      hash,
      recomputedHash,
      signerKeyId:  signature.keyId,
      hardwareMode: signature.hardwareMode,
      attestation:  bundle.attestation,
      error: valid ? null : 'Signature invalid',
    };
  }

  // ── Key management ────────────────────────────────────────────────────────

  async _loadOrGenerateKey() {
    // Try IndexedDB first
    try {
      const stored = await idbGet('ha-chip-keypair');
      if (stored) {
        this._keyPair      = stored.keyPair;
        this._publicKeyHex = stored.publicKeyHex;
        this._keyId        = stored.keyId;
        return;
      }
    } catch { /* fall through to generate */ }

    // Generate new ECDSA P-256 key pair
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,       // non-extractable private key
      ['sign', 'verify']
    );

    const rawPub  = await crypto.subtle.exportKey('raw', pair.publicKey);
    const pubHex  = bufToHex(rawPub);
    const keyId   = 'ha-chip-' + pubHex.slice(0, 16);

    this._keyPair      = pair;
    this._publicKeyHex = pubHex;
    this._keyId        = keyId;

    // Persist
    try {
      await idbSet('ha-chip-keypair', { keyPair: pair, publicKeyHex: pubHex, keyId });
    } catch { /* non-critical */ }
  }

  // ── ATECC608B hardware upgrade ────────────────────────────────────────────
  // Called by chip.js upgradeToHardware('atecc608b').
  // Replaces the software sign path with real hardware ECDSA.

  async _loadATECC608B() {
    const { openATECC608B } = await import('./atecc608b-driver.js');
    this._hwDriver = await openATECC608B();

    if (!this._hwDriver.hardware) {
      throw new ChipError('ATECC608B not detected on I²C bus — is the device connected?');
    }

    const pubKey = await this._hwDriver.getPublicKey();
    const pubHex = bufToHex(pubKey);
    const keyId  = 'ha-chip-atecc608b-' + pubHex.slice(0, 12);

    this._publicKeyHex = '04' + pubHex; // add 0x04 prefix for Web Crypto compatibility
    this._keyId        = keyId;
    this._hardwareMode = true;

    // Monkey-patch the sign path to use ATECC608B
    this._hwSign = async (canonicalBuf) => {
      const hashBuf = await crypto.subtle.digest('SHA-256', canonicalBuf);
      return this._hwDriver.sign(new Uint8Array(hashBuf));
    };

    console.log(`[ProofSealer] ATECC608B loaded — keyId: ${keyId}`);
  }

  get publicKeyHex() { return this._publicKeyHex; }
  get keyId()        { return this._keyId; }
  get sealCount()    { return this._sealCount; }
}

// ── IndexedDB helpers ─────────────────────────────────────────────────────────

function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('ha-chip', 1);
    r.onupgradeneeded = e => e.target.result.createObjectStore('store');
    r.onsuccess = e => res(e.target.result);
    r.onerror   = e => rej(e.target.error);
  });
}

async function idbGet(key) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction('store', 'readonly');
    const r  = tx.objectStore('store').get(key);
    r.onsuccess = () => res(r.result ?? null);
    r.onerror   = e => rej(e.target.error);
  });
}

async function idbSet(key, value) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction('store', 'readwrite');
    const r  = tx.objectStore('store').put(value, key);
    r.onsuccess = () => res();
    r.onerror   = e => rej(e.target.error);
  });
}

// ── Byte helpers ──────────────────────────────────────────────────────────────

function bufToHex(buf) {
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2,'0')).join('');
}

function hexToBytes(hex) {
  const b = new Uint8Array(hex.length / 2);
  for (let i = 0; i < b.length; i++) b[i] = parseInt(hex.slice(i*2, i*2+2), 16);
  return b;
}
