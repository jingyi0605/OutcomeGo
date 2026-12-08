import { SiYuanError } from "./client";

export const DEFAULT_SQL_MAX_ROWS = 100;
export const MAX_SQL_MAX_ROWS = 500;

const FORBIDDEN_KEYWORDS = new Set([
  "INSERT",
  "UPDATE",
  "DELETE",
  "REPLACE",
  "DROP",
  "ALTER",
  "CREATE",
  "TRUNCATE",
  "ATTACH",
  "DETACH",
  "PRAGMA",
  "VACUUM",
  "REINDEX",
  "ANALYZE",
  "BEGIN",
  "COMMIT",
  "ROLLBACK",
  "SAVEPOINT",
  "RELEASE",
  "EXPLAIN",
  "GRANT",
  "REVOKE",
  "MERGE",
  "CALL",
  "EXEC",
  "EXECUTE",
  "LOAD_EXTENSION",
]);

interface Token {
  kind: "word" | "number" | "punct" | "quoted";
  upper: string;
  raw: string;
  start: number;
  end: number;
  depth: number;
}

/**
 * Tokenizes SQL while strictly rejecting SQL comments (`--` and block comments)
 * and tracking parenthesis depth for safe outer `LIMIT` inspection.
 */
function tokenizeSql(stmt: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let depth = 0;
  const len = stmt.length;

  while (i < len) {
    const ch = stmt[i]!;

    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // Reject SQL comments to prevent keyword smuggling or hidden trailing statements.
    if (ch === "-" && stmt[i + 1] === "-") {
      throw new SiYuanError(
        "VALIDATION_ERROR",
        "SQL comments (--) are not allowed in query_sql. Send a clean read-only SELECT or WITH query."
      );
    }
    if (ch === "/" && stmt[i + 1] === "*") {
      throw new SiYuanError(
        "VALIDATION_ERROR",
        "SQL block comments (/* ... */) are not allowed in query_sql. Send a clean read-only SELECT or WITH query."
      );
    }

    // String literals or quoted identifiers
    if (ch === "'" || ch === '"' || ch === "`" || ch === "[") {
      const closeChar = ch === "[" ? "]" : ch;
      const start = i;
      i += 1;
      let closed = false;
      while (i < len) {
        if (stmt[i] === closeChar) {
          // Escaped doubled quote inside '...' or "..." or `...`
          if (closeChar !== "]" && stmt[i + 1] === closeChar) {
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        throw new SiYuanError("VALIDATION_ERROR", "Unterminated quoted string or identifier in SQL.");
      }
      const raw = stmt.slice(start, i);
      tokens.push({ kind: "quoted", upper: "", raw, start, end: i, depth });
      continue;
    }

    if (ch === "(") {
      tokens.push({ kind: "punct", upper: "(", raw: "(", start: i, end: i + 1, depth });
      depth += 1;
      i += 1;
      continue;
    }

    if (ch === ")") {
      depth -= 1;
      if (depth < 0) {
        throw new SiYuanError("VALIDATION_ERROR", "Unbalanced closing parenthesis ')' in SQL.");
      }
      tokens.push({ kind: "punct", upper: ")", raw: ")", start: i, end: i + 1, depth });
      i += 1;
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < len && /[A-Za-z0-9_$]/.test(stmt[i]!)) i += 1;
      const raw = stmt.slice(start, i);
      tokens.push({ kind: "word", upper: raw.toUpperCase(), raw, start, end: i, depth });
      continue;
    }

    if (/[0-9]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < len && /[0-9.]/.test(stmt[i]!)) i += 1;
      const raw = stmt.slice(start, i);
      tokens.push({ kind: "number", upper: raw, raw, start, end: i, depth });
      continue;
    }

    tokens.push({ kind: "punct", upper: ch, raw: ch, start: i, end: i + 1, depth });
    i += 1;
  }

  if (depth !== 0) {
    throw new SiYuanError("VALIDATION_ERROR", "Unclosed parenthesis '(' in SQL.");
  }

  return tokens;
}

/**
 * Enforces read-only SQL semantics (`SELECT` / `WITH ... SELECT` only) and ensures
 * the query is bounded by at most `maxRows`.
 */
