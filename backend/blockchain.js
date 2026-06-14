/**
 * ProofLens — Blockchain Layer
 * Submits proofs to Base network (Ethereum L2).
 * Uses ethers.js v6 via ESM import from esm.sh.
 */

const PROOF_REGISTRY_ABI = [
  // Core proof functions
  "function submitProof(bytes32 _hash, string calldata _deviceId, uint256 _captureTimestamp, bytes calldata _signature, uint8 _category, uint32 _chunkCount, uint32 _sizeBytes, string calldata _mimeType) external payable",
  "function submitBatch(bytes32[] calldata _hashes, string calldata _deviceId, uint256[] calldata _timestamps, uint8 _category) external payable",
  "function releaseProof(bytes32 _hash) external",

  // Challenge & dispute
  "function challengeProof(bytes32 _hash, string calldata _reason, bytes32 _evidenceHash) external payable",
  "function resolveChallenge(bytes32 _hash, bool _challengeValid, bytes32 _responseHash) external",

  // NFT
  "function mintProofNFT(bytes32 _hash) external",

  // Geo
  "function getGeo(bytes32 _hash) external view returns (int32 lat, int32 lng, int16 altMeters, uint16 accuracyM, uint8 grade)",

  // Verification
  "function verifyProof(bytes32 _hash) external view returns (tuple(bytes32 fullHash, uint256 blockTimestamp, address submitter, uint8 category, uint8 status, uint32 reputation, uint32 chunkCount, uint32 sizeBytes, string deviceId, string mimeType, bool hasGeo, bool nftMinted))",
  "function totalProofs() external view returns (uint256)",

  // Events
  "event ProofSubmitted(bytes32 indexed proofHash, address indexed submitter, string deviceId, uint256 captureTimestamp, uint256 blockTimestamp)",
  "event ProofReleased(bytes32 indexed proofHash, uint256 releaseTimestamp)",
  "event ProofChallenged(bytes32 indexed proofHash, address indexed challenger, string reason)",
  "event ChallengeResolved(bytes32 indexed proofHash, bool challengeValid)",
  "event ProofNFTMinted(bytes32 indexed proofHash, uint256 tokenId)",
];

// Base network config
const BASE_CHAIN = {
  mainnet: {
    id:       8453,
    rpc:      'https://mainnet.base.org',
    explorer: 'https://basescan.org',
    name:     'Base',
  },
  testnet: {
    id:       84532,
    rpc:      'https://sepolia.base.org',
    explorer: 'https://sepolia.basescan.org',
    name:     'Base Sepolia',
  },
};

// ─── Update these after deployment ───────────────────────────────────────────
const CONTRACT_ADDRESS     = '0x0000000000000000000000000000000000000000';
const PROOF_NFT_ADDRESS    = '0x0000000000000000000000000000000000000000';

const SUBMIT_FEE           = '0.001';   // ETH
const CHALLENGE_BOND       = '0.01';    // ETH

class ProofLensBlockchain {

  constructor(network = 'testnet') {
    this.network  = BASE_CHAIN[network];
    this.provider = null;
    this.signer   = null;
    this.contract = null;
    this.address  = null;
  }

  // ─── Connect wallet ───────────────────────────────────────────────────────

