/**
 * HolyAxiom — Blockchain Client
 *
 * MetaMask / EIP-1193 wallet integration for Base L2.
 * Submits proof chain roots to the ProofRegistry contract.
 *
 * Usage:
 *   import blockchain from './blockchain.js';
 *   await blockchain.connect();
 *   const tx = await blockchain.submitProof(proofPackage);
 */

import { ethers } from '/node_modules/ethers/dist/ethers.js';

// ── Network configuration ─────────────────────────────────────────────────────

const NETWORKS = {
  84532: {
    name:     'Base Sepolia',
    rpcUrl:   'https://sepolia.base.org',
    explorer: 'https://sepolia.basescan.org',
    chainHex: '0x14a34',
    isTestnet: true,
  },
  8453: {
    name:     'Base',
    rpcUrl:   'https://mainnet.base.org',
    explorer: 'https://basescan.org',
    chainHex: '0x2105',
    isTestnet: false,
  },
};

// Update these after running: npm run deploy
const CONTRACT_ADDRESSES = {
  84532: {
    ProofRegistry: null,   // fill in after: npm run deploy
    ProofNFT:      null,
  },
  8453: {
    ProofRegistry: null,   // fill in after: npm run deploy:mainnet
    ProofNFT:      null,
  },
};

// ── ABI (minimal — only functions used by the app) ───────────────────────────

const REGISTRY_ABI = [
  // Submit
  'function submitProof(bytes32 _hash, string _deviceId, uint256 _captureTimestamp, bytes _signature, uint8 _category, uint256 _chunkCount, uint256 _sizeBytes, string _mimeType) external payable',
  'function submitProofWithGeo(bytes32 _hash, string _deviceId, uint256 _captureTimestamp, bytes _signature, uint8 _category, uint256 _chunkCount, uint256 _sizeBytes, string _mimeType, int64 _lat, int64 _lon, uint32 _geoAccuracy) external payable',
  'function releaseProof(bytes32 _hash) external',
  'function mintProofNFT(bytes32 _hash) external',
  // Views
  'function verifyProof(bytes32 _hash) external view returns (bool exists, uint8 status, uint8 category, uint256 captureTimestamp, uint256 blockTimestamp, uint256 releaseTimestamp, address submitter, string deviceId, uint256 chunkCount, int256 submitterReputation, bool hasGeo, bool nftMinted)',
  'function totalProofs() external view returns (uint256)',
  'function getReputation(address) external view returns (int256)',
  'function SUBMIT_FEE() external view returns (uint256)',
  // Events
  'event ProofSubmitted(bytes32 indexed proofHash, address indexed submitter, uint8 category, uint256 captureTimestamp, uint256 blockTimestamp)',
  'event ProofNFTMinted(bytes32 indexed proofHash, uint256 tokenId)',
];

// ProofRegistry.Category enum
const Category = { PERSONAL: 0, JOURNALISTIC: 1, LEGAL: 2, SCIENTIFIC: 3, COMMERCIAL: 4 };
export { Category };

// ── BlockchainClient ──────────────────────────────────────────────────────────

class BlockchainClient extends EventTarget {

  constructor() {
    super();
    this.provider   = null;   // ethers.BrowserProvider
    this.signer     = null;   // ethers.JsonRpcSigner
    this.registry   = null;   // ethers.Contract (ProofRegistry)
    this.address    = null;   // connected wallet address
    this.chainId    = null;   // current chain ID
    this.connected  = false;
  }

  // ── Connection ──────────────────────────────────────────────────────────────

  /**
   * Connect to the injected wallet (MetaMask / Coinbase Wallet / etc).
   * Resolves to { address, chainId, network }.
   * Rejects if no wallet is detected or user denies.
   */
  async connect() {
    if (!window.ethereum) {
      throw new Error('No Web3 wallet detected. Install MetaMask or Coinbase Wallet.');
    }

    this.provider = new ethers.BrowserProvider(window.ethereum);

    // Request accounts
    await this.provider.send('eth_requestAccounts', []);
    this.signer   = await this.provider.getSigner();
    this.address  = await this.signer.getAddress();

    const network   = await this.provider.getNetwork();
    this.chainId    = Number(network.chainId);
    this.connected  = true;

    // Wire up account/chain change listeners
    window.ethereum.on('accountsChanged', (accounts) => {
      this.address = accounts[0] ?? null;
      this.connected = !!this.address;
      this._emit('accountChanged', { address: this.address, connected: this.connected });
    });

    window.ethereum.on('chainChanged', (chainHex) => {
      this.chainId = parseInt(chainHex, 16);
      this._loadContract();
      this._emit('chainChanged', { chainId: this.chainId, network: this._networkInfo() });
    });

    this._loadContract();
    this._emit('connected', { address: this.address, chainId: this.chainId, network: this._networkInfo() });

    return { address: this.address, chainId: this.chainId, network: this._networkInfo() };
  }

  async disconnect() {
    this.provider  = null;
    this.signer    = null;
    this.registry  = null;
    this.address   = null;
    this.chainId   = null;
    this.connected = false;
    this._emit('disconnected', {});
  }

