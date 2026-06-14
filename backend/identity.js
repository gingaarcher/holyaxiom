/**
 * ProofLens — Identity & Key Management
 *
 * Manages the user's cryptographic identity — the root key pair
 * that signs every Moment. This is the bridge between the web
 * product and HolyAxiom's Profiles (Patent III).
 *
 * Key storage:  IndexedDB (non-extractable private key via WebCrypto)
 * Key type:     ECDSA P-256
 * Future:       Hardware security key (YubiKey, Secure Enclave via FIDO2)
 */

class ProofLensIdentity {

  constructor() {
    this.DB_NAME    = 'prooflens-identity';
    this.KEY_STORE  = 'keys';
    this.db         = null;
  }

  // ─── Init ────────────────────────────────────────────────────────────────

  async init() {
    this.db = await this._openDB();
    return this;
  }

  _openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(this.DB_NAME, 1);
      req.onupgradeneeded = e => {
        e.target.result.createObjectStore(this.KEY_STORE);
      };
      req.onsuccess = e => resolve(e.target.result);
      req.onerror   = e => reject(e.target.error);
    });
  }

  // ─── Key generation ──────────────────────────────────────────────────────

  async generateKeyPair() {
    const keyPair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,         // non-extractable private key
      ['sign', 'verify']
    );

    // Export public key for sharing
    const pubKeyRaw  = await crypto.subtle.exportKey('raw', keyPair.publicKey);
    const pubKeyHex  = Array.from(new Uint8Array(pubKeyRaw))
      .map(b => b.toString(16).padStart(2,'0')).join('');
    const deviceId   = 'PL-' + pubKeyHex.slice(0, 32).toUpperCase();

    // Store keypair in IndexedDB
    await this._store('keypair', { privateKey: keyPair.privateKey, publicKey: keyPair.publicKey });
    await this._store('deviceId', deviceId);
    await this._store('pubKeyHex', pubKeyHex);
    await this._store('createdAt', Date.now());

    return { deviceId, pubKeyHex };
  }

  // ─── Sign a hash ─────────────────────────────────────────────────────────

  async sign(hexHash) {
    const keyPair = await this._load('keypair');
    if (!keyPair) throw new Error('No identity. Call generateKeyPair() first.');

    const data = new TextEncoder().encode(hexHash);
    const sig  = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      keyPair.privateKey,
      data
    );

    return '0x' + Array.from(new Uint8Array(sig))
      .map(b => b.toString(16).padStart(2,'0')).join('');
  }

  // ─── Verify a signature ──────────────────────────────────────────────────

  async verify(hexHash, hexSig, pubKeyHex) {
    const pubKeyBytes = new Uint8Array(pubKeyHex.match(/.{2}/g).map(h => parseInt(h, 16)));
    const pubKey      = await crypto.subtle.importKey(
      'raw', pubKeyBytes,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false, ['verify']
    );

    const sigBytes  = new Uint8Array(hexSig.replace('0x','').match(/.{2}/g).map(h => parseInt(h,16)));
    const data      = new TextEncoder().encode(hexHash);

    return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pubKey, sigBytes, data);
  }

  // ─── Get identity ────────────────────────────────────────────────────────

  async getIdentity() {
    const deviceId  = await this._load('deviceId');
    const pubKeyHex = await this._load('pubKeyHex');
    const createdAt = await this._load('createdAt');
    return deviceId ? { deviceId, pubKeyHex, createdAt } : null;
  }

  async hasIdentity() {
    const id = await this._load('keypair');
    return !!id;
  }

  // ─── Export identity card (public only) ──────────────────────────────────

  async exportIdentityCard() {
    const identity = await this.getIdentity();
    if (!identity) throw new Error('No identity');

    return {
      standard:   'ProofLens Identity v1',
      deviceId:   identity.deviceId,
      publicKey:  identity.pubKeyHex,
      createdAt:  identity.createdAt,
      // Private key NEVER exported — non-extractable by design
    };
  }

  // ─── Future: Hardware security key (FIDO2/WebAuthn) ──────────────────────
  //
  // async generateHardwareKey() {
  //   const credential = await navigator.credentials.create({
  //     publicKey: {
  //       challenge: crypto.getRandomValues(new Uint8Array(32)),
  //       rp: { name: 'ProofLens' },
  //       user: { id: new Uint8Array(16), name: 'user', displayName: 'ProofLens User' },
  //       pubKeyCredParams: [{ alg: -7, type: 'public-key' }], // ES256
  //       authenticatorSelection: { authenticatorAttachment: 'cross-platform' },
  //     }
  //   });
  //   // Store credential ID, use for signing
  // }

  // ─── Private IndexedDB helpers ────────────────────────────────────────────

  _store(key, value) {
    return new Promise((resolve, reject) => {
      const tx  = this.db.transaction(this.KEY_STORE, 'readwrite');
      const req = tx.objectStore(this.KEY_STORE).put(value, key);
      req.onsuccess = () => resolve();
      req.onerror   = e  => reject(e.target.error);
    });
  }

  _load(key) {
    return new Promise((resolve, reject) => {
      const tx  = this.db.transaction(this.KEY_STORE, 'readonly');
      const req = tx.objectStore(this.KEY_STORE).get(key);
      req.onsuccess = e => resolve(e.target.result ?? null);
      req.onerror   = e => reject(e.target.error);
    });
  }
}

const identity = new ProofLensIdentity();

if (typeof module !== 'undefined') module.exports = { ProofLensIdentity, identity };