export function guardReadOnlySql(rawStmt: string, maxRows = DEFAULT_SQL_MAX_ROWS): string {
  if (typeof rawStmt !== "string") {
    throw new SiYuanError("VALIDATION_ERROR", "stmt must be a non-empty SQL string.");
  }
  if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > MAX_SQL_MAX_ROWS) {
    throw new SiYuanError(
      "VALIDATION_ERROR",
      `maxRows must be an integer between 1 and ${MAX_SQL_MAX_ROWS}.`
    );
  }

  const trimmed = rawStmt.trim();
  if (!trimmed) {
    throw new SiYuanError("VALIDATION_ERROR", "SQL statement must not be empty.");
  }

  const tokens = tokenizeSql(trimmed);
  if (tokens.length === 0) {
    throw new SiYuanError("VALIDATION_ERROR", "SQL statement must not be empty.");
  }

  // Reject multi-statement semicolons; allow at most one trailing semicolon and strip it.
  let effectiveTokens = tokens;
  let cleanedSql = trimmed;
  const semicolonIndices = tokens
    .map((tok, idx) => (tok.kind === "punct" && tok.raw === ";" ? idx : -1))
    .filter((idx) => idx !== -1);

  if (semicolonIndices.length > 0) {
    if (semicolonIndices.length > 1 || semicolonIndices[0] !== tokens.length - 1) {
      throw new SiYuanError(
        "VALIDATION_ERROR",
        "Multiple SQL statements separated by ';' are not allowed in query_sql."
      );
    }
    const semi = tokens[tokens.length - 1]!;
    cleanedSql = trimmed.slice(0, semi.start).trimEnd();
    effectiveTokens = tokens.slice(0, -1);
  }

  if (effectiveTokens.length === 0) {
    throw new SiYuanError("VALIDATION_ERROR", "SQL statement must not be empty.");
  }

  const first = effectiveTokens[0]!;
  if (first.kind !== "word" || (first.upper !== "SELECT" && first.upper !== "WITH")) {
    throw new SiYuanError(
      "VALIDATION_ERROR",
      "Only read-only SELECT or WITH queries are permitted in query_sql."
    );
  }

  if (first.upper === "WITH") {
    const hasSelect = effectiveTokens.some((tok) => tok.kind === "word" && tok.upper === "SELECT");
    if (!hasSelect) {
      throw new SiYuanError(
        "VALIDATION_ERROR",
        "WITH queries must include a SELECT clause in query_sql."
      );
    }
  }

  for (const tok of effectiveTokens) {
    if (tok.kind === "word" && FORBIDDEN_KEYWORDS.has(tok.upper)) {
      throw new SiYuanError(
        "VALIDATION_ERROR",
        `Forbidden SQL keyword "${tok.upper}" detected. Only read-only queries are allowed.`
      );
    }
  }

  // Inspect top-level LIMIT (depth === 0)
  let topLimitIdx = -1;
  for (let idx = 0; idx < effectiveTokens.length; idx += 1) {
    const tok = effectiveTokens[idx]!;
    if (tok.depth === 0 && tok.kind === "word" && tok.upper === "LIMIT") {
      topLimitIdx = idx;
    }
  }

  if (topLimitIdx === -1) {
    return `${cleanedSql} LIMIT ${maxRows}`;
  }

  const afterLimit = effectiveTokens[topLimitIdx + 1];
  const afterNext = effectiveTokens[topLimitIdx + 2];
  const afterComma = effectiveTokens[topLimitIdx + 3];

  // Pattern 1: LIMIT <offset>, <count>
  if (
    afterLimit?.kind === "number" &&
    /^\d+$/.test(afterLimit.raw) &&
    afterNext?.kind === "punct" &&
    afterNext.raw === "," &&
    afterComma?.kind === "number" &&
    /^\d+$/.test(afterComma.raw)
  ) {
    const count = Number(afterComma.raw);
    if (count <= maxRows) return cleanedSql;
    return `${cleanedSql.slice(0, afterComma.start)}${maxRows}${cleanedSql.slice(afterComma.end)}`;
  }

  // Pattern 2: LIMIT <count> [OFFSET ...]
  if (afterLimit?.kind === "number" && /^\d+$/.test(afterLimit.raw)) {
    const count = Number(afterLimit.raw);
    if (count <= maxRows) return cleanedSql;
    return `${cleanedSql.slice(0, afterLimit.start)}${maxRows}${cleanedSql.slice(afterLimit.end)}`;
  }

  // Non-literal LIMIT expression: wrap safely to guarantee row cap.
  return `SELECT * FROM (${cleanedSql}) LIMIT ${maxRows}`;
}
