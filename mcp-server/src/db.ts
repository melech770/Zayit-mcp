import { DatabaseSync } from "node:sqlite";
import { normalizeHebrew, snippetOf, stripHtml } from "./hebrew.js";

type Row = Record<string, unknown>;

export interface LineRow {
  id: number;
  bookId: number;
  lineIndex: number;
  content: string;
  heRef: string | null;
}

export class ZayitDb {
  readonly path: string;
  private db: DatabaseSync;

  constructor(path: string) {
    this.path = path;
    this.db = new DatabaseSync(path, { readOnly: true });
  }

  close(): void {
    this.db.close();
  }

  /** Run a read-only query (shared with the search layer). */
  query(sql: string, params: unknown[] = []): Row[] {
    return this.db.prepare(sql).all(...(params as never[])) as Row[];
  }

  private all(sql: string, ...params: unknown[]): Row[] {
    return this.db.prepare(sql).all(...(params as never[])) as Row[];
  }

  private get(sql: string, ...params: unknown[]): Row | undefined {
    return this.db.prepare(sql).get(...(params as never[])) as Row | undefined;
  }

  stats(): { books: number; lines: number; categories: number } {
    const count = (table: string) =>
      Number(this.get(`SELECT COUNT(*) AS n FROM ${table}`)?.n ?? 0);
    return { books: count("book"), lines: count("line"), categories: count("category") };
  }

  categories(): Row[] {
    return this.all(
      `SELECT c.id, c.parentId, c.title, c.level, c.orderIndex,
              (SELECT COUNT(*) FROM book b
                WHERE b.categoryId IN (SELECT descendantId FROM category_closure WHERE ancestorId = c.id)
              ) AS bookCount
         FROM category c
        ORDER BY c.level, c.orderIndex, c.title`,
    );
  }

  books(opts: {
    categoryId?: number;
    author?: string;
    titlePrefix?: string;
    limit: number;
    offset: number;
  }): Row[] {
    const where: string[] = [];
    const params: unknown[] = [];
    const joins: string[] = ["LEFT JOIN category c ON c.id = b.categoryId"];

    if (opts.categoryId !== undefined) {
      where.push(
        "b.categoryId IN (SELECT descendantId FROM category_closure WHERE ancestorId = ?)",
      );
      params.push(opts.categoryId);
    }
    if (opts.author) {
      joins.push("JOIN book_author ba ON ba.bookId = b.id", "JOIN author a ON a.id = ba.authorId");
      where.push("(a.name LIKE ? OR EXISTS (SELECT 1 FROM author_alias al WHERE al.authorId = a.id AND al.alias LIKE ?))");
      params.push(`%${opts.author}%`, `%${opts.author}%`);
    }
    if (opts.titlePrefix) {
      where.push("(b.title LIKE ? OR b.heRef LIKE ? OR EXISTS (SELECT 1 FROM book_acronym ac WHERE ac.bookId = b.id AND ac.term LIKE ?))");
      params.push(`%${opts.titlePrefix}%`, `%${opts.titlePrefix}%`, `%${opts.titlePrefix}%`);
    }

    const sql = `SELECT DISTINCT b.id, b.title, b.heRef, b.heShortDesc, b.totalLines, b.isBaseBook,
                        b.hasCommentaryConnection, b.hasSourceConnection, c.title AS category
                   FROM book b ${joins.join(" ")}
                  ${where.length ? "WHERE " + where.join(" AND ") : ""}
                  ORDER BY b.orderIndex, b.title
                  LIMIT ? OFFSET ?`;
    return this.all(sql, ...params, opts.limit, opts.offset);
  }

  findBook(idOrTitle: { id?: number; title?: string }): Row | undefined {
    if (idOrTitle.id !== undefined) {
      return this.get(`SELECT * FROM book WHERE id = ?`, idOrTitle.id);
    }
    if (!idOrTitle.title) return undefined;
    const t = idOrTitle.title.trim();
    const direct =
      this.get(`SELECT * FROM book WHERE title = ? OR heRef = ? LIMIT 1`, t, t) ??
      this.get(`SELECT * FROM book WHERE title LIKE ? OR heRef LIKE ? ORDER BY totalLines DESC LIMIT 1`, `${t}%`, `${t}%`) ??
      this.get(`SELECT * FROM book WHERE title LIKE ? OR heRef LIKE ? ORDER BY totalLines DESC LIMIT 1`, `%${t}%`, `%${t}%`);
    if (direct) return direct;

    // Unpointed, base-letter spelling (רש"י as רשי, with or without nikud)
    const wanted = normalizeHebrew(t);
    const match = this.all(`SELECT id FROM book`).find((b) => {
      const title = normalizeHebrew(String(b.title));
      return title === wanted || title.includes(wanted);
    });
    return match ? this.get(`SELECT * FROM book WHERE id = ?`, match.id) : undefined;
  }

