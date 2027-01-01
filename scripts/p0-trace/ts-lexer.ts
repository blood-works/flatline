import { bump, type Counter } from "./types.ts";

export const CALL_KEYWORDS = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "return",
  "typeof",
  "await",
  "new",
  "function",
  "class",
  "super",
  "delete",
  "void",
  "throw",
  "yield",
]);

export function skipTsString(code: string, start: number): number {
  const q = code[start];
  let i = start + 1;
  const n = code.length;
  while (i < n) {
    if (code[i] === "\\") {
      i += 2;
      continue;
    }
    if (code[i] === q) return i + 1;
    i++;
  }
  return n;
}

export function skipTsComment(code: string, i: number): number {
  const n = code.length;
  if (code[i] === "/" && code[i + 1] === "/") {
    i += 2;
    while (i < n && code[i] !== "\n") i++;
    return i;
  }
  if (code[i] === "/" && code[i + 1] === "*") {
    i += 2;
    while (i < n && !(code[i] === "*" && code[i + 1] === "/")) i++;
    return Math.min(n, i + 2);
  }
  return -1;
}

export function stripTsCommentsPreserveStrings(code: string): string {
  let out = "";
  let i = 0;
  const n = code.length;
  while (i < n) {
    const afterComment = skipTsComment(code, i);
    if (afterComment >= 0) {
      if (code[i + 1] === "*") {
        for (let k = i; k < afterComment; k++) {
          if (code[k] === "\n") out += "\n";
        }
        out += " ";
      }
      i = afterComment;
      continue;
    }
    if (code[i] === '"' || code[i] === "'" || code[i] === "`") {
      const end = skipTsString(code, i);
      out += code.slice(i, end);
      i = end;
      continue;
    }
    out += code[i++];
  }
  return out;
}

export function stripTsStringsAndComments(code: string): string {
  let out = "";
  let i = 0;
  const n = code.length;
  while (i < n) {
    const afterComment = skipTsComment(code, i);
    if (afterComment >= 0) {
      if (code[i + 1] === "*") out += " ";
      i = afterComment;
      continue;
    }
    if (code[i] === '"' || code[i] === "'" || code[i] === "`") {
      i = skipTsString(code, i);
      out += " ";
      continue;
    }
    out += code[i++];
  }
  return out;
}

export function findBraceBlock(code: string, openBrace: number): number {
  let depth = 0;
  let i = openBrace;
  const n = code.length;
  while (i < n) {
    const afterComment = skipTsComment(code, i);
    if (afterComment >= 0) {
      i = afterComment;
      continue;
    }
    const c = code[i];
    if (c === '"' || c === "'" || c === "`") {
      i = skipTsString(code, i);
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return n;
}

export function findParenCallEnd(code: string, openParen: number): number {
  let depth = 0;
  let i = openParen;
  const n = code.length;
  while (i < n) {
    const afterComment = skipTsComment(code, i);
    if (afterComment >= 0) {
      i = afterComment;
      continue;
    }
    const c = code[i];
    if (c === '"' || c === "'" || c === "`") {
      i = skipTsString(code, i);
      continue;
    }
    if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return n;
}

export function findBodyOpenBrace(code: string, afterParams: number): number {
  let i = afterParams;
  const n = code.length;
  let angle = 0;
  let paren = 0;
  let bracket = 0;
  let lastSig = "";
  while (i < n) {
    const afterComment = skipTsComment(code, i);
    if (afterComment >= 0) {
      i = afterComment;
      continue;
    }
    const c = code[i];
    if (c === '"' || c === "'" || c === "`") {
      i = skipTsString(code, i);
      lastSig = '"';
      continue;
    }
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === "=" && code[i + 1] === ">") {
      lastSig = "=>";
      i += 2;
      continue;
    }
    if (c === "<") angle++;
    else if (c === ">" && angle > 0) angle--;
    else if (c === "(") paren++;
    else if (c === ")" && paren > 0) paren--;
    else if (c === "[") bracket++;
    else if (c === "]" && bracket > 0) bracket--;
    else if (c === ";" && angle === 0 && paren === 0 && bracket === 0) return -1;
    else if (c === "{" && angle === 0 && paren === 0 && bracket === 0) {
      if (lastSig === ":" || lastSig === "|" || lastSig === "&" || lastSig === "=>") {
        i = findBraceBlock(code, i);
        lastSig = "}";
        continue;
      }
      return i;
    }
    lastSig = c;
    i++;
  }
  return -1;
}

export function normalizeTsAssert(expr: string): string {
  return expr.replace(/\s+/g, " ").trim().replace(/;$/, "");
}

export function extractTsAsserts(code: string): Counter {
  const found: Counter = new Map();
  let i = 0;
  const n = code.length;
  while (i < n) {
    const afterComment = skipTsComment(code, i);
    if (afterComment >= 0) {
      i = afterComment;
      continue;
    }
    if (code[i] === '"' || code[i] === "'" || code[i] === "`") {
      i = skipTsString(code, i);
      continue;
    }
    const call = /^(assert|expect|require)\s*\(/.exec(code.slice(i));
    if (call && (i === 0 || !/[\w.$]/.test(code[i - 1]))) {
      const kind = call[1];
      const openParen = i + call[0].length - 1;
      let end = findParenCallEnd(code, openParen);
      if (kind === "expect") {
        while (end < n) {
          const chain = /^\s*\.\s*([A-Za-z_$]\w*)/.exec(code.slice(end));
          if (!chain) break;
          end += chain[0].length;
          const paren = /^\s*\(/.exec(code.slice(end));
          if (paren) end = findParenCallEnd(code, end + paren[0].length - 1);
        }
      }
      const fullStmt = normalizeTsAssert(code.slice(i, end));
      bump(found, fullStmt);
      if (kind === "assert" || kind === "require") {
        const inner = code.slice(openParen + 1, end - 1);
        let argDepth = 0;
        let comma = -1;
        for (let k = 0; k < inner.length; k++) {
          const c = inner[k];
          if (c === '"' || c === "'" || c === "`") {
            k = skipTsString(inner, k) - 1;
            continue;
          }
          if (c === "(" || c === "[" || c === "{") argDepth++;
          else if (c === ")" || c === "]" || c === "}") argDepth--;
          else if (argDepth === 0 && c === ",") {
            comma = k;
            break;
          }
        }
        const firstArg = normalizeTsAssert(comma === -1 ? inner : inner.slice(0, comma));
        if (firstArg && firstArg !== fullStmt) bump(found, firstArg);
      }
      i = end;
      continue;
    }
    i++;
  }
  return found;
}
