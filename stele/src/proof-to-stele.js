/**
 * Stele — proof-to-stele
 * Converts a ProofPackage from HolyAxiomSession into a Stele program string.
 */

export class ProofToStele {

  fromPackage(pkg) {
    const moments = pkg.chain?.moments ?? [];
    const m0      = moments[0];
    const sid     = pkg.sessionId ?? 'unknown-session';
    const ts      = m0?.timestamp ?? Date.now();
    const src     = m0?.timeSource ?? 'system-clock';
    const loc     = m0?.location ?? {};
    const lat     = loc.lat ?? 0;
    const lon     = loc.lon ?? 0;
    const acc     = Math.ceil(loc.accuracy_m ?? 100);
    const vid     = (pkg.recordingHash ?? pkg.summary?.chainRoot ?? '').slice(0, 64);
    const dev     = (pkg.deviceKey ?? m0?.signature?.keyId ?? 'unknown-device-key');
    const devId   = dev.slice(0, 32);

    const avgScore = moments.length > 0
      ? Math.round(moments.reduce((s, m) => s + (m.trustScore ?? 50), 0) / moments.length)
      : 50;

    const latAbs = Math.abs(lat).toFixed(6);
    const lonAbs = Math.abs(lon).toFixed(6);
    const latDir = lat >= 0 ? 'N' : 'S';
    const lonDir = lon >= 0 ? 'E' : 'W';

    const lines = [
      `proof Session("${sid}") {`,
      `  requires L0`,
      `  at Time(${ts} ± 1000ms) from Clock("${src}")`,
      `  at Place(${latAbs}°${latDir}, ${lonAbs}°${lonDir} ± ${acc}m) from GPS("${loc.source ?? 'gps-api'}")`,
    ];

    if (vid.length === 64) {
      lines.push(`  captures Video(hash: "${vid}") signed Device("${devId}")`);
    } else {
      lines.push(`  captures Video() signed Device("${devId}")`);
    }

    lines.push(`  attested Score(${avgScore}) by Chip("ha-chip-v1") level L1`);
    lines.push(`}`);

    return lines.join('\n');
  }
}

/**
 * Convert a ProofPackage to a Stele source string.
 * @param {object} pkg - ProofPackage
 * @returns {string} Stele source
 */
export function proofToStele(pkg) {
  return new ProofToStele().fromPackage(pkg);
}

/**
 * Convert a ProofPackage all the way to Solidity (full pipeline).
 * @param {object} pkg - ProofPackage
 * @returns {Promise<string>} Solidity source
 */
export async function proofToSolidity(pkg) {
  const { parse }     = await import('./parser.js');
  const { typecheck } = await import('./typechecker.js');
  const { compile }   = await import('./compiler.js');

  const source     = proofToStele(pkg);
  const decls      = parse(source);
  const typeResult = typecheck(decls);
  return compile(decls, typeResult);
}
