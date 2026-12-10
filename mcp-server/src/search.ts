import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { normalizeHebrew, parseQuery, snippetOf, stripHtml, tokenize } from "./hebrew.js";
import type { ZayitDb } from "./db.js";

export interface SearchHit {
  lineId: number;
  bookId: number;
  bookTitle: string;
  lineIndex: number;
  reference?: string;
  heading?: string;
  snippet: string;
  rank: number;
}

export interface SearchOptions {
  bookId?: number;
  categoryId?: number;
  baseBooksOnly?: boolean;
  limit: number;
  mode: "smart" | "exact" | "literal";
}

export interface SearchResult {
  hits: SearchHit[];
  mode: string;
  usedIndex: boolean;
  note?: string;
}

const BATCH = 2000;
// Bump when the index layout changes, so an old sidecar is rebuilt, not used.
const INDEX_SCHEMA = "2";
// A line with a citation outranks a bare heading that matched alone (bm25 is negative: lower is better).
const NO_REFERENCE_PENALTY = 0.5;

export class SmartSearch {
  constructor(
    private db: ZayitDb,
    readonly indexPath: string,
  ) {}

  status(): { indexReady: boolean; indexedLines: number; dbLines: number; upToDate: boolean } {
    const dbLines = this.db.stats().lines;
    if (!fs.existsSync(this.indexPath)) {
      return { indexReady: false, indexedLines: 0, dbLines, upToDate: false };
    }
    try {
      const idx = new DatabaseSync(this.indexPath, { readOnly: true });
      const meta = idx
        .prepare(`SELECT value FROM meta WHERE key = 'schema'`)
        .get() as { value: string } | undefined;
      if (meta?.value !== INDEX_SCHEMA) {
        idx.close();
        return { indexReady: false, indexedLines: 0, dbLines, upToDate: false };
      }
      const row = idx.prepare(`SELECT COUNT(*) AS n FROM search`).get() as { n: number };
      idx.close();
      const indexedLines = Number(row.n);
      return { indexReady: true, indexedLines, dbLines, upToDate: indexedLines === dbLines };
    } catch {
      return { indexReady: false, indexedLines: 0, dbLines, upToDate: false };
    }
  }

  /** Builds or rebuilds the sidecar full-text index next to the database. */
  build(onProgress?: (done: number, total: number) => void): { lines: number; seconds: number } {
    const started = Date.now();
    const tmpPath = `${this.indexPath}.tmp`;
    if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath);

    const total = this.db.stats().lines;
    const out = new DatabaseSync(tmpPath);
    out.exec(`
      CREATE VIRTUAL TABLE search USING fts5(
        body,
        line_id UNINDEXED,
        book_id UNINDEXED,
        line_index UNINDEXED,
        has_ref UNINDEXED,
        tokenize='unicode61 remove_diacritics 2'
      );
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
    `);

    const insert = out.prepare(
      `INSERT INTO search (body, line_id, book_id, line_index, has_ref) VALUES (?, ?, ?, ?, ?)`,
    );
    const src = new DatabaseSync(this.db.path, { readOnly: true });
    let done = 0;

    out.exec("BEGIN");
    try {
      const rows = src
        .prepare(`SELECT id, bookId, lineIndex, content, heRef FROM line`)
        .iterate() as Iterable<{
        id: number;
        bookId: number;
        lineIndex: number;
        content: string;
        heRef: string | null;
      }>;
      for (const row of rows) {
        const body = normalizeHebrew(stripHtml(String(row.content ?? "")));
        if (body) {
          const hasRef = row.heRef != null && row.heRef !== "" ? 1 : 0;
          insert.run(body, Number(row.id), Number(row.bookId), Number(row.lineIndex), hasRef);
        }
        done++;
        if (done % BATCH === 0) {
          out.exec("COMMIT");
          onProgress?.(done, total);
          out.exec("BEGIN");
        }
      }
      out.exec("COMMIT");
    } catch (error) {
      out.exec("ROLLBACK");
      src.close();
      out.close();
      fs.rmSync(tmpPath, { force: true });
      throw error;
    }
    src.close();

    out.exec(`INSERT INTO meta (key, value) VALUES ('schema', '${INDEX_SCHEMA}')`);
    out.exec("INSERT INTO meta (key, value) VALUES ('built_at', datetime('now'))");
    out.exec("INSERT INTO meta (key, value) VALUES ('source', " + quote(String(this.db.path)) + ")");
    out.exec("INSERT INTO meta (key, value) VALUES ('db_lines', " + quote(String(total)) + ")");
    out.exec("INSERT INTO search (search) VALUES ('optimize')");
    out.close();

