/**
 * Stele — Parser
 * Recursive-descent parser: Token[] → ProofDecl[]
 */

import { lex, TT } from './lexer.js';

export class ParseError extends Error {
  constructor(msg, loc = null) {
    super(`Parse error: ${msg}`);
    this.name = 'ParseError';
    this.loc  = loc;
  }
}

export class ProofDecl {
  constructor(sessionId, statements, loc) {
    this.sessionId  = sessionId;
    this.statements = statements;
    this.loc        = loc;
  }
}

export class TimeClaim {
  constructor(unixMs, toleranceMs) {
    this.type        = 'TimeClaim';
    this.unixMs      = unixMs;
    this.toleranceMs = toleranceMs;
  }
}

export class PlaceClaim {
  constructor(lat, lon, toleranceM) {
    this.type       = 'PlaceClaim';
    this.lat        = lat;
    this.lon        = lon;
    this.toleranceM = toleranceM;
  }
}

export class VideoClaim {
  constructor(hash) {
    this.type = 'VideoClaim';
    this.hash = hash;
  }
}

export class AudioClaim {
  constructor(hash) {
    this.type = 'AudioClaim';
    this.hash = hash;
  }
}

// ─────────────────────────────────────────────────────────────────────────────

class Parser {
  constructor(tokens) {
    this.tokens = tokens;
    this.pos    = 0;
  }

  peek(offset = 0) {
    return this.tokens[this.pos + offset] ?? { type: TT.EOF, value: null };
  }

  advance() {
    return this.tokens[this.pos++];
  }

  check(type, value = null) {
    const t = this.peek();
    return t.type === type && (value === null || t.value === value);
  }

  expect(type, value = null) {
    const t = this.peek();
    if (t.type !== type || (value !== null && t.value !== value)) {
      const loc = `${t.line}:${t.col}`;
      const got = value !== null ? `${t.type} '${t.value}'` : t.type;
      const exp = value !== null ? `${type} '${value}'` : type;
      throw new ParseError(`Expected ${exp}, got ${got} at ${loc}`, { line: t.line, col: t.col });
    }
    return this.advance();
  }

  match(...types) {
    return types.includes(this.peek().type);
  }

  // ── Top-level ───────────────────────────────────────────────────────────────

  parseAll() {
    const decls = [];
    while (!this.check(TT.EOF)) {
      decls.push(this.parseProof());
    }
    return decls;
  }

  parseProof() {
    const start = this.peek();
    this.expect(TT.PROOF);
    this.expect(TT.SESSION);
    this.expect(TT.LPAREN);

    // Session ID must be a string literal
    if (!this.check(TT.STRING)) {
      throw new ParseError(`Expected session ID string, got ${this.peek().type}`, { line: this.peek().line, col: this.peek().col });
    }
    const sessionId = this.advance().value;
    this.expect(TT.RPAREN);
    this.expect(TT.LBRACE);

    const statements = [];
    while (!this.check(TT.RBRACE) && !this.check(TT.EOF)) {
      statements.push(this.parseStatement());
    }
    this.expect(TT.RBRACE);

    return new ProofDecl(sessionId, statements, { line: start.line, col: start.col });
  }

  parseStatement() {
    const t = this.peek();
    if (t.type === TT.REQUIRES)  return this.parseRequires();
    if (t.type === TT.AT)        return this.parseAt();
    if (t.type === TT.CAPTURES)  return this.parseCaptures();
    if (t.type === TT.ATTESTED)  return this.parseAttested();
    throw new ParseError(`Unknown statement keyword '${t.value}' at ${t.line}:${t.col}`, { line: t.line, col: t.col });
  }

  // ── requires L0|L1|L2|L3 ───────────────────────────────────────────────────

  parseRequires() {
    this.expect(TT.REQUIRES);
    const t = this.peek();
    const levelMap = { [TT.L0]: 'L0', [TT.L1]: 'L1', [TT.L2]: 'L2', [TT.L3]: 'L3' };
    if (!levelMap[t.type]) {
      throw new ParseError(`Expected hardware level L0–L3, got '${t.value}' at ${t.line}:${t.col}`, { line: t.line, col: t.col });
    }
    const level = levelMap[this.advance().type];
    return { type: 'RequiresStatement', level };
  }

  // ── at Time(...)|Place(...) from Source("id") ─────────────────────────────

  parseAt() {
    this.expect(TT.AT);
    const t = this.peek();

    let claim;
    if (t.type === TT.TIME)  claim = this.parseTimeClaim();
    else if (t.type === TT.PLACE) claim = this.parsePlaceClaim();
    else throw new ParseError(`Expected Time or Place after 'at', got '${t.value}'`, { line: t.line, col: t.col });

    // from Source("id")
    this.expect(TT.FROM);
    const source = this.parseSource();

    return { type: 'AtStatement', claim, source };
  }

  parseTimeClaim() {
    this.expect(TT.TIME);
    this.expect(TT.LPAREN);

    if (!this.check(TT.NUMBER)) {
      throw new ParseError(`Expected timestamp number after Time(, got ${this.peek().type}`, { line: this.peek().line, col: this.peek().col });
    }
    const unixMs = this.advance().value;

    let toleranceMs = 1000;
    if (this.check(TT.PLUS_MINUS)) {
      this.advance();
      const val  = this.expect(TT.NUMBER).value;
      const unit = this.peek();
      if (unit.type === TT.MS) { this.advance(); toleranceMs = val; }
      else if (unit.type === TT.S) { this.advance(); toleranceMs = val * 1000; }
      else throw new ParseError(`Expected time unit (ms/s) after tolerance, got '${unit.value}'`, { line: unit.line, col: unit.col });
    }

    this.expect(TT.RPAREN);
    return new TimeClaim(unixMs, toleranceMs);
  }

