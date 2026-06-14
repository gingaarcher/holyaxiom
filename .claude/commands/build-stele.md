Extend the Stele language for HolyAxiom.

Stele is a formal DSL for expressing cryptographic claims about physical reality. It lives in `/Users/jc/Documents/ProofLens/stele/`.

**Pipeline:** `source → lex() → parse() → typecheck() → interpret(proofPackage) → compile() → Solidity`

**What's already built:**
- `stele/src/lexer.js` — tokenizer (keywords, numbers, ±, °, strings, L0-L3)
- `stele/src/parser.js` — recursive descent → ProofDecl, AtStatement, CapturesStatement, AttestedStatement, RequiresStatement
- `stele/src/typechecker.js` — hardware level inference (L0/L1/L2/L3), validates tolerances, sources, coordinates
- `stele/src/interpreter.js` — evaluates claims against real ProofPackage, returns {valid, passed, failed, score}
- `stele/src/compiler.js` — compiles AST → Solidity require() statements
- `stele/src/proof-to-stele.js` — converts ProofPackage → Stele source → Solidity (full round-trip)
- `stele/index.js` — public API: `stele.run()`, `stele.compile()`, `proofToStele()`, `proofToSolidity()`

**Current Stele grammar:**
```
proof Session("id") {
  requires L0|L1|L2|L3
  at Time(unix_ms ± tol ms) from Clock|GPS|CSAC|NTP("id")
  at Place(lat°N|S, lon°E|W ± tol m) from GPS|IMU|Network("id")
  captures Video|Audio(hash: "64-hex") signed Device("id")
  attested Score(n) by Chip("id") level L0|L1|L2|L3
}
```

**Your task:** Read the existing source files first, then pick ONE of these extensions to implement completely:

1. **`stele/src/formatter.js`** — Pretty-print a Stele AST back to canonical source (for the playground Format button)

2. **`stele/src/validator.js`** — Cross-statement validation: detect contradictions (e.g. Place claim with RTK tolerance but only L0 hardware declared), validate hash lengths, check coordinate sanity in more detail

3. **`stele/tests/stele.test.js`** — Comprehensive test suite: lex/parse/typecheck/interpret/compile with edge cases (malformed input, boundary tolerances, all 4 hardware levels, error messages)

4. **`stele/src/extensions/audio-claim.js`** — Extend the language with `captures Audio(hash:"...", duration: 30s)` including duration tolerance (`±2s`) and MIME type declaration

5. **`stele/src/extensions/multi-witness.js`** — Multi-device witness syntax: `witnessed by [Device("A"), Device("B"), Device("C")] threshold 2` — quorum proofs

Write the complete file. No placeholders. No TODOs. Valid ES module.
