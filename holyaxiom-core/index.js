/**
 * HolyAxiom Core — Public API
 *
 * The complete HolyAxiom stack in one import.
 *
 * Usage (browser ES module):
 *   import HolyAxiom from '/holyaxiom-core/index.js';
 *
 *   const session = new HolyAxiom.Session();
 *   await session.start();
 *   const proof = await session.stop();
 *
 *   const ok = await HolyAxiom.verify(proof);
 *   await HolyAxiom.submit(proof);   // → Base L2
 */

export { HolyAxiomSession, ProofPackage } from './src/session.js';
export { MomentChain, SEGMENT_SIZE }       from './src/chain.js';
export { Moment, MomentBuilder, MOMENT_VERSION } from './src/moment.js';
export { Verifier, verifier }              from './src/verify.js';
export { sha256Hex, chainHash, merkleRoot }from './src/crypto.js';
export { getHardware, setProvider }        from './src/hardware.js';

// ── Convenience default export ────────────────────────────────────────────────

import { HolyAxiomSession }  from './src/session.js';
import { verifier }          from './src/verify.js';
import { getHardware }       from './src/hardware.js';

const HolyAxiom = {
  Session:  HolyAxiomSession,
  verifier,
  getHardware,

  /** One-liner: verify a proof package */
  async verify(proofPackage) {
    return verifier.verifyChain(proofPackage.chain);
  },

  /** One-liner: get hardware info */
  async hardware() {
    const hw = await getHardware();
    return hw.getCapabilities();
  },
};

export default HolyAxiom;
