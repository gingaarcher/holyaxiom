/**
 * ProofLens — Storage Layer
 *
 * Abstraction over storage backends.
 * Current:  localStorage (MVP)
 * Phase 2:  IPFS via web3.storage or Pinata
 * Phase 3:  Filecoin / Arweave for permanent storage
 *
 * The storage layer NEVER stores unencrypted private proofs
 * in remote storage without explicit user release.
 */

class ProofLensStorage {

  constructor() {
    this.backend = 'local'; // 'local' | 'ipfs' | 'arweave'
    this.ipfsGateway = 'https://w3s.link/ipfs/';
  }

  // ─── Save proof locally ──────────────────────────────────────────────────

  saveLocal(proof, blob) {
    const key = 'prooflens_vault_' + proof.sessionId;
    localStorage.setItem(key, JSON.stringify(proof));

    // Index
    const index = this._getIndex();
    if (!index.includes(proof.sessionId)) {
      index.unshift(proof.sessionId);
      localStorage.setItem('prooflens_vault_index', JSON.stringify(index));
    }

    // Also save blob as base64 if small enough (<50MB)
    if (blob && blob.size < 50 * 1024 * 1024) {
      const reader = new FileReader();
      reader.onloadend = () => {
        localStorage.setItem(key + '_blob', reader.result);
      };
      reader.readAsDataURL(blob);
    }

    return { backend: 'local', key };
  }

  // ─── Load proof ──────────────────────────────────────────────────────────

  loadProof(sessionId) {
    const raw = localStorage.getItem('prooflens_vault_' + sessionId);
    return raw ? JSON.parse(raw) : null;
  }

  loadBlob(sessionId) {
    return localStorage.getItem('prooflens_vault_' + sessionId + '_blob') || null;
  }

  // ─── List all proofs ─────────────────────────────────────────────────────

  listAll() {
    return this._getIndex().map(id => this.loadProof(id)).filter(Boolean);
  }

  // ─── Upload to IPFS (Phase 2) ────────────────────────────────────────────

  async uploadToIPFS(proof, blob, apiKey) {
    if (!apiKey) throw new Error('IPFS API key required');

    const formData = new FormData();
    formData.append('file', blob, proof.sessionId + '.webm');
    formData.append('meta', JSON.stringify(proof));

    // web3.storage compatible endpoint
    const res = await fetch('https://api.web3.storage/upload', {
      method:  'POST',
      headers: { Authorization: 'Bearer ' + apiKey },
      body:    formData,
    });

    if (!res.ok) throw new Error('IPFS upload failed: ' + res.statusText);

    const data = await res.json();
    const cid  = data.cid;

    // Update proof with IPFS CID
    proof.ipfsCid = cid;
    proof.ipfsUrl = this.ipfsGateway + cid;
    this.saveLocal(proof);

    return { cid, url: proof.ipfsUrl };
  }

  // ─── Export proof package ────────────────────────────────────────────────

  async exportProofPackage(sessionId) {
    const proof = this.loadProof(sessionId);
    if (!proof) throw new Error('Proof not found');

    const pkg = {
      version:   2,
      proof,
      exportedAt: Date.now(),
      standard:  'ProofLens/HolyAxiom v1',
    };

    const blob = new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href     = url;
    a.download = 'prooflens-proof-' + proof.fullHash?.slice(2, 10) + '.json';
    a.click();
    URL.revokeObjectURL(url);
  }

  // ─── Import proof package ────────────────────────────────────────────────

  async importProofPackage(file) {
    const text = await file.text();
    const pkg  = JSON.parse(text);

    if (pkg.version < 1 || !pkg.proof?.fullHash) {
      throw new Error('Invalid ProofLens package format');
    }

    this.saveLocal(pkg.proof, null);
    return pkg.proof;
  }

  // ─── Storage statistics ──────────────────────────────────────────────────

  stats() {
    const index      = this._getIndex();
    const proofs     = index.map(id => this.loadProof(id)).filter(Boolean);
    const totalBytes = proofs.reduce((acc, p) => acc + (p.sizeBytes || 0), 0);
    const lsUsed     = new Blob(Object.values(localStorage)).size;

    return {
      totalProofs:  proofs.length,
      totalSizeBytes: totalBytes,
      localStorageUsed: lsUsed,
      localStorageLimitMB: 5,
      ipfsProofs:   proofs.filter(p => p.ipfsCid).length,
      backend:      this.backend,
    };
  }

  // ─── Private ─────────────────────────────────────────────────────────────

  _getIndex() {
    return JSON.parse(localStorage.getItem('prooflens_vault_index') || '[]');
  }
}

// ─── Future: Arweave permanent storage ────────────────────────────────────────
//
// class ArweaveStorage {
//   async upload(proof, blob, wallet) { ... }
//   async retrieve(txId) { ... }
// }
//
// ─── Future: Filecoin deal storage ────────────────────────────────────────────
//
// class FilecoinStorage {
//   async makeDeal(proof, blob) { ... }
// }

const storage = new ProofLensStorage();

if (typeof module !== 'undefined') module.exports = { ProofLensStorage, storage };