  // ── Network management ──────────────────────────────────────────────────────

  /**
   * Switch the wallet to Base Sepolia (testnet=true) or Base Mainnet.
   */
  async switchToBase(preferTestnet = true) {
    const target = preferTestnet ? NETWORKS[84532] : NETWORKS[8453];
    if (!window.ethereum) throw new Error('No wallet');

    try {
      await window.ethereum.request({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: target.chainHex }],
      });
    } catch (err) {
      // Chain not added yet — add it
      if (err.code === 4902) {
        await window.ethereum.request({
          method: 'wallet_addEthereumChain',
          params: [{
            chainId: target.chainHex,
            chainName: target.name,
            rpcUrls: [target.rpcUrl],
            nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
            blockExplorerUrls: [target.explorer],
          }],
        });
      } else {
        throw err;
      }
    }

    this.chainId = preferTestnet ? 84532 : 8453;
    this._loadContract();
  }

  isOnBase() {
    return this.chainId === 84532 || this.chainId === 8453;
  }

  // ── Proof submission ────────────────────────────────────────────────────────

  /**
   * Submit a proof package to ProofRegistry.
   *
   * @param {object}  pkg   - ProofPackage (or its blockchainPayload() result)
   * @param {object}  opts  - { category, withGeo, onStatus }
   * @returns {object}      - { txHash, blockNumber, chainRoot, explorerUrl }
   */
  async submitProof(pkg, opts = {}) {
    this._requireConnected();
    this._requireBase();

    const contractAddr = this._getRegistryAddress();
    if (!contractAddr) {
      throw new Error(
        `ProofRegistry not deployed on ${this._networkInfo().name} yet.\n` +
        'Run: npm run deploy   (then add the address to blockchain.js)'
      );
    }

    const payload = typeof pkg.blockchainPayload === 'function'
      ? pkg.blockchainPayload()
      : pkg;

    // Derive bytes32 hash from chainRoot
    const hashBytes32 = this._chainRootToBytes32(payload.chainRoot ?? payload.sessionId);

    // Sign the chain root with the wallet — proves wallet owner endorses this proof
    const sigMsg    = payload.chainRoot ?? payload.sessionId;
    opts.onStatus?.('Requesting signature…');
    const signature = await this.signer.signMessage(sigMsg);

    // Category
    const category  = opts.category ?? Category.PERSONAL;

    // Timestamps: contract expects seconds
    const captureTs = Math.floor((payload.startTime ?? Date.now()) / 1000);

    // Get submit fee from contract
    const fee = await this.registry.SUBMIT_FEE();

    const location = payload.location ?? pkg?.chain?.moments?.[0]?.location ?? null;

    let tx;
    opts.onStatus?.('Sending transaction…');

    if (opts.withGeo && location?.lat != null) {
      const latFixed = BigInt(Math.round(location.lat * 1e6));
      const lonFixed = BigInt(Math.round(location.lon * 1e6));
      const accuracy = Math.round(location.accuracy_m ?? 100);

      tx = await this.registry.submitProofWithGeo(
        hashBytes32,
        payload.deviceKey?.slice(0, 40) ?? payload.sessionId ?? 'unknown',
        captureTs,
        ethers.getBytes(signature),
        category,
        payload.momentCount  ?? 0,
        0,                         // sizeBytes unknown in browser
        'video/webm',
        latFixed,
        lonFixed,
        accuracy,
        { value: fee }
      );
    } else {
      tx = await this.registry.submitProof(
        hashBytes32,
        payload.deviceKey?.slice(0, 40) ?? payload.sessionId ?? 'unknown',
        captureTs,
        ethers.getBytes(signature),
        category,
        payload.momentCount ?? 0,
        0,
        'video/webm',
        { value: fee }
      );
    }

    opts.onStatus?.('Waiting for confirmation…');
    const receipt = await tx.wait(1);

    const network  = this._networkInfo();
    const result   = {
      txHash:      receipt.hash,
      blockNumber: receipt.blockNumber,
      chainRoot:   payload.chainRoot,
      explorerUrl: `${network.explorer}/tx/${receipt.hash}`,
      gasUsed:     receipt.gasUsed?.toString(),
      fee:         ethers.formatEther(fee),
    };

    this._emit('proofSubmitted', result);
    return result;
  }

  // ── On-chain read ───────────────────────────────────────────────────────────

  /**
   * Check if a proof exists on-chain and return its status.
   * Works without a connected wallet (uses public RPC).
   */
  async checkProof(chainRoot) {
    const contractAddr = this._getRegistryAddress();
    if (!contractAddr) return { exists: false, onChain: false, reason: 'Contract not deployed' };

    try {
      const provider  = this.provider ?? new ethers.JsonRpcProvider(
        NETWORKS[this.chainId ?? 84532]?.rpcUrl ?? NETWORKS[84532].rpcUrl
      );
      const contract  = new ethers.Contract(contractAddr, REGISTRY_ABI, provider);
      const hashBytes = this._chainRootToBytes32(chainRoot);
      const result    = await contract.verifyProof(hashBytes);

      const statusMap = { 0: 'PRIVATE', 1: 'RELEASED', 2: 'CHALLENGED', 3: 'INVALIDATED' };
      return {
        exists:        result[0],
        onChain:       result[0],
        status:        statusMap[Number(result[1])] ?? 'UNKNOWN',
        category:      Number(result[2]),
        captureTs:     Number(result[3]),
        blockTs:       Number(result[4]),
        releaseTs:     Number(result[5]),
        submitter:     result[6],
        deviceId:      result[7],
        momentCount:   Number(result[8]),
        reputation:    Number(result[9]),
        hasGeo:        result[10],
        nftMinted:     result[11],
      };
    } catch (err) {
      return { exists: false, onChain: false, reason: err.message };
    }
  }

  /**
   * Release a proof from PRIVATE to RELEASED status.
   */
  async releaseProof(chainRoot) {
    this._requireConnected();
    this._requireBase();
    const hashBytes = this._chainRootToBytes32(chainRoot);
    const tx        = await this.registry.releaseProof(hashBytes);
    return tx.wait(1);
  }

  /**
   * Mint the proof as an NFT (must be RELEASED first).
   */
  async mintNFT(chainRoot) {
    this._requireConnected();
    this._requireBase();
    const hashBytes = this._chainRootToBytes32(chainRoot);
    const tx        = await this.registry.mintProofNFT(hashBytes);
    const receipt   = await tx.wait(1);
    const network   = this._networkInfo();
    return {
      txHash:      receipt.hash,
      explorerUrl: `${network.explorer}/tx/${receipt.hash}`,
    };
  }

  // ── Balance / fee helpers ───────────────────────────────────────────────────

  async getBalance() {
    if (!this.provider || !this.address) return null;
    const balance = await this.provider.getBalance(this.address);
    return { wei: balance, eth: ethers.formatEther(balance) };
  }

  async getSubmitFee() {
    if (!this.registry) return { wei: 0n, eth: '0.001' };
    try {
      const fee = await this.registry.SUBMIT_FEE();
      return { wei: fee, eth: ethers.formatEther(fee) };
    } catch {
      return { wei: 0n, eth: '0.001' };
    }
  }

  async estimateGas(pkg) {
    if (!this.registry) return null;
    const payload     = typeof pkg.blockchainPayload === 'function' ? pkg.blockchainPayload() : pkg;
    const hashBytes32 = this._chainRootToBytes32(payload.chainRoot ?? 'test');
    try {
      const fee      = await this.registry.SUBMIT_FEE();
      const gasUnits = await this.registry.submitProof.estimateGas(
        hashBytes32, 'estimate', 0, '0x', 0, 0, 0, 'video/webm', { value: fee }
      );
      const feeData  = await this.provider.getFeeData();
      const gasCost  = gasUnits * (feeData.gasPrice ?? 1000000n);
      return { gasUnits: gasUnits.toString(), gasCostEth: ethers.formatEther(gasCost) };
    } catch {
      return null;
    }
  }

  // ── Total proofs on-chain ───────────────────────────────────────────────────

  async totalProofsOnChain() {
    if (!this._getRegistryAddress()) return null;
    try {
      const provider = this.provider ?? new ethers.JsonRpcProvider(NETWORKS[84532].rpcUrl);
      const contract = new ethers.Contract(this._getRegistryAddress(), REGISTRY_ABI, provider);
      return Number(await contract.totalProofs());
    } catch {
      return null;
    }
  }

  // ── Internal helpers ────────────────────────────────────────────────────────

  _loadContract() {
    const addr = this._getRegistryAddress();
    if (!addr || !this.signer) { this.registry = null; return; }
    this.registry = new ethers.Contract(addr, REGISTRY_ABI, this.signer);
  }

  _getRegistryAddress() {
    const addrs = CONTRACT_ADDRESSES[this.chainId];
    return addrs?.ProofRegistry ?? null;
  }

  _networkInfo() {
    return NETWORKS[this.chainId] ?? { name: `Chain ${this.chainId}`, explorer: '', isTestnet: false };
  }

  _chainRootToBytes32(chainRoot) {
    if (!chainRoot) return ethers.ZeroHash;
    const hex = chainRoot.replace(/^0x/, '');
    if (hex.length < 64) {
      // Pad short roots (e.g. sessionId strings → keccak256)
      return ethers.keccak256(ethers.toUtf8Bytes(chainRoot));
    }
    return '0x' + hex.slice(0, 64);
  }

  _requireConnected() {
    if (!this.connected || !this.signer) throw new Error('Wallet not connected. Call blockchain.connect() first.');
  }

  _requireBase() {
    if (!this.isOnBase()) {
      throw new Error(`Wrong network. Switch to Base (chain ${this.chainId} detected). Call blockchain.switchToBase().`);
    }
  }

  _emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }
}

// ── Singleton ─────────────────────────────────────────────────────────────────

export const blockchain = new BlockchainClient();
export default blockchain;
