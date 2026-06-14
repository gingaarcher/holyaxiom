Generate a demo ProofPackage and run the full HolyAxiom pipeline on it.

Do this step by step:

**Step 1 — Generate a realistic demo ProofPackage:**
Create a JavaScript object that represents a 60-second recording session in San Francisco.
Include: 60 moments (1 per second), realistic GPS readings with slight drift, varying trust scores (75-95), proper timestamps.

**Step 2 — Run Stele round-trip:**
```js
import { proofToSolidity, stele } from './stele/index.js';

const { stele: steleSource, solidity, level, warnings } = proofToSolidity(pkg);
console.log('Generated Stele:\n', steleSource);
console.log('Generated Solidity:\n', solidity);
console.log('Level:', level, '  Warnings:', warnings);
```

**Step 3 — Verify the proof:**
```js
const result = stele.run(steleSource, pkg);
console.log('Valid:', result.valid);
result.passed.forEach(r => console.log(' ✓', r.message));
result.failed.forEach(r => console.log(' ✗', r.message));
```

**Step 4 — Show what would go on-chain:**
Extract the `blockchainPayload()` equivalent — the segment Merkle root and proof metadata.

Run all of this now from: `/Users/jc/Documents/ProofLens`
Show me the full output including the generated Stele source and Solidity function.
Then tell me: is this proof strong enough to stand up in court? What's the weakest point?
