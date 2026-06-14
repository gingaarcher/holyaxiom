# ProofLens Architecture

## Stack

| Layer | Technology |
|---|---|
| Smart Contract | Solidity on Base (Ethereum L2) |
| Frontend | Vanilla HTML/JS — no framework, fast, cryptographic aesthetic |
| Capture Engine | Web SubtleCrypto API — real-time SHA-256 hash chain |
| Auth | localStorage → Google OAuth (Phase 2) |
| Storage | localStorage (MVP) → IPFS (Phase 2) |
| Blockchain | Base mainnet / Base Sepolia (testnet) |

## Deployment Checklist

1. `npm install` in /ProofLens
2. Deploy `proofRegistry.sol` to Base Sepolia: `npm run deploy`
3. Copy deployed address into `blockchain.js` → `CONTRACT_ADDRESS`
4. Serve frontend: `npm run dev`
5. Open http://localhost:3000/login.html

## Key Files

| File | Purpose |
|---|---|
| contracts/proofRegistry.sol | The blockchain truth registry |
| backend/capture.js | Real-time hashing engine |
| backend/blockchain.js | Base network integration |
| backend/auth.js | User authentication |
| frontend/index.html | Public visions feed |
| frontend/vault.html | Record + private vault |
| frontend/blockchain.html | Hash verification |
| frontend/login.html | Login/signup |
| frontend/dev.html | Admin dashboard (gingaarcher11@gmail.com) |

## Data Flow

```
User hits Record →
  capture.js starts MediaRecorder →
  Every 1s: chunk hashed (SHA-256 + previous hash) →
  User stops →
  Full recording hashed →
  Proof object created →
  Stored in localStorage vault →
  User clicks CHAIN →
  blockchain.js submits hash + signature to Base →
  ProofRegistry.sol stores on-chain →
  User clicks PUBLISH →
  Proof appears in public feed
```

## Contract Address (update after deploy)
Base Sepolia: `TBD`
Base Mainnet: `TBD`
