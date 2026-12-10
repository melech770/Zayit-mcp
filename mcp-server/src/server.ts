import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ZayitDb } from "./db.js";
import { SmartSearch } from "./search.js";
import { stripHtml } from "./hebrew.js";

const INSTRUCTIONS = `This server answers from the Zayit library of Hebrew religious texts (Tanakh, Talmud, Halakha, commentaries and more), stored in a SQLite database.

Workflow:
- search_text finds passages by content. It understands Hebrew with or without nikud, final letters, and "quoted phrases" for an exact phrase. Use mode "exact" to search a phrase literally, "literal" to find a substring inside words.
- Every hit carries lineId, bookTitle and the reference (e.g. "בראשית א, א"). Feed those to read_book or get_line to read more around the hit.
- get_links shows commentaries on a line and the sources it quotes.
- resolve_reference turns a citation like "בראשית א, א" into a line.

Text is returned as plain text. Never invent a citation: quote the reference field returned by a tool.`;

const text = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
});

const fail = (message: string) => ({
  content: [{ type: "text" as const, text: message }],
  isError: true,
});

export interface ServerOptions {
  indexPath: string;
}

export function createServer(dbPath: string, options: ServerOptions): McpServer {
  const db = new ZayitDb(dbPath);
  const search = new SmartSearch(db, options.indexPath);
  const server = new McpServer(
    { name: "zayit", version: "1.0.0" },
    { instructions: INSTRUCTIONS },
  );

  server.registerTool(
    "search_text",
    {
      title: "Search the seforim",
      description:
        "Full-text search over every line of the library. Hebrew with or without nikud, final letters normalized, partial words match. Returns ranked hits with book, reference and a snippet.",
      inputSchema: {
        query: z.string().min(1).describe('Words to find, e.g. "תפילין" or "אמר רבי יוחנן"'),
        mode: z
          .enum(["smart", "exact", "literal"])
          .optional()
          .describe("smart = all words, prefixes allowed (default); exact = one ordered phrase; literal = substring inside words"),
        bookId: z.number().int().optional().describe("Restrict to one book id"),
        categoryId: z.number().int().optional().describe("Restrict to a category and its sub-categories"),
        baseBooksOnly: z.boolean().optional().describe("Skip commentaries, keep base texts only"),
        limit: z.number().int().min(1).max(50).optional().describe("Hits to return, default 15"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ query, mode, bookId, categoryId, baseBooksOnly, limit }) => {
      try {
        const result = search.search(query, {
          mode: mode ?? "smart",
          bookId,
          categoryId,
          baseBooksOnly,
          limit: limit ?? 15,
        });
        return text({
          query,
          mode: result.mode,
          note: result.note,
          count: result.hits.length,
          hits: result.hits,
        });
      } catch (error) {
        return fail(`Search failed: ${(error as Error).message}`);
      }
    },
  );

  server.registerTool(
    "list_categories",
    {
      title: "List categories",
      description: "The category tree of the library, with a book count for each category (including its children).",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      const rows = db.categories();
      return text(rows.map((r) => ({
        id: Number(r.id),
        parentId: r.parentId == null ? null : Number(r.parentId),
        title: r.title,
        level: Number(r.level),
        books: Number(r.bookCount),
      })));
    },
  );

  server.registerTool(
    "list_books",
    {
      title: "List books",
      description: "Books of the library by category, author or title. Use this to go from a topic to concrete books, then get_toc or search_text.",
      inputSchema: {
        categoryId: z.number().int().optional().describe("Category id from list_categories"),
        author: z.string().optional().describe("Author name, part of it is enough"),
        titlePrefix: z.string().optional().describe("Title, acronym or part of it"),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ categoryId, author, titlePrefix, limit, offset }) => {
      const rows = db.books({
        categoryId,
        author,
        titlePrefix,
        limit: limit ?? 50,
        offset: offset ?? 0,
      });
      return text({
        count: rows.length,
        books: rows.map((r) => ({
          id: Number(r.id),
          title: r.title,
          heRef: r.heRef,
          category: r.category,
          lines: Number(r.totalLines),
          isBaseBook: Number(r.isBaseBook) === 1,
          description: r.heShortDesc ?? undefined,
        })),
      });
    },
  );

  server.registerTool(
    "get_book",
    {
      title: "Book details",
      description: "Metadata of one book: category path, authors, topics, size and links. Give bookId or title.",
      inputSchema: {
        bookId: z.number().int().optional(),
        title: z.string().optional().describe("Title or Hebrew reference of the book"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ bookId, title }) => {
      if (bookId === undefined && !title) return fail("Give bookId or title.");
      const book = db.findBook({ id: bookId, title });
      if (!book) return fail("Book not found.");
      return text(db.bookDetails(book));
    },
  );

  server.registerTool(
    "get_toc",
    {
      title: "Table of contents",
      description: "Headings of a book (chapters, simanim, parshiyot) with the line each one starts at.",
      inputSchema: {
        bookId: z.number().int(),
        limit: z.number().int().min(1).max(2000).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ bookId, limit }) => {
      const book = db.findBook({ id: bookId });
      if (!book) return fail("Book not found.");
      const rows = db.toc(bookId, limit ?? 400);
      return text({
        book: { id: Number(book.id), title: book.title, lines: Number(book.totalLines) },
        count: rows.length,
        entries: rows.map((r) => ({
          text: r.text,
          level: Number(r.level),
          lineId: r.lineId == null ? undefined : Number(r.lineId),
          lineIndex: r.lineIndex == null ? undefined : Number(r.lineIndex),
        })),
      });
    },
  );

  server.registerTool(
    "read_book",
    {
      title: "Read a book",
      description: "Read consecutive lines of a book, with their references. Start at a line index, or pass lineId to read around a hit.",
      inputSchema: {
        bookId: z.number().int(),
        startLine: z.number().int().min(0).optional().describe("Line index to start at, default 0"),
        count: z.number().int().min(1).max(200).optional().describe("Lines to return, default 40"),
        lineId: z.number().int().optional().describe("Read around this line instead of startLine"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ bookId, startLine, count, lineId }) => {
      const book = db.findBook({ id: bookId });
      if (!book) return fail("Book not found.");
      const take = count ?? 40;
      let start = startLine ?? 0;
      if (lineId !== undefined) {
        const anchor = db.line(lineId);
        if (!anchor) return fail("Line not found.");
        start = Math.max(0, anchor.lineIndex - Math.floor(take / 3));
      }
      const rows = db.lines(bookId, start, take);
      return text({
        book: { id: Number(book.id), title: book.title, totalLines: Number(book.totalLines) },
        startLine: start,
        count: rows.length,
        hasMore: rows.length === take,
        lines: rows.map((l) => ({
          lineId: l.id,
          lineIndex: l.lineIndex,
          reference: l.heRef ?? undefined,
          text: stripHtml(l.content),
        })),
      });
    },
  );

  server.registerTool(
    "get_line",
    {
      title: "One line",
      description: "The text of a single line, with its book, reference and the heading it falls under.",
      inputSchema: { lineId: z.number().int() },
      annotations: { readOnlyHint: true },
    },
    async ({ lineId }) => {
      const line = db.line(lineId);
      if (!line) return fail("Line not found.");
      const title = db.bookTitles([line.bookId]).get(line.bookId) ?? "";
      return text(db.lineOut(line, title));
    },
  );

  server.registerTool(
    "get_links",
    {
      title: "Linked texts",
      description:
        "What is connected to a line: commentaries (e.g. Rashi on a verse) and the sources it quotes or comments on. Links come from the library's own connection graph.",
      inputSchema: {
        lineId: z.number().int(),
        direction: z
          .enum(["commentaries", "sources", "both"])
          .optional()
          .describe("commentaries = texts on this line; sources = what this line points to; default both"),
        limit: z.number().int().min(1).max(100).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ lineId, direction, limit }) => {
      if (!db.line(lineId)) return fail("Line not found.");
      const links = db.links(lineId, direction ?? "both", limit ?? 30);
      return text({ lineId, count: links.length, links });
    },
  );

  server.registerTool(
    "get_author",
    {
      title: "Author",
      description: "Author card: years, era, biography when the library has one, and the books in the library.",
      inputSchema: { name: z.string().min(1).describe("Author name or alias") },
      annotations: { readOnlyHint: true },
    },
    async ({ name }) => {
      const author = db.author(name);
      if (!author) return fail("Author not found.");
      return text(author);
    },
  );

  server.registerTool(
    "resolve_reference",
    {
      title: "Resolve a citation",
      description: 'Turn a citation such as "בראשית א, א" or "ברכות ב, א" into the exact line and its book.',
      inputSchema: { ref: z.string().min(1).describe("Citation as written in the library, e.g. בראשית א, א") },
      annotations: { readOnlyHint: true },
    },
    async ({ ref }) => {
      const result = db.resolveReference(ref);
      if (!result.book && result.candidates.length === 0) {
        return fail(`No book matches "${ref}". Use list_books or search_text first.`);
      }
      return text(result);
    },
  );

  server.registerTool(
    "build_search_index",
    {
      title: "Build the search index",
      description:
        "Report the state of the full-text index and build it when missing or out of date. The first build reads every line, so it can take minutes on a full library; search still works without it, only slower.",
      inputSchema: {
        force: z.boolean().optional().describe("Rebuild even when the index is current"),
      },
      annotations: { readOnlyHint: false },
    },
    async ({ force }) => {
      const before = search.status();
      if (before.upToDate && !force) {
        return text({ ...before, built: false, message: "Index is up to date." });
      }
      const started = Date.now();
      const built = search.build();
      return text({
        ...search.status(),
        built: true,
        linesIndexed: built.lines,
        seconds: built.seconds,
        tookMs: Date.now() - started,
      });
    },
  );

  server.registerTool(
    "library_info",
    {
      title: "Library info",
      description: "Size of the library, where the database is, and whether the search index is ready.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => text({ database: dbPath, ...db.stats(), search: search.status() }),
  );

  return server;
}
