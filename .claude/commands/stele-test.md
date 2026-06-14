Run the Stele language pipeline smoke test and show results.

Execute this Node.js test:
```bash
cd /Users/jc/Documents/ProofLens && node --input-type=module << 'EOF'
import { stele } from './stele/index.js';

const PROGRAMS = {
  'L0 minimal': `
proof Session("l0-test") {
  at Time(1716422400000 ± 5000ms) from Clock("system-clock")
}`,
  'L1 full': `
proof Session("l1-test") {
  requires L1
  at Time(1716422400000 ± 200ms) from Clock("system-clock")
  at Place(37.774900°N, 122.419400°W ± 50m) from GPS("gps-api")
  captures Video(hash: "a3f8d2c1e9b076542f8d1c3e2a9b4567d8f0e1c2a3b4d5e6f7089abc1def2345")
    signed Device("ha-chip-abc1")
  attested Score(80) by Chip("ha-chip-v1") level L1
}`,
  'Bad hash': `
proof Session("bad-hash") {
  captures Video(hash: "tooshort") signed Device("ha-chip-x")
}`,
  'Level mismatch': `
proof Session("mismatch") {
  requires L2
  at Time(1716422400000 ± 2000ms) from Clock("system-clock")
}`,
};

const pkg = {
  sessionId: 'test', momentCount: 10,
  recordingHash: 'a3f8d2c1e9b076542f8d1c3e2a9b4567d8f0e1c2a3b4d5e6f7089abc1def2345',
  deviceKey: 'ha-chip-abc1-0123456789abcdef',
  chain: {
    moments: Array.from({length: 10}, (_, i) => ({
      timestamp: 1716422400000 + i*1000, timeSource: 'system-clock', trustScore: 82,
      location: { lat: 37.7749, lon: -122.4194, accuracy_m: 25, source: 'gps-api' },
      signature: { keyId: 'ha-chip-abc1', publicKeyHex: 'ha-chip-abc10123456789abcdef' },
    })),
  },
};

for (const [name, source] of Object.entries(PROGRAMS)) {
  try {
    const r = stele.run(source, pkg);
    const typeStr = r.typeErrors?.length ? `TYPE ERR: ${r.typeErrors[0]}` : `Level=${r.inferredLevel}`;
    console.log(`${r.valid ? '✓' : '✗'} ${name.padEnd(20)} score=${String(r.score).padEnd(4)} ${typeStr}`);
  } catch(e) {
    console.log(`✗ ${name.padEnd(20)} THREW: ${e.message}`);
  }
}

// Test compiler
const { compile, parse, typecheck } = stele;
const decls = parse(PROGRAMS['L1 full']);
const tc = typecheck(decls);
const sol = compile(decls, tc);
console.log('\nSolidity function signature:');
console.log(sol.split('\n').find(l => l.startsWith('function')));
console.log('\nAll tests done.');
EOF
```

Then tell me:
- Which tests passed / failed
- If anything is broken, fix it in the relevant file
- If all pass, suggest what to build next in the Stele language
