import { SteleCompiler } from './compiler.js';

/**
 * SteleToSolidity
 * 
 * Compile a Stele proof program into Solidity require() statements
 * for on-chain verification in proofRegistry.sol.
 */
export class SteleToSolidity {
  /**
   * compile()
   * 
   * Convert Stele proof string into Solidity code.
   */
  static compile(steleCode) {
    const compiler = new SteleCompiler();
    let parsed;

    try {
      parsed = compiler.parse(steleCode);
    } catch (error) {
      throw new Error(`Stele parse error: ${error.message}`);
    }

    if (!parsed.proof) {
      throw new Error('No proof found in Stele code');
    }

    const proof = parsed.proof;
    const proofName = this.sanitizeName(proof.name || 'UnnamedProof');
    const lines = [];

    // Function header
    lines.push(`function verify${proofName}(bytes memory proofData) public pure returns (bool) {`);
    lines.push('');

    // Decode proof data
    lines.push('  // Decode proof payload');
    lines.push('  (');
    lines.push('    bytes32[] memory hashes,');
    lines.push('    uint256[] memory timestamps,');
    lines.push('    bytes[] memory seals,');
    lines.push('    string memory
