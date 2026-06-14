/**
 * Stele — Lexer
 * Tokenises Stele source into a flat array of Token objects.
 */

export class LexError extends Error {
  constructor(msg) { super(`Lex error: ${msg}`); }
}

export class Token {
  constructor(type, value, line = 1, col = 1) {
    this.type  = type;
    this.value = value;
    this.line  = line;
    this.col   = col;
  }
}

export const TT = Object.freeze({
  PROOF: 'PROOF', AT: 'AT', FROM: 'FROM', CAPTURES: 'CAPTURES',
  SIGNED: 'SIGNED', ATTESTED: 'ATTESTED', BY: 'BY', LEVEL: 'LEVEL',
  REQUIRES: 'REQUIRES', ASSERT: 'ASSERT', VERIFY: 'VERIFY',
  TIME: 'TIME', PLACE: 'PLACE', VIDEO: 'VIDEO', AUDIO: 'AUDIO',
  DEVICE: 'DEVICE', SCORE: 'SCORE', CHIP: 'CHIP', CLOCK: 'CLOCK',
  GPS: 'GPS', IMU: 'IMU', SESSION: 'SESSION',
  L0: 'L0', L1: 'L1', L2: 'L2', L3: 'L3',
  NUMBER: 'NUMBER', STRING: 'STRING', HASH: 'HASH', IDENTIFIER: 'IDENTIFIER',
  PLUS_MINUS: 'PLUS_MINUS', DEG: 'DEG',
  NORTH: 'NORTH', SOUTH: 'SOUTH', EAST: 'EAST', WEST: 'WEST',
  MS: 'MS', S: 'S', M: 'M', KM: 'KM',
  LBRACE: 'LBRACE', RBRACE: 'RBRACE', LPAREN: 'LPAREN', RPAREN: 'RPAREN',
  COLON: 'COLON', COMMA: 'COMMA', DOT: 'DOT',
  EOF: 'EOF',
});

const KEYWORDS = {
  proof: TT.PROOF, at: TT.AT, from: TT.FROM,
  captures: TT.CAPTURES, signed: TT.SIGNED,
  attested: TT.ATTESTED, by: TT.BY, level: TT.LEVEL,
  requires: TT.REQUIRES, assert: TT.ASSERT, verify: TT.VERIFY,
  Time: TT.TIME, Place: TT.PLACE, Video: TT.VIDEO, Audio: TT.AUDIO,
  Device: TT.DEVICE, Score: TT.SCORE, Chip: TT.CHIP, Clock: TT.CLOCK,
  GPS: TT.GPS, IMU: TT.IMU, Session: TT.SESSION,
  L0: TT.L0, L1: TT.L1, L2: TT.L2, L3: TT.L3,
  N: TT.NORTH, S: TT.SOUTH, E: TT.EAST, W: TT.WEST,
  ms: TT.MS, s: TT.S, m: TT.M, km: TT.KM,
};

export function lex(source) {
  const tokens = [];
  let pos = 0, line = 1, col = 1;

  function peek(offset = 0) { return source[pos + offset] ?? null; }

  function advance() {
    const ch = source[pos++];
    if (ch === '\n') { line++; col = 1; } else { col++; }
    return ch;
  }

  function skipWhitespaceAndComments() {
    for (;;) {
      if (pos < source.length && /\s/.test(peek())) { advance(); continue; }
      if (peek() === '/' && peek(1) === '/') {
        while (pos < source.length && peek() !== '\n') advance();
        continue;
      }
      break;
    }
  }

  function readString(quote) {
    const sl = line, sc = col;
    advance();
    let value = '';
    while (pos < source.length && peek() !== quote) {
      if (peek() === '\\') {
        advance();
        const esc = advance();
        if      (esc === 'n')  value += '\n';
        else if (esc === 't')  value += '\t';
        else if (esc === 'r')  value += '\r';
        else                   value += esc;
      } else {
        value += advance();
      }
    }
    if (peek() !== quote) throw new LexError(`Unterminated string at line ${sl}:${sc}`);
    advance();
    return value;
  }

  function readDigits(includeLeadingMinus) {
    let s = includeLeadingMinus ? advance() : '';
    while (pos < source.length && /[\d.]/.test(peek())) s += advance();
    return parseFloat(s);
  }

  function readWord() {
    let s = '';
    while (pos < source.length && /[a-zA-Z0-9_]/.test(peek())) s += advance();
    return s;
  }

  while (pos < source.length) {
    skipWhitespaceAndComments();
    if (pos >= source.length) break;

    const sl = line, sc = col;
    const ch = peek();

    if (ch === '"' || ch === "'") {
      tokens.push(new Token(TT.STRING, readString(ch), sl, sc));
    } else if (ch === '0' && peek(1) === 'x') {
      advance(); advance();
      let hex = '';
      while (/[0-9a-fA-F]/.test(peek())) hex += advance();
      tokens.push(new Token(TT.HASH, hex, sl, sc));
    } else if (/\d/.test(ch)) {
      tokens.push(new Token(TT.NUMBER, readDigits(false), sl, sc));
    } else if (ch === '-' && /[\d.]/.test(peek(1))) {
      tokens.push(new Token(TT.NUMBER, readDigits(true), sl, sc));
    } else if (ch === '±') {
      advance(); tokens.push(new Token(TT.PLUS_MINUS, '±', sl, sc));
    } else if (ch === '+' && peek(1) === '/' && peek(2) === '-') {
      advance(); advance(); advance();
      tokens.push(new Token(TT.PLUS_MINUS, '+/-', sl, sc));
    } else if (ch === '°') {
      advance(); tokens.push(new Token(TT.DEG, '°', sl, sc));
    } else if (ch === '{') { advance(); tokens.push(new Token(TT.LBRACE,  '{', sl, sc));
    } else if (ch === '}') { advance(); tokens.push(new Token(TT.RBRACE,  '}', sl, sc));
    } else if (ch === '(') { advance(); tokens.push(new Token(TT.LPAREN,  '(', sl, sc));
    } else if (ch === ')') { advance(); tokens.push(new Token(TT.RPAREN,  ')', sl, sc));
    } else if (ch === ':') { advance(); tokens.push(new Token(TT.COLON,   ':', sl, sc));
    } else if (ch === ',') { advance(); tokens.push(new Token(TT.COMMA,   ',', sl, sc));
    } else if (ch === '.') { advance(); tokens.push(new Token(TT.DOT,     '.', sl, sc));
    } else if (/[a-zA-Z_]/.test(ch)) {
      const word = readWord();
      tokens.push(new Token(KEYWORDS[word] ?? TT.IDENTIFIER, word, sl, sc));
    } else {
      throw new LexError(`Unexpected character '${ch}' at line ${line}:${col}`);
    }
  }

  tokens.push(new Token(TT.EOF, null, line, col));
  return tokens;
}