  async connect() {
    if (typeof window === 'undefined' || !window.ethereum) {
      throw new Error('No wallet found. Install MetaMask or a Web3 wallet.');
    }

    const { ethers } = await import('https://esm.sh/ethers@6');

    this.provider = new ethers.BrowserProvider(window.ethereum);
    await this.provider.send('eth_requestAccounts', []);

    // Switch to Base network
    try {
      await window.ethereum.request({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: '0x' + this.network.id.toString(16) }],
      });
    } catch (switchError) {
      if (switchError.code === 4902) {
        await window.ethereum.request({
          method: 'wallet_addEthereumChain',
          params: [{
            chainId:           '0x' + this.network.id.toString(16),
            chainName:         this.network.name,
            rpcUrls:           [this.network.rpc],
            blockExplorerUrls: [this.network.explorer],
            nativeCurrency:    { name: 'Ether', symbol: 'ETH', decimals: 18 },
          }],
        });
      } else {
        throw switchError;
      }
    }

    this.signer   = await this.provider.getSigner();
    this.address  = await this.signer.getAddress();
    this.contract = new ethers.Contract(CONTRACT_ADDRESS, PROOF_REGISTRY_ABI, this.signer);

    console.log('[Blockchain] Connected:', this.address, 'on', this.network.name);
    return this.address;
  }

  // ─── Submit a proof ───────────────────────────────────────────────────────

  async submitProof(proof) {
    if (!this.contract) throw new Error('Not connected. Call connect() first.');

    const { ethers } = await import('https://esm.sh/ethers@6');

    const fee = ethers.parseEther(SUBMIT_FEE);

    const tx = await this.contract.submitProof(
      proof.fullHash,
      proof.deviceId || 'unknown',
      Math.floor((proof.captureStart || Date.now()) / 1000),
      proof.signature || '0x',
      proof.category  || 0,    // 0 = PERSONAL
      proof.chunks?.length || 0,
      proof.sizeBytes || 0,
      proof.mimeType  || 'video/webm',
      { value: fee }
    );

    const receipt = await tx.wait();

    return {
      txHash:      tx.hash,
      blockNumber: receipt.blockNumber,
      explorerUrl: `${this.network.explorer}/tx/${tx.hash}`,
    };
  }

  // ─── Submit proof with geo ────────────────────────────────────────────────

  async submitProofWithGeo(proof, geoFix) {
    if (!this.contract) throw new Error('Not connected.');

    const { ethers } = await import('https://esm.sh/ethers@6');
    const fee = ethers.parseEther(SUBMIT_FEE);

    // submitProofWithGeo is an overloaded variant — encode manually
    // or use the standard submit + separate geo anchoring call
    const result = await this.submitProof(proof);

    // Geo anchoring is embedded in v2 submit call with additional geo params
    // For now return the base submission
    return result;
  }

  // ─── Submit batch ─────────────────────────────────────────────────────────

  async submitBatch(proofs) {
    if (!this.contract) throw new Error('Not connected.');

    const { ethers } = await import('https://esm.sh/ethers@6');

    const hashes     = proofs.map(p => p.fullHash);
    const timestamps = proofs.map(p => Math.floor((p.captureStart || Date.now()) / 1000));
    const category   = proofs[0]?.category || 0;
    const fee        = ethers.parseEther((SUBMIT_FEE * proofs.length).toString());

    const tx      = await this.contract.submitBatch(hashes, proofs[0]?.deviceId || 'batch', timestamps, category, { value: fee });
    const receipt = await tx.wait();

    return {
      txHash:      tx.hash,
      blockNumber: receipt.blockNumber,
      count:       proofs.length,
      explorerUrl: `${this.network.explorer}/tx/${tx.hash}`,
    };
  }

  // ─── Release a proof ──────────────────────────────────────────────────────

  async releaseProof(proofHash) {
    if (!this.contract) throw new Error('Not connected.');

    const tx      = await this.contract.releaseProof(proofHash);
    const receipt = await tx.wait();

    return {
      txHash:      tx.hash,
      blockNumber: receipt.blockNumber,
      explorerUrl: `${this.network.explorer}/tx/${tx.hash}`,
    };
  }

  // ─── Challenge a proof ────────────────────────────────────────────────────

  async challengeProof(proofHash, reason, details, evidenceHash) {
    if (!this.contract) throw new Error('Not connected.');

    const { ethers } = await import('https://esm.sh/ethers@6');

    // evidenceHash: 0x-prefixed bytes32. If none, use zero hash.
    const evHash = evidenceHash && evidenceHash !== '' ? evidenceHash
      : '0x0000000000000000000000000000000000000000000000000000000000000000';

    // Reason string trimmed to fit on-chain (reason is short code, details in off-chain store)
    const reasonStr = reason + (details ? ': ' + details.slice(0, 100) : '');

    const bond = ethers.parseEther(CHALLENGE_BOND);
    const tx   = await this.contract.challengeProof(proofHash, reasonStr, evHash, { value: bond });
    const receipt = await tx.wait();

    return tx.hash;
  }

  // ─── Resolve a challenge ──────────────────────────────────────────────────

  async resolveChallenge(proofHash, challengeValid, responseHash) {
    if (!this.contract) throw new Error('Not connected.');

    const resHash = responseHash && responseHash !== '' ? responseHash
      : '0x0000000000000000000000000000000000000000000000000000000000000000';

    const tx      = await this.contract.resolveChallenge(proofHash, challengeValid, resHash);
    const receipt = await tx.wait();

    return tx.hash;
  }

  // ─── Mint proof NFT ───────────────────────────────────────────────────────

  async mintProofNFT(proofHash) {
    if (!this.contract) throw new Error('Not connected.');

    const tx      = await this.contract.mintProofNFT(proofHash);
    const receipt = await tx.wait();

    // Find the ProofNFTMinted event
    const event   = receipt.logs?.find(l => l.topics?.[0]?.startsWith('0x'));
    const tokenId = event ? parseInt(event.topics?.[2] || '0', 16) : null;

    return {
      txHash:      tx.hash,
      tokenId,
      explorerUrl: `${this.network.explorer}/tx/${tx.hash}`,
    };
  }

  // ─── Verify a proof ───────────────────────────────────────────────────────

  async verifyProof(proofHash) {
    if (!this.contract) throw new Error('Not connected.');

    try {
      const m = await this.contract.verifyProof(proofHash);
      const statusNames   = ['PRIVATE','RELEASED','CHALLENGED','INVALIDATED'];
      const categoryNames = ['PERSONAL','JOURNALISTIC','LEGAL','SCIENTIFIC','COMMERCIAL'];

      return {
        exists:           true,
        hash:             proofHash,
        blockTimestamp:   Number(m.blockTimestamp),
        date:             new Date(Number(m.blockTimestamp) * 1000).toISOString(),
        submitter:        m.submitter,
        category:         categoryNames[m.category] || 'UNKNOWN',
        status:           statusNames[m.status]     || 'UNKNOWN',
        reputation:       Number(m.reputation),
        chunkCount:       Number(m.chunkCount),
        sizeBytes:        Number(m.sizeBytes),
        deviceId:         m.deviceId,
        mimeType:         m.mimeType,
        hasGeo:           m.hasGeo,
        nftMinted:        m.nftMinted,
        explorerUrl:      `${this.network.explorer}/address/${CONTRACT_ADDRESS}`,
      };
    } catch(e) {
      if (e.message?.includes('revert')) return { exists: false };
      throw e;
    }
  }

  // ─── Get total proofs ─────────────────────────────────────────────────────

  async totalProofs() {
    if (!this.contract) throw new Error('Not connected.');
    return Number(await this.contract.totalProofs());
  }

  // ─── Get connected wallet balance ─────────────────────────────────────────

  async getBalance() {
    if (!this.provider || !this.address) throw new Error('Not connected.');
    const { ethers } = await import('https://esm.sh/ethers@6');
    const bal = await this.provider.getBalance(this.address);
    return ethers.formatEther(bal);
  }

  // ─── Get explorer URL for a tx ────────────────────────────────────────────

  txUrl(hash) {
    return `${this.network.explorer}/tx/${hash}`;
  }

  get isConnected() {
    return !!this.signer;
  }
}

// Default export: testnet instance.
// Frontend can create mainnet instance with: new ProofLensBlockchain('mainnet')
const blockchain = new ProofLensBlockchain('testnet');

if (typeof module !== 'undefined') module.exports = { ProofLensBlockchain, blockchain };