  parsePlaceClaim() {
    this.expect(TT.PLACE);
    this.expect(TT.LPAREN);

    // lat
    const latDeg = this.expect(TT.NUMBER).value;
    this.expect(TT.DEG);
    const latDir = this.peek();
    if (latDir.type !== TT.NORTH && latDir.type !== TT.SOUTH) {
      throw new ParseError(`Expected N or S for latitude, got '${latDir.value}'`);
    }
    this.advance();
    const lat = latDir.type === TT.SOUTH ? -latDeg : latDeg;

    this.expect(TT.COMMA);

    // lon
    const lonDeg = this.expect(TT.NUMBER).value;
    this.expect(TT.DEG);
    const lonDir = this.peek();
    if (lonDir.type !== TT.EAST && lonDir.type !== TT.WEST) {
      throw new ParseError(`Expected E or W for longitude, got '${lonDir.value}'`);
    }
    this.advance();
    const lon = lonDir.type === TT.WEST ? -lonDeg : lonDeg;

    let toleranceM = 100;
    if (this.check(TT.PLUS_MINUS)) {
      this.advance();
      const val  = this.expect(TT.NUMBER).value;
      const unit = this.peek();
      if (unit.type === TT.M) { this.advance(); toleranceM = val; }
      else if (unit.type === TT.KM) { this.advance(); toleranceM = val * 1000; }
      else throw new ParseError(`Expected distance unit (m/km) after tolerance, got '${unit.value}'`);
    }

    this.expect(TT.RPAREN);
    return new PlaceClaim(lat, lon, toleranceM);
  }

  parseSource() {
    const t = this.peek();
    // Named keyword tokens
    const kindFromType = {
      [TT.CLOCK]:   'Clock',
      [TT.GPS]:     'GPS',
      [TT.IMU]:     'IMU',
      [TT.CSAC]:    'CSAC',
      [TT.NTP]:     'NTP',
    };
    let kind;
    if (kindFromType[t.type]) {
      kind = kindFromType[this.advance().type];
    } else if (t.type === TT.IDENTIFIER) {
      kind = this.advance().value;
    } else {
      throw new ParseError(`Expected source name (Clock/GPS/CSAC/…), got '${t.value}'`);
    }

    this.expect(TT.LPAREN);
    const id = this.expect(TT.STRING).value;
    this.expect(TT.RPAREN);
    return { kind, id };
  }

  // ── captures Video|Audio(...) signed Device("id") ─────────────────────────

  parseCaptures() {
    this.expect(TT.CAPTURES);
    const t = this.peek();
    let media;

    if (t.type === TT.VIDEO) {
      this.advance();
      this.expect(TT.LPAREN);
      let hash = null;
      if (this.check(TT.IDENTIFIER, 'hash')) {
        this.advance();
        this.expect(TT.COLON);
        hash = this.expect(TT.STRING).value;
      }
      this.expect(TT.RPAREN);
      media = new VideoClaim(hash);
    } else if (t.type === TT.AUDIO) {
      this.advance();
      this.expect(TT.LPAREN);
      let hash = null;
      if (this.check(TT.IDENTIFIER, 'hash')) {
        this.advance();
        this.expect(TT.COLON);
        hash = this.expect(TT.STRING).value;
      }
      this.expect(TT.RPAREN);
      media = new AudioClaim(hash);
    } else {
      throw new ParseError(`Expected Video or Audio after 'captures', got '${t.value}'`);
    }

    this.expect(TT.SIGNED);
    this.expect(TT.DEVICE);
    this.expect(TT.LPAREN);
    const deviceId = this.expect(TT.STRING).value;
    this.expect(TT.RPAREN);

    return { type: 'CapturesStatement', media, device: { id: deviceId } };
  }

  // ── attested Score(n) by Chip("id") [level L0-L3] ─────────────────────────

  parseAttested() {
    this.expect(TT.ATTESTED);
    this.expect(TT.SCORE);
    this.expect(TT.LPAREN);
    const score = this.expect(TT.NUMBER).value;
    this.expect(TT.RPAREN);
    this.expect(TT.BY);
    this.expect(TT.CHIP);
    this.expect(TT.LPAREN);
    const chip = this.expect(TT.STRING).value;
    this.expect(TT.RPAREN);

    let level = null;
    if (this.check(TT.LEVEL)) {
      this.advance();
      const lt = this.peek();
      const levelMap = { [TT.L0]: 'L0', [TT.L1]: 'L1', [TT.L2]: 'L2', [TT.L3]: 'L3' };
      if (!levelMap[lt.type]) {
        throw new ParseError(`Expected L0–L3 after 'level', got '${lt.value}'`);
      }
      level = levelMap[this.advance().type];
    }

    return { type: 'AttestedStatement', score, chip, level };
  }
}

// ─────────────────────────────────────────────────────────────────────────────

export function parse(source) {
  return new Parser(lex(source)).parseAll();
}
