# zayit-mcp — שרת MCP למסד הנתונים ולחיפוש של זית

שרת [MCP](https://modelcontextprotocol.io) שקורא את `seforim.db` של האפליקציה ומאפשר לכל מודל AI לחפש בטקסטים, לקרוא ספרים, לעבור בין קישורים (פירושים ומקורות) ולפתור ציונים כמו `בראשית א, א`.

השרת כותב את החיפוש בעצמו: אינדקס FTS5 (SQLite) עם נרמול עברי זהה לנרמול של האפליקציה — ניקוד, טעמים, מקף, גרשיים ואותיות סופיות. אין כאן את החיפוש הסמנטי או את הרחבת המילון (`lexical.db`) של האפליקציה, כי אלה אינם בקוד הפתוח.

## דרישות

- Node.js 22.13 ומעלה (נבדק על 24).
- קובץ `seforim.db` (האפליקציה יוצרת אותו בתיקיית הנתונים שלה).

## התקנה והרצה

```bash
cd mcp-server
npm install
npm run build

# פעם אחת: בניית אינדקס החיפוש (קורא כל שורה; דקות על ספרייה מלאה)
node dist/index.js build-index --db /path/to/seforim.db

# בדיקה
node dist/index.js info --db /path/to/seforim.db
```

אפשר גם `npm install -g .` ואז `zayit-mcp build-index --db ...`.

אם `SEFORIM_DB` מוגדר, אין צורך ב־`--db`. בלי שניהם השרת מחפש את הנתיב שמוגדר כברירת מחדל באפליקציה (`~/.local/share/io.github.kdroidfilter.seforimapp/databases/seforim.db` בלינוקס, `~/Library/Application Support/...` במק, `%APPDATA%` בווינדוס).

### התקנה אוטומטית (Claude Desktop / Cursor)

```bash
node dist/index.js setup --db /path/to/seforim.db --client claude
node dist/index.js setup --db /path/to/seforim.db --client cursor
```

הפקודה מוסיפה רשומה בשם `zayit` לקובץ ההגדרות של הלקוח (שומרת על מה שכבר שם, וגם גיבוי `.bak`), ובונה את אינדקס החיפוש אם הוא חסר. אחרי זה מפעילים מחדש את הלקוח. ללקוח אחר: `--print` מדפיס את ה־JSON להעתקה.

## חיבור למודל

השרת מדבר stdio. דוגמה ל־Claude Desktop (`claude_desktop_config.json`), Cursor, VS Code או כל לקוח MCP:

```json
{
  "mcpServers": {
    "zayit": {
      "command": "node",
      "args": ["/absolute/path/to/mcp-server/dist/index.js"],
      "env": { "SEFORIM_DB": "/absolute/path/to/seforim.db" }
    }
  }
}
```

ב־Claude Code: `claude mcp add zayit --env SEFORIM_DB=/path/seforim.db -- node /path/mcp-server/dist/index.js`

## הרצה על שרת (HTTP)

```bash
MCP_AUTH_TOKEN=secret node dist/index.js serve --db /data/seforim.db --http 3000
```

- נקודת הקצה: `POST /mcp` (Streamable HTTP, תשובה ב־JSON).
- `GET /health` מחזיר `{"status":"ok"}`.
- אם `MCP_AUTH_TOKEN` מוגדר, כל בקשה ל־`/mcp` חייבת `Authorization: Bearer <token>`.

הרצה ב־Docker, כשקובץ המסד והאינדקס נמצאים בתיקיית `/data`:

```bash
docker build -t zayit-mcp mcp-server
docker run -p 3000:3000 -e MCP_AUTH_TOKEN=secret -v /path/to/data:/data zayit-mcp
```

בלקוח MCP שמקבל כתובת:

```json
{
  "mcpServers": {
    "zayit": {
      "type": "http",
      "url": "https://your-host.example/mcp",
      "headers": { "Authorization": "Bearer secret" }
    }
  }
}
```

## מול AI אונליין (Claude.ai, ChatGPT)

השרת נשאר על המחשב שלך; נותנים לו כתובת HTTPS ציבורית עם tunnel. שני הצדדים: המחשב דולק, והפקודה רצה.

1. הפעל את השרת עם סיסמה בכתובת (ללקוחות שאין להם שדה כותרות):

```bash
MCP_PATH_TOKEN=בחר-מחרוזת-אקראית-ארוכה node dist/index.js serve \
  --db ~/.local/share/io.github.kdroidfilter.seforimapp/databases/seforim.db \
  --http 3000
```

2. פתח tunnel. ב־EndeavourOS, עם Tailscale (כתובת קבועה, חינם):

```bash
sudo pacman -S tailscale
sudo systemctl enable --now tailscaled
sudo tailscale up
sudo tailscale funnel --bg 3000
tailscale funnel status
```

הפלט נותן `https://<שם-המחשב>.<tailnet>.ts.net`. הכתובת של ה־MCP היא `https://<שם-המחשב>.<tailnet>.ts.net/mcp/<המחרוזת>`.

חלופה בלי Tailscale (כתובת שמתחלפת בכל הפעלה):

```bash
sudo pacman -S cloudflared
cloudflared tunnel --url http://localhost:3000
```

3. הוסף את הכתובת בלקוח:
- **Claude.ai** (Pro/Max): Settings → Connectors → Add custom connector, והדבק את הכתובת.
- **ChatGPT** (Plus/Pro): Settings → Connectors → הפעל developer mode → Add, והדבק את הכתובת.

מה שכדאי לדעת:
- כל מי שיש לו הכתובת יכול לקרוא את הספרייה. שמור על `MCP_PATH_TOKEN` בסוד. אם הלקוח תומך בכותרות, הוסף גם `MCP_AUTH_TOKEN` ושלח `Authorization: Bearer <token>`.
- ה־tunnel מכניס תעבורה דרך Tailscale או Cloudflare. הנתונים עצמם לא עולים לענן; השאילתות עוברות דרכם.
- אם המחשב נרדם או השרת נסגר, הכתובת מפסיקה לעבוד.

## העברה ל־Hugging Face Spaces

Space מסוג Docker מריץ את אותו קוד, עם כתובת קבועה. השלבים:

**1. העלה את המסד ל־Dataset פרטי** (פעם אחת). הקובץ נמצא אצל זית אחרי התקנה, בכ־1 ג״ב ומעלה:

```bash
pip install -U huggingface_hub
hf auth login
hf upload <USER>/zayit-db ~/.local/share/io.github.kdroidfilter.seforimapp/databases/seforim.db seforim.db --repo-type dataset --private
```

הכתובת שתיווצר: `https://huggingface.co/datasets/<USER>/zayit-db/resolve/main/seforim.db`

אל תוריד את `seforim.db.buildstate` מ־GitHub Releases של SeforimLibrary. זה לא המסד של האפליקציה, יש לו טבלאות אחרות.

**2. צור Space** — https://huggingface.co/new-space, SDK: Docker, תבנית Blank.

**3. דחוף את הקוד** (עותק זמני, בלי `node_modules`):

```bash
cp -r mcp-server /tmp/zayit-space && cd /tmp/zayit-space
rm -rf node_modules dist test .git
cp hf/README.md README.md
hf upload <USER>/zayit-mcp . --repo-type space
```

**4. הגדר ב־Space → Settings → Variables and secrets:**

| שם | סוג | ערך |
| --- | --- | --- |
| `MCP_PATH_TOKEN` | secret | מחרוזת אקראית ארוכה — הסיסמה של הכתובת |
| `SEFORIM_DB_URL` | variable | כתובת ה־Dataset מסעיף 1 |
| `SEFORIM_DB_TOKEN` | secret | טוקן HF עם הרשאת קריאה (אם ה־Dataset פרטי) |
| `MCP_AUTH_TOKEN` | secret, רשות | אם הלקוח תומך בכותרות |

**5. הכתובת:** `https://<USER>-zayit-mcp.hf.space/mcp/<MCP_PATH_TOKEN>`

בהפעלה הראשונה הלוגים מראים הורדה של המסד ובניית אינדקס. זה לוקח דקות. אחר כך אפשר לחבר את הכתובת ב־Claude.ai או ב־ChatGPT.

מה שכדאי לדעת:
- הדיסק ב־Space חינמי הוא זמני. בכל הפעלה מחדש המסד יורד שוב והאינדקס נבנה מחדו. Persistent storage (בתשלום) שומר אותם.
- Space חינמי נרדם אחרי 48 שעות בלי שימוש. הבקשה הראשונה מעירה אותו, ולפעמים לוקח לה דקה עד שה־AI מקבל תשובה.
- ה־Space יכול להיות פרטי או ציבורי. הגישה ל־MCP מוגנת בכל מקרה ב־`MCP_PATH_TOKEN`.

## הכלים

| כלי | מה הוא עושה |
| --- | --- |
| `search_text` | חיפוש מלא בכל השורות. מודים: `smart` (כל המילים, גם חלק ממילה), `exact` (ביטוי מדויק), `literal` (מחרוזת בתוך מילה). מסננים: ספר, קטגוריה (כולל תתי־קטגוריות), ספרי בסיס בלבד. |
| `list_categories` | עץ הקטגוריות עם מספר ספרים בכל אחת. |
| `list_books` | ספרים לפי קטגוריה, מחבר או שם/ראשי תיבות. |
| `get_book` | מטא־נתונים: מסלול קטגוריה, מחברים, נושאים, אורך. |
| `get_toc` | תוכן העניינים של ספר, עם השורה שכל כותרת מתחילה בה. |
| `read_book` | קריאת שורות רצופות, או סביב שורה מסוימת. |
| `get_line` | שורה אחת עם הציון והכותרת שלה. |
| `get_links` | פירושים על השורה ומקורות שהיא מצטטת, מתוך גרף הקישורים של הספרייה. |
| `get_author` | כרטיס מחבר: שנים, תקופה, ביוגרפיה וספרים. |
| `resolve_reference` | המרת ציון כמו `ברכות ב, א` לשורה המדויקת. |
| `build_search_index` | מצב האינדקס, ובנייה מחדש אם חסר או לא מעודכן. |
| `library_info` | גודל הספרייה ומצב האינדקס. |

כל תוצאה מחזירה `lineId`, שם ספר, ציון (`reference`) ותקציר. מודל יכול להעביר את ה־`lineId` ל־`read_book` או ל־`get_links`.

## מגבלות שכדאי לדעת

- החיפוש לקסיקלי. הוא לא "מבין" משמעות ולא מרחיב לפי מילון; הוא כן סובלני לניקוד, לאותיות סופיות, לגרשיים ולחלקי מילים.
- בלי אינדקס `search_text` עדיין עובד, אבל סורק את הטבלה (`LIKE`) ולכן איטי. `build_search_index` פותר את זה.
- אחרי עדכון מסד הנתונים יש לבנות את האינדקס מחדש. `search_text` מסמן שהאינדקס לא מעודכן דרך `library_info`.

## למה לא GitHub Pages

GitHub Pages מגיש קבצים סטטיים בלבד. אין בו תהליך שרץ על השרת, ולכן שרת MCP לא יכול לרוץ שם — לא stdio ולא HTTP.

האפשרויות בפועל:

1. **מקומי** — הקוד ב־GitHub, והמודל מריץ אותו על המחשב שלך דרך stdio. עובד עם Claude Desktop, Claude Code, Cursor, VS Code, Codex ו־LM Studio.
2. **שרת remote** — מריצים את השרת במצב `--http` על אחסון שמריץ Node ויש לו את `seforim.db`: Hugging Face Spaces (מדריך למעלה), VPS, Railway, Fly.io, Render, או Docker על שרת שלך. GitHub Actions בונה את הפרויקט ובודק אותו, אבל לא מארח אותו.
3. **פרסום חבילה** — `npm publish` מתוך `mcp-server`, ואז `npx zayit-mcp` אצל המשתמש.