    fs.mkdirSync(path.dirname(this.indexPath), { recursive: true });
    fs.renameSync(tmpPath, this.indexPath);
    onProgress?.(done, total);
    return { lines: done, seconds: Math.round((Date.now() - started) / 100) / 10 };
  }

  search(query: string, opts: SearchOptions): SearchResult {
    const parsed = parseQuery(query);
    const freeTokens = tokenize(normalizeHebrew(parsed.freeText));
    const phraseTokens = parsed.phrases.map((p) => tokenize(normalizeHebrew(p))).filter((t) => t.length > 0);
    const terms = [...freeTokens, ...phraseTokens.flat()];

    if (terms.length === 0 && opts.mode !== "literal") {
      return { hits: [], mode: opts.mode, usedIndex: false, note: "empty query" };
    }

    const ready = fs.existsSync(this.indexPath) && opts.mode !== "literal";
    if (!ready) {
      return this.likeSearch(query, opts, terms, parsed.phrases.length > 0);
    }

    const match = buildMatch(terms, phraseTokens, opts.mode);
    if (!match) return { hits: [], mode: opts.mode, usedIndex: true, note: "empty query" };

    const filter = this.filterIds(opts);
    const idx = new DatabaseSync(this.indexPath, { readOnly: true });
    let rows: { line_id: number; book_id: number; line_index: number; score: number }[];
    try {
      const limit = filter ? Math.min(opts.limit * 20, 2000) : opts.limit;
      rows = idx
        .prepare(
          `SELECT line_id, book_id, line_index, bm25(search) AS score
             FROM search
            WHERE search MATCH ?
            ORDER BY bm25(search) + (CASE WHEN has_ref = 1 THEN 0 ELSE ${NO_REFERENCE_PENALTY} END)
            LIMIT ?`,
        )
        .all(match, limit) as typeof rows;
    } finally {
      idx.close();
    }

    let hits = rows
      .filter((r) => !filter || filter.has(Number(r.book_id)))
      .slice(0, opts.limit);

    const titles = this.db.bookTitles(hits.map((h) => Number(h.book_id)));
    const result: SearchHit[] = [];
    for (const row of hits) {
      const line = this.db.line(Number(row.line_id));
      if (!line) continue;
      result.push({
        lineId: line.id,
        bookId: line.bookId,
        bookTitle: titles.get(line.bookId) ?? "",
        lineIndex: line.lineIndex,
        reference: line.heRef ?? undefined,
        heading: this.db.tocHeadingForLine(line.id),
        snippet: snippetOf(line.content, terms),
        rank: Math.round(-Number(row.score) * 1000) / 1000,
      });
    }
    return { hits: result, mode: `${opts.mode} (full-text index)`, usedIndex: true };
  }

  /** Book ids allowed by the book/category/base filters, or null for no filter. */
  private filterIds(opts: SearchOptions): Set<number> | null {
    if (opts.bookId !== undefined) return new Set([opts.bookId]);
    if (opts.categoryId === undefined && !opts.baseBooksOnly) return null;
    const where: string[] = [];
    const params: unknown[] = [];
    if (opts.categoryId !== undefined) {
      where.push("categoryId IN (SELECT descendantId FROM category_closure WHERE ancestorId = ?)");
      params.push(opts.categoryId);
    }
    if (opts.baseBooksOnly) where.push("isBaseBook = 1");
    const rows = this.db.query(`SELECT id FROM book WHERE ${where.join(" AND ")}`, params);
    return new Set(rows.map((r) => Number(r.id)));
  }

  /** Scans the database directly; used when the index is missing or for literal search. */
  private likeSearch(
    query: string,
    opts: SearchOptions,
    terms: string[],
    phrases: boolean,
  ): SearchResult {
    const needle = query.replace(/["\u05F4]/g, "").trim();
    if (!needle) return { hits: [], mode: "literal (table scan)", usedIndex: false };

    const where = ["content LIKE ?"];
    const params: unknown[] = [`%${needle}%`];
    if (opts.bookId !== undefined) {
      where.push("bookId = ?");
      params.push(opts.bookId);
    }
    const rows = this.db.query(
      `SELECT id, bookId, lineIndex, content, heRef FROM line
        WHERE ${where.join(" AND ")} LIMIT ?`,
      [...params, Math.max(opts.limit * 5, 50)],
    );

    const filter = this.filterIds(opts);
    const kept = rows.filter((r) => !filter || filter.has(Number(r.bookId))).slice(0, opts.limit);
    const titles = this.db.bookTitles(kept.map((r) => Number(r.bookId)));
    const hits: SearchHit[] = kept.map((r, i) => ({
      lineId: Number(r.id),
      bookId: Number(r.bookId),
      bookTitle: titles.get(Number(r.bookId)) ?? "",
      lineIndex: Number(r.lineIndex),
      reference: r.heRef == null ? undefined : String(r.heRef),
      heading: this.db.tocHeadingForLine(Number(r.id)),
      snippet: snippetOf(String(r.content ?? ""), terms.length ? terms : [needle]),
      rank: Math.round((1 - i / Math.max(kept.length, 1)) * 1000) / 1000,
    }));
    return {
      hits,
      mode: opts.mode === "literal" ? "literal (table scan)" : "smart (table scan: no index yet)",
      usedIndex: false,
      note: fs.existsSync(this.indexPath)
        ? undefined
        : "No full-text index. Run `zayit-mcp build-index` once for fast, ranked search.",
    };
  }
}

function quote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * FTS5 query: every word, with a prefix star so a partial word still matches.
 * In exact mode the whole query is one ordered phrase.
 */
export function buildMatch(tokens: string[], phrases: string[][], mode: string): string {
  const word = (t: string) => `"${t.replace(/"/g, '""')}"*`;
  const phrase = (tokensOfPhrase: string[]) =>
    `"${tokensOfPhrase.join(" ").replace(/"/g, '""')}"`;

  if (mode === "exact") {
    const all = [...tokens];
    return all.length ? phrase(all) : "";
  }

  const parts: string[] = [];
  if (tokens.length) parts.push(tokens.map(word).join(" "));
  for (const p of phrases) parts.push(phrase(p));
  return parts.filter(Boolean).join(" AND ");
}
