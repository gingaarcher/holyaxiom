Write or improve the HolyAxiom Solidity smart contracts.

Contracts live in `/Users/jc/Documents/ProofLens/contracts/`.
Target chain: **Base L2** (EVM-compatible, cheap gas, Coinbase-backed).
Solidity version: `^0.8.20`. Use OpenZeppelin where appropriate.

**Core concept:**
A ProofPackage produces a Merkle root over 30 Moments (one segment).
The segment root is submitted on-chain. To verify a proof, you only need the root + a Merkle path.

**What's likely already in contracts/ (check first):**
- ProofRegistry.sol or similar

**Stele-generated Solidity interface:**
The Stele compiler (`stele/src/compiler.js`) generates Solidity `require()` functions like:
```solidity
function verifyProof_sessionId(
    uint8    hardwareLevel, // 0=L0 1=L1 2=L2 3=L3
    uint256  timestamp,     // unix milliseconds
    int256   lat,           // latitude ×1e6
    int256   lon,           // longitude ×1e6
    uint32   accuracyM,     // GPS accuracy in metres
    bytes32  mediaHash,     // SHA-256 of recording
    address  deviceKey,     // signer public key
    uint8    trustScore     // 0-100
) public pure returns (bool)
```

**Your task:** Read existing contracts, then implement ONE of these:

1. **`contracts/ProofRegistry.sol`** — Main proof registration contract:
   ```solidity
   contract ProofRegistry {
     struct ProofRecord {
       bytes32 segmentRoot;   // Merkle root of 30 moments
       address deviceKey;     // which device signed
       uint256 timestamp;     // when first moment was captured
       uint8   hardwareLevel; // L0/L1/L2/L3 (0-3)
       uint8   trustScore;    // 0-100
       string  sessionId;     // off-chain reference
     }
     mapping(bytes32 => ProofRecord) public proofs; // root → record
     event ProofRegistered(bytes32 indexed root, address device, uint256 ts);
     function register(bytes32 root, address device, uint256 ts, uint8 level, uint8 score, string calldata sid) external;
     function verify(bytes32 root) external view returns (bool, ProofRecord memory);
   }
   ```

2. **`contracts/SteleVerifier.sol`** — On-chain Stele claim verification:
   - Takes the output of `stele/src/compiler.js` as a template
   - `verifyClaim(bytes32 proofRoot, uint8 level, uint256 ts, int256 lat, int256 lon, bytes32 mediaHash) → bool`
   - Looks up the registered proof, checks all claims against stored values
   - Emits `ClaimVerified(root, bool passed, string reason)`

3. **`contracts/ProofChallenge.sol`** — Dispute mechanism:
   - Anyone can challenge a registered proof within 7 days
   - Challenger submits contradictory evidence (different GPS, different timestamp)
   - Arbitration committee (multisig) resolves disputed proofs
   - Slashing mechanism: challenger posts bond, loses if challenge fails
   - `challenge(bytes32 root, bytes calldata evidence)`, `resolve(bytes32 root, bool valid)`

4. **`scripts/deploy.js`** — Hardhat deployment script:
   - Deploy ProofRegistry to Base Sepolia testnet
   - Verify on Basescan
   - Write deployed address to `holyaxiom-core/src/blockchain.js`
   - Log gas costs

Write complete Solidity. Follow Checks-Effects-Interactions pattern. Include NatSpec comments.