  bookDetails(book: Row): Record<string, unknown> {
    const id = Number(book.id);
    const path: string[] = [];
    let cursor = this.get(`SELECT id, parentId, title FROM category WHERE id = ?`, book.categoryId);
    const guard = new Set<number>();
    while (cursor && !guard.has(Number(cursor.id))) {
      guard.add(Number(cursor.id));
      path.unshift(String(cursor.title));
      cursor = cursor.parentId == null
        ? undefined
        : this.get(`SELECT id, parentId, title FROM category WHERE id = ?`, cursor.parentId);
    }

    const authors = this.all(
      `SELECT a.name, a.era, a.birthYear, a.deathYear
         FROM author a JOIN book_author ba ON ba.authorId = a.id
        WHERE ba.bookId = ? ORDER BY a.name`,
      id,
    );
    const topics = this.all(
      `SELECT t.name FROM topic t JOIN book_topic bt ON bt.topicId = t.id WHERE bt.bookId = ? ORDER BY t.name`,
      id,
    );

    return {
      id,
      title: book.title,
      heRef: book.heRef,
      category: path.join(" › "),
      shortDescription: book.heShortDesc,
      totalLines: book.totalLines,
      isBaseBook: Number(book.isBaseBook) === 1,
      authors: authors.map((a) => ({
        name: a.name,
        era: a.era ?? undefined,
        years: a.birthYear || a.deathYear ? `${a.birthYear ?? "?"}–${a.deathYear ?? "?"}` : undefined,
      })),
      topics: topics.map((t) => t.name),
      hasCommentaries: Number(book.hasCommentaryConnection) === 1,
      hasLinksToSources: Number(book.hasSourceConnection) === 1,
      hasAlternativeToc: Number(book.hasAltStructures) === 1,
    };
  }

  toc(bookId: number, limit: number): Row[] {
    return this.all(
      `SELECT t.id, t.parentId, t.level, tt.text, t.lineId, l.lineIndex
         FROM tocEntry t
         JOIN tocText tt ON tt.id = t.textId
         LEFT JOIN line l ON l.id = t.lineId
        WHERE t.bookId = ?
        ORDER BY COALESCE(l.lineIndex, 1000000000), t.id
        LIMIT ?`,
      bookId,
      limit,
    );
  }

  lines(bookId: number, startLine: number, count: number): LineRow[] {
    return this.all(
      `SELECT id, bookId, lineIndex, content, heRef
         FROM line WHERE bookId = ? AND lineIndex >= ?
        ORDER BY lineIndex LIMIT ?`,
      bookId,
      startLine,
      count,
    ) as unknown as LineRow[];
  }

  line(id: number): LineRow | undefined {
    return this.get(`SELECT id, bookId, lineIndex, content, heRef FROM line WHERE id = ?`, id) as
      | LineRow
      | undefined;
  }

  tocHeadingForLine(lineId: number): string | undefined {
    const row = this.get(
      `SELECT tt.text FROM line_toc lt JOIN tocText tt ON tt.id = (SELECT textId FROM tocEntry WHERE id = lt.tocEntryId)
        WHERE lt.lineId = ?`,
      lineId,
    );
    return row ? String(row.text) : undefined;
  }

  links(lineId: number, direction: "commentaries" | "sources" | "both", limit: number): Row[] {
    const out: Row[] = [];
    if (direction === "commentaries" || direction === "both") {
      out.push(
        ...this.all(
          `SELECT ct.name AS connection, tgt.title AS bookTitle, l.targetLineId AS lineId,
                  tl.lineIndex, tl.heRef, tl.content
             FROM link l
             JOIN connection_type ct ON ct.id = l.connectionTypeId
             JOIN book tgt ON tgt.id = l.targetBookId
             JOIN line tl ON tl.id = l.targetLineId
            WHERE l.sourceLineId = ?
            ORDER BY l.targetBookOrderIndex, l.targetLineIndex
            LIMIT ?`,
          lineId,
          limit,
        ),
      );
    }
    if (direction === "sources" || direction === "both") {
      out.push(
        ...this.all(
          `SELECT ct.name AS connection, src.title AS bookTitle, l.sourceLineId AS lineId,
                  sl.lineIndex, sl.heRef, sl.content
             FROM link l
             JOIN connection_type ct ON ct.id = l.connectionTypeId
             JOIN book src ON src.id = l.sourceBookId
             JOIN line sl ON sl.id = l.sourceLineId
            WHERE l.targetLineId = ?
            ORDER BY src.orderIndex, sl.lineIndex
            LIMIT ?`,
          lineId,
          limit,
        ),
      );
    }
    return out.map((r) => ({
      connection: r.connection,
      bookTitle: r.bookTitle,
      lineId: r.lineId,
      lineIndex: r.lineIndex,
      heRef: r.heRef,
      text: snippetOf(String(r.content ?? ""), [], 300),
    }));
  }

