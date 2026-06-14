/**
 * Stele — Public API
 *
 * The HolyAxiom language for expressing cryptographic claims
 * about physical reality.
 *
 * Usage:
 *   import { stele } from './stele/index.js';
 *
 *   const result = stele.run(`
 *     proof Session("my-session") {
 *       at Time(1716422400000 ± 5000ms) from Clock("system-clock")
 *       at Place(37.7749°N, 122.4194°W ± 50m) from GPS("gps-api")
 *       captures Video(hash: "abc123...") signed Device("ha-chip-abc1")
 *       attested Score(70) by Chip("v1") level L1
 *     }
 *   `, proofPackage);
 *
 *   console.log(result.valid);   // true/false
 *   console.log(result.passed);  // ClaimResult[]
 *   console.log(result.failed);  // ClaimResult[]
 */

export { lex, TT, Token, LexError }                         from './src/lexer.js';
export { parse, ParseError, ProofDecl, TimeClaim, PlaceClaim, VideoClaim } from './src/parser.js';
export { typecheck, TypeChecker, TypeResult, TypeError }     from './src/typechecker.js';
export { interpret, Interpreter, ClaimResult, InterpretError } from './src/interpreter.js';
export { compile, Compiler, CompileError }                   from './src/compiler.js';
export { proofToStele, proofToSolidity }                     from './src/proof-to-stele.js';
export { format, formatDecl }                                from './src/formatter.js';
export { validate, ValidationResult, ValidationIssue }       from './src/validator.js';

import { parse }     from './src/parser.js';
import { typecheck } from './src/typechecker.js';
import { interpret } from './src/interpreter.js';
import { compile }   from './src/compiler.js';
import { proofToStele, proofToSolidity } from './src/proof-to-stele.js';
import { format }    from './src/formatter.js';
import { validate }  from './src/validator.js';

export const stele = {

  /** Lex → Parse → Typecheck → Interpret all in one call */
  run(source, proofPackage) {
    const decls     = parse(source);
    const typeResult = typecheck(decls);

    if (!typeResult.valid) {
      return {
        valid:         false,
        typeErrors:    typeResult.errors.map(e => e.message),
        typeWarnings:  typeResult.warnings.map(w => w.toString()),
        passed:        [],
        failed:        [],
        score:         0,
      };
    }

    const interpResult = interpret(decls, proofPackage);

    return {
      valid:        interpResult.valid,
      score:        interpResult.score,
      passed:       interpResult.passed,
      failed:       interpResult.failed,
      warnings:     interpResult.warnings,
      typeWarnings: typeResult.warnings.map(w => w.toString()),
      inferredLevel: typeResult.inferredLevel,
    };
  },

  /** Just parse — returns AST */
  parse,

  /** Just typecheck an AST */
  typecheck,

  /** Just interpret — you handle parse/typecheck yourself */
  interpret,

  /** Compile AST → Solidity source */
  compile,

  /** Convert a ProofPackage → Stele source string */
  proofToStele,

  /** Convert a ProofPackage → Solidity (full pipeline) */
  proofToSolidity,

  /** Format an AST back to canonical Stele source */
  format,

  /** Cross-statement validation (finds contradictions between claims) */
  validate,

  /** Generate a Stele program string from a ProofPackage (alias for proofToStele) */
  fromProof(pkg) {
    const m0  = pkg.chain?.moments?.[0];
    const ts  = m0?.timestamp ?? Date.now();
    const loc = m0?.location;
    const vid = pkg.recordingHash ?? pkg.summary?.chainRoot ?? 'unknown';
    const dev = pkg.deviceKey     ?? m0?.signature?.publicKeyHex ?? 'unknown-device';
    const sid = pkg.sessionId     ?? 'unknown-session';

    const latDir = (loc?.lat ?? 0) >= 0 ? 'N' : 'S';
    const lonDir = (loc?.lon ?? 0) >= 0 ? 'E' : 'W';
    const lat    = Math.abs(loc?.lat ?? 0).toFixed(6);
    const lon    = Math.abs(loc?.lon ?? 0).toFixed(6);
    const acc    = Math.ceil(loc?.accuracy_m ?? 100);
    const devId  = dev.slice(0, 16);

    return `// Stele proof — generated from ProofPackage
// HolyAxiom v1 — ${new Date().toISOString()}

proof Session("${sid}") {
  at Time(${ts} ± 1000ms) from Clock("${m0?.timeSource ?? 'system-clock'}")
  at Place(${lat}°${latDir}, ${lon}°${lonDir} ± ${acc}m) from GPS("${loc?.source ?? 'gps-api'}")
  captures Video(hash: "${vid.slice(0, 64)}") signed Device("${devId}")
  attested Score(${pkg.chain?.moments?.reduce((s,m) => s + (m.trustScore ?? 0), 0) / (pkg.momentCount || 1) | 0}) by Chip("ha-chip-v1") level L1
}
`;
  },
};

export default stele;
