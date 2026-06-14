/**
 * Stele Formatter
 *
 * Prints a Stele AST back to canonical, consistently-indented source.
 * Round-trips cleanly: parse(format(parse(src))) ≡ parse(src)
 *
 * AST shape (from parser.js):
 *   ProofDecl { sessionId, statements }
 *   RequiresStatement { type:'RequiresStatement', level }
 *   AtStatement      { type:'AtStatement', claim: TimeClaim|PlaceClaim, source:{kind,id} }
 *   CapturesStatement{ type:'CapturesStatement', media: VideoClaim|AudioClaim, device:{id} }
 *   AttestedStatement{ type:'AttestedStatement', score, chip, level }
 *
 *   TimeClaim  { type:'TimeClaim',  unixMs, toleranceMs }
 *   PlaceClaim { type:'PlaceClaim', lat, lon, toleranceM }
 *   VideoClaim { type:'VideoClaim', hash }
 *   AudioClaim { type:'AudioClaim', hash }
 */

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Format an array of ProofDecl nodes into canonical Stele source.
 * @param {ProofDecl[]} decls
 * @returns {string}
 */
export function format(decls) {
  return decls.map(d => formatDecl(d)).join('\n\n');
}

/**
 * Format a single ProofDecl node.
 */
export function formatDecl(decl) {
  const lines = [];
  lines.push(`proof Session("${esc(decl.sessionId)}") {`);
  for (const stmt of decl.statements) {
    const formatted = formatStatement(stmt);
    // Multi-line statements (e.g. captures + signed Device) get indented at block level
    formatted.split('\n').forEach((line, i) => {
      lines.push(i === 0 ? '  ' + line : '    ' + line);
    });
  }
  lines.push('}');
  return lines.join('\n');
}

// ── Statement formatters ──────────────────────────────────────────────────────

function formatStatement(stmt) {
  switch (stmt.type) {
    case 'RequiresStatement':  return formatRequires(stmt);
    case 'AtStatement':        return formatAt(stmt);
    case 'CapturesStatement':  return formatCaptures(stmt);
    case 'AttestedStatement':  return formatAttested(stmt);
    default:
      return `// unknown statement: ${stmt.type}`;
  }
}

function formatRequires(stmt) {
  return `requires ${stmt.level}`;
}

function formatAt(stmt) {
  const claim = stmt.claim;
  const src   = formatSource(stmt.source);
  if (claim.type === 'TimeClaim') {
    return `at Time(${claim.unixMs} ± ${claim.toleranceMs}ms) from ${src}`;
  }
  if (claim.type === 'PlaceClaim') {
    const latAbs = Math.abs(claim.lat);
    const lonAbs = Math.abs(claim.lon);
    const latDir = claim.lat >= 0 ? 'N' : 'S';
    const lonDir = claim.lon >= 0 ? 'E' : 'W';
    return `at Place(${latAbs.toFixed(6)}°${latDir}, ${lonAbs.toFixed(6)}°${lonDir} ± ${claim.toleranceM}m) from ${src}`;
  }
  return `// unknown at-claim: ${claim.type}`;
}

function formatCaptures(stmt) {
  const media  = stmt.media;
  const device = stmt.device?.id ? `\nsigned Device("${esc(stmt.device.id)}")` : '';
  if (media.type === 'VideoClaim') {
    const hash = media.hash ? `hash: "${media.hash}"` : '';
    return `captures Video(${hash})${device}`;
  }
  if (media.type === 'AudioClaim') {
    const hash = media.hash ? `hash: "${media.hash}"` : '';
    return `captures Audio(${hash})${device}`;
  }
  return `// unknown media: ${media.type}`;
}

function formatAttested(stmt) {
  const level = stmt.level ? ` level ${stmt.level}` : '';
  return `attested Score(${stmt.score}) by Chip("${esc(stmt.chip)}")${level}`;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatSource(src) {
  if (!src) return 'Clock("unknown")';
  return src.id ? `${src.kind}("${esc(src.id)}")` : src.kind;
}

function esc(s) {
  return String(s ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}
