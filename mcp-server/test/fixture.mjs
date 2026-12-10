// Builds a tiny seforim.db-shaped database for the smoke test.
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const fixturePath = path.join(here, "fixture-seforim.db");

export function makeFixture(target = fixturePath) {
  fs.rmSync(target, { force: true });
  fs.rmSync(`${target}.mcp-index.db`, { force: true });
  const db = new DatabaseSync(target);
  db.exec(`
    CREATE TABLE category (id INTEGER PRIMARY KEY, parentId INTEGER, title TEXT, level INTEGER, orderIndex INTEGER);
    CREATE TABLE category_closure (ancestorId INTEGER, descendantId INTEGER, PRIMARY KEY (ancestorId, descendantId));
    CREATE TABLE source (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE book (
      id INTEGER PRIMARY KEY, categoryId INTEGER, sourceId INTEGER, title TEXT, heRef TEXT,
      heShortDesc TEXT, notesContent TEXT, orderIndex INTEGER, totalLines INTEGER,
      isBaseBook INTEGER, hasTargumConnection INTEGER, hasReferenceConnection INTEGER,
      hasSourceConnection INTEGER, hasCommentaryConnection INTEGER, hasOtherConnection INTEGER,
      hasAltStructures INTEGER, hasTeamim INTEGER, hasNekudot INTEGER
    );
    CREATE TABLE author (id INTEGER PRIMARY KEY, name TEXT UNIQUE, birthYear INTEGER, birthYearApprox INTEGER,
      deathYear INTEGER, deathYearApprox INTEGER, era TEXT);
    CREATE TABLE author_alias (authorId INTEGER, alias TEXT, PRIMARY KEY (authorId, alias));
    CREATE TABLE author_bio (authorId INTEGER PRIMARY KEY, summary TEXT, bodyMd TEXT, confidence TEXT, licenseId INTEGER);
    CREATE TABLE topic (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE book_topic (bookId INTEGER, topicId INTEGER, PRIMARY KEY (bookId, topicId));
    CREATE TABLE book_author (bookId INTEGER, authorId INTEGER, PRIMARY KEY (bookId, authorId));
    CREATE TABLE book_acronym (bookId INTEGER, term TEXT, PRIMARY KEY (bookId, term));
    CREATE TABLE line (
      id INTEGER PRIMARY KEY, bookId INTEGER, lineIndex INTEGER, content TEXT, heRef TEXT,
      tocEntryId INTEGER, charCount INTEGER
    );
    CREATE TABLE tocText (id INTEGER PRIMARY KEY, text TEXT);
    CREATE TABLE tocEntry (id INTEGER PRIMARY KEY, bookId INTEGER, parentId INTEGER, textId INTEGER,
      level INTEGER, lineId INTEGER, isLastChild INTEGER, hasChildren INTEGER);
    CREATE TABLE line_toc (lineId INTEGER PRIMARY KEY, tocEntryId INTEGER);
    CREATE TABLE connection_type (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE link (
      id INTEGER PRIMARY KEY, sourceBookId INTEGER, targetBookId INTEGER, sourceLineId INTEGER,
      targetLineId INTEGER, targetLineIndex INTEGER, targetBookOrderIndex INTEGER,
      connectionTypeId INTEGER, isDeclaredBase INTEGER
    );
  `);

  const c = db.prepare("INSERT INTO category VALUES (?,?,?,?,?)");
  c.run(1, null, 'תנ"ך', 0, 1);
  c.run(2, 1, "תורה", 1, 1);
  c.run(3, 1, "נביאים", 1, 2);
  c.run(10, null, "תלמוד", 0, 2);
  const cl = db.prepare("INSERT INTO category_closure VALUES (?,?)");
  for (const [a, d] of [[1, 1], [1, 2], [1, 3], [2, 2], [3, 3], [10, 10]]) cl.run(a, d);

  db.prepare("INSERT INTO source VALUES (?,?)").run(1, "Sefaria");
  const b = db.prepare(
    "INSERT INTO book (id, categoryId, sourceId, title, heRef, heShortDesc, orderIndex, totalLines, isBaseBook, hasTargumConnection, hasReferenceConnection, hasSourceConnection, hasCommentaryConnection, hasOtherConnection, hasAltStructures, hasTeamim, hasNekudot) VALUES (?,?,?,?,?,?,?,?,?,0,0,?,?,0,0,1,1)",
  );
  b.run(1, 2, 1, "בראשית", "בראשית", "ספר בראשית", 1, 8, 1, 1, 1);
  b.run(2, 2, 1, "רש\"י על בראשית", "רש\"י על בראשית", "פירוש רש\"י לתורה", 2, 1, 0, 0, 1);
  b.run(3, 10, 1, "ברכות", "ברכות", "מסכת ברכות", 3, 2, 1, 0, 1);

  db.prepare("INSERT INTO author VALUES (?,?,?,?,?,?,?)").run(1, "רש\"י", 1040, 1, 1105, 1, "RI");
  db.prepare("INSERT INTO author_alias VALUES (?,?)").run(1, "שלמה יצחקי");
  db.prepare("INSERT INTO book_author VALUES (?,?)").run(2, 1);
  db.prepare("INSERT INTO author_bio VALUES (?,?,?,?,?)").run(
    1, "פרשן המקרא והתלמוד המצוטט ביותר.", "# רש\"י\nפרשן המקרא.", "high", 1,
  );
  db.prepare("INSERT INTO topic VALUES (?,?)").run(1, "פרשנות");
  db.prepare("INSERT INTO book_topic VALUES (?,?)").run(2, 1);
  db.prepare("INSERT INTO book_acronym VALUES (?,?)").run(2, "רשי");

  const l = db.prepare("INSERT INTO line (id, bookId, lineIndex, content, heRef, tocEntryId, charCount) VALUES (?,?,?,?,?,?,?)");
  l.run(101, 1, 0, "<h1>בראשית</h1>", null, null, 8);
  l.run(102, 1, 1, "<h2>פרק א</h2>", null, 2, 7);
  l.run(103, 1, 2, "בְּרֵאשִׁית בָּרָא אֱלֹהִים אֵת הַשָּׁמַיִם וְאֵת הָאָרֶץ", "בראשית א, א", 2, 40);
  l.run(104, 1, 3, "והארץ היתה תהו ובהו וחשך על פני תהום", "בראשית א, ב", 2, 40);
  l.run(105, 1, 4, "ויאמר אלהים יהי אור ויהי אור", "בראשית א, ג", 2, 30);
  l.run(106, 1, 5, "וירא אלהים את האור כי טוב", "בראשית א, ד", 2, 27);
  l.run(201, 2, 0, "בראשית ברא - אמר רבי יצחק: לא היה צריך להתחיל את התורה אלא מהחודש הזה לכם", "רש\"י על בראשית א, א", null, 70);
  l.run(301, 3, 0, "מאימתי קורין את שמע בערבית", "ברכות א, א", null, 30);
  l.run(302, 3, 1, "משעה שהכהנים נכנסים לאכול בתרומתן", "ברכות א, ב", null, 30);

  db.prepare("INSERT INTO tocText VALUES (?,?)").run(1, "בראשית");
  db.prepare("INSERT INTO tocText VALUES (?,?)").run(2, "פרק א");
  db.prepare("INSERT INTO tocEntry VALUES (?,?,?,?,?,?,?,?)").run(1, 1, null, 1, 0, 101, 0, 1);
  db.prepare("INSERT INTO tocEntry VALUES (?,?,?,?,?,?,?,?)").run(2, 1, 1, 2, 1, 102, 1, 0);
  db.prepare("INSERT INTO line_toc VALUES (?,?)").run(103, 2);

  db.prepare("INSERT INTO connection_type VALUES (?,?)").run(1, "COMMENTARY");
  db.prepare("INSERT INTO link VALUES (?,?,?,?,?,?,?,?,?)").run(1, 2, 1, 201, 103, 2, 1, 1, 0);

  db.close();
  return target;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(makeFixture());
}