  /** Books whose title or Hebrew reference starts the given reference text. */
  booksForReference(normalizedRef: string): { id: number; title: string; heRef: string | null }[] {
    const rows = this.all(`SELECT id, title, heRef FROM book`);
    const candidates = rows
      .map((r) => ({
        id: Number(r.id),
        title: String(r.title),
        heRef: r.heRef == null ? null : String(r.heRef),
        key: Math.max(
          normalizeHebrew(String(r.title)).length > 0 &&
          normalizedRef.startsWith(normalizeHebrew(String(r.title)))
            ? normalizeHebrew(String(r.title)).length
            : 0,
          r.heRef ? (normalizedRef.startsWith(normalizeHebrew(String(r.heRef))) ? normalizeHebrew(String(r.heRef)).length : 0) : 0,
        ),
      }))
      .filter((c) => c.key > 0)
      .sort((a, b) => b.key - a.key);
    return candidates.slice(0, 5);
  }

  resolveReference(ref: string): {
    book?: Record<string, unknown>;
    line?: Record<string, unknown>;
    candidates: { id: number; title: string }[];
  } {
    const normalized = normalizeHebrew(ref);
    const candidates = this.booksForReference(normalized);
    if (candidates.length === 0) {
      const title = ref.trim();
      const books = this.books({ titlePrefix: title, limit: 10, offset: 0 });
      return { candidates: books.map((b) => ({ id: Number(b.id), title: String(b.title) })) };
    }

    for (const candidate of candidates) {
      const rows = this.all(
        `SELECT id, bookId, lineIndex, content, heRef FROM line
          WHERE bookId = ? AND heRef IS NOT NULL LIMIT 300000`,
        candidate.id,
      ) as unknown as LineRow[];
      const hit = rows.find((r) => r.heRef && normalizeHebrew(r.heRef) === normalized);
      if (hit) {
        return {
          book: { id: candidate.id, title: candidate.title },
          line: this.lineOut(hit, candidate.title),
          candidates: [{ id: candidate.id, title: candidate.title }],
        };
      }
    }

    return {
      book: { id: candidates[0]!.id, title: candidates[0]!.title },
      candidates: candidates.map((c) => ({ id: c.id, title: c.title })),
    };
  }

  private normalizedAuthor(name: string): Row | undefined {
    const wanted = normalizeHebrew(name);
    const rows = this.all(
      `SELECT a.id, a.name, a.era, a.birthYear, a.deathYear FROM author a`,
    );
    const hit = rows.find((r) => {
      const n = normalizeHebrew(String(r.name));
      return n === wanted || n.includes(wanted);
    });
    return hit;
  }

  author(name: string): Record<string, unknown> | undefined {
    let row = this.get(
      `SELECT DISTINCT a.id, a.name, a.era, a.birthYear, a.deathYear
         FROM author a
         LEFT JOIN author_alias al ON al.authorId = a.id
        WHERE a.name LIKE ? OR al.alias LIKE ?
        ORDER BY LENGTH(a.name) LIMIT 1`,
      `%${name}%`,
      `%${name}%`,
    );
    const found = row ?? this.normalizedAuthor(name);
    if (!found) return undefined;
    row = found;
    const id = Number(row.id);
    const bio = this.get(`SELECT summary, bodyMd, confidence FROM author_bio WHERE authorId = ?`, id);
    const books = this.all(
      `SELECT b.id, b.title FROM book b JOIN book_author ba ON ba.bookId = b.id
        WHERE ba.authorId = ? ORDER BY b.orderIndex, b.title LIMIT 100`,
      id,
    );
    return {
      id,
      name: row.name,
      era: row.era,
      years: row.birthYear || row.deathYear ? `${row.birthYear ?? "?"}–${row.deathYear ?? "?"}` : undefined,
      summary: bio?.summary ?? undefined,
      biography: bio?.bodyMd ?? undefined,
      confidence: bio?.confidence ?? undefined,
      books: books.map((b) => ({ id: Number(b.id), title: String(b.title) })),
    };
  }

  /** Context every result carries: where the line sits. */
  bookTitles(ids: number[]): Map<number, string> {
    const map = new Map<number, string>();
    if (ids.length === 0) return map;
    const unique = [...new Set(ids)];
    const rows = this.all(
      `SELECT id, title FROM book WHERE id IN (${unique.map(() => "?").join(",")})`,
      ...unique,
    );
    for (const r of rows) map.set(Number(r.id), String(r.title));
    return map;
  }

  lineOut(line: LineRow, bookTitle: string): Record<string, unknown> {
    return {
      lineId: line.id,
      bookId: line.bookId,
      bookTitle,
      lineIndex: line.lineIndex,
      reference: line.heRef ?? undefined,
      text: stripHtml(line.content),
      heading: this.tocHeadingForLine(line.id),
    };
  }
}
