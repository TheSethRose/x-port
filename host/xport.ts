#!/usr/bin/env bun
// X-Port: native messaging host and command line tool.
// Bun 1.4, bun:sqlite, no packages. Times are unix seconds. IDs are strings.

import { Database } from "bun:sqlite";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { DEFAULT_SERVER, MIN_SYNC_VERSION, VERSION, cmdConnect, cmdDisconnect, cmdSync, dbPath, readConfig,
  syncDue, syncStatus, versionAtLeast } from "./sync.ts";
import { applyUpdate, cmdUpdate, updateDue, updateInfo, writeState } from "./update.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS posts(
  id TEXT PRIMARY KEY, author TEXT, author_name TEXT, verified INTEGER,
  text TEXT, text_cut INTEGER, lang TEXT, created_at INTEGER,
  kind TEXT, thread_id TEXT, reply_to TEXT, quote_author TEXT, quote_text TEXT,
  links TEXT, media TEXT, bookmarked INTEGER, first_seen INTEGER, last_seen INTEGER,
  replies INTEGER, reposts INTEGER, likes INTEGER, bookmarks INTEGER, views INTEGER,
  protected INTEGER, quote_protected INTEGER, text_v INTEGER, quote_v INTEGER);
CREATE TABLE IF NOT EXISTS sightings(
  post_id TEXT, sid TEXT, mine INTEGER, dirty INTEGER,
  seen_at INTEGER, surface TEXT, context TEXT, on_screen INTEGER,
  reposted_by TEXT, replies INTEGER, reposts INTEGER, likes INTEGER, bookmarks INTEGER, views INTEGER);
CREATE TABLE IF NOT EXISTS trends(
  tid TEXT, mine INTEGER, dirty INTEGER,
  seen_at INTEGER, surface TEXT, rank INTEGER, name TEXT, category TEXT, detail TEXT);
CREATE TABLE IF NOT EXISTS authors(
  handle TEXT PRIMARY KEY, name TEXT, verified INTEGER, followers INTEGER,
  following INTEGER, bio TEXT, updated_at INTEGER, protected INTEGER, dirty INTEGER);
CREATE TABLE IF NOT EXISTS health(day TEXT, surface TEXT, drawn INTEGER, saved INTEGER, skipped INTEGER, failed INTEGER,
  PRIMARY KEY(day, surface));
CREATE TABLE IF NOT EXISTS sync(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS pool_searches(term TEXT PRIMARY KEY, users INTEGER, last_seen INTEGER);
CREATE VIRTUAL TABLE IF NOT EXISTS posts_fts USING fts5(
  text, quote_text, author, content='posts', content_rowid='rowid');
CREATE TRIGGER IF NOT EXISTS posts_ai AFTER INSERT ON posts BEGIN
  INSERT INTO posts_fts(rowid, text, quote_text, author)
  VALUES (new.rowid, new.text, new.quote_text, new.author); END;
CREATE TRIGGER IF NOT EXISTS posts_ad AFTER DELETE ON posts BEGIN
  INSERT INTO posts_fts(posts_fts, rowid, text, quote_text, author)
  VALUES ('delete', old.rowid, old.text, old.quote_text, old.author); END;
CREATE TRIGGER IF NOT EXISTS posts_au AFTER UPDATE ON posts BEGIN
  INSERT INTO posts_fts(posts_fts, rowid, text, quote_text, author)
  VALUES ('delete', old.rowid, old.text, old.quote_text, old.author);
  INSERT INTO posts_fts(rowid, text, quote_text, author)
  VALUES (new.rowid, new.text, new.quote_text, new.author); END;
CREATE INDEX IF NOT EXISTS posts_first_seen ON posts(first_seen);
CREATE INDEX IF NOT EXISTS posts_author ON posts(author);
CREATE INDEX IF NOT EXISTS sightings_post_seen ON sightings(post_id, seen_at);
CREATE INDEX IF NOT EXISTS trends_seen ON trends(seen_at);
CREATE INDEX IF NOT EXISTS sightings_surface_seen ON sightings(surface, seen_at);
`;

const STOP = new Set(("a about after all also am an and any are as at be been before being but by can could did do does "
  + "for from get got had has have he her here him his how i if in into is it its just like me more most my no not now "
  + "of off on one only or other our out over own said same she so some still such than that the their them then there "
  + "these they think this those through to too under up us use very want was way we well were what when where which "
  + "while who why will with would you your yours rt via amp "
  // Filler that says nothing about a topic.
  + "should shouldn't even ever never always good great bad best better much many lot lots really actually literally "
  + "going gonna go goes gone went come comes came make makes made making take takes took know knows knew see sees saw "
  + "say says saying tell told thing things something anything everything nothing someone anyone everyone people "
  + "time times day days today tomorrow yesterday week weeks month months year years ago new old big little long "
  + "first last next every each both few two three back again away around because since until though although "
  + "don't doesn't didn't can't won't isn't aren't wasn't it's i'm i've i'll i'd you're you've you'll that's there's "
  + "gets getting they're we're he's she's let's what's who's cannot may might must shall need needs yes yeah okay let lets put "
  + "look looks right left sure maybe probably already yet soon here's im dont cant thats").split(" "));
// Everyday words. They may sit inside a phrase ("open source") but never count as a topic alone,
// and a phrase made only of them ("real work") is dropped.
const COMMON = new Set(("work works worked working real built build builds building team teams open opens opened using "
  + "used uses life live lives living across entire full fully question questions ask asks asked asking answer answers "
  + "needed feel feels felt looked looking find finds found give gives gave given keep keeps kept run runs running ran "
  + "start starts started starting stop stops stopped try tries tried trying turn turns turned show shows showed shown "
  + "help helps helped call calls called move moves moved play plays played pay pays paid read reads reading write "
  + "writes wrote written writing talk talks talked talking mean means meant seem seems happen happens happened change "
  + "changes changed set sets end ends ended win wins won lose loses lost love loves loved hate hates like likes liked "
  + "hope hopes wish thank thanks happy sad glad sorry true false wrong high low hard easy fast slow early late second "
  + "third whole half part parts point points case cases fact facts idea ideas kind sort type types side sides place "
  + "places world country countries home house man men woman women guy guys kid kids friend friends person family "
  + "number numbers bit level levels line lines top bottom front head hand hands eye eyes word words name names story "
  + "stories post posts posted posting tweet tweets thread threads reply replies comment comments video videos photo "
  + "photos pic pics link links page pages site sites news money free cost price job jobs company companies business "
  + "product products user users absolutely completely totally simply basically likely almost enough quite rather "
  + "pretty super different similar various several couple another either neither able possible impossible important "
  + "major minor huge small large tiny massive crazy insane wild amazing awesome incredible beautiful cool nice fine "
  + "yep nope lol lmao wow damn shit fuck fucking hell god please welcome hello hey one four five six seven eight nine "
  + "ten hundred thousand million billion morning night tonight hour hours minute minutes moment later once twice "
  + "getting gets become becomes became bring brings brought buy buys bought sell sells sold send sends sent hear "
  + "heard watch watching wait waiting stay leave leaves follow follows followed following join joined share shared "
  + "check learn learned learning understand believe remember forget guess wonder care matter matters related latest "
  + "current currently recently finally literally honestly exactly especially instead without within along between "
  + "against toward towards around behind beyond inside outside above below near far else anyway however whether "
  + "per plus minus less least most more than then also just still even ever feature features version versions "
  + "update updates updated launch launched launches release released releases announce announced support supports "
  + "create creates created creating add adds added adding fix fixed fixes test tests tested testing ship shipped "
  + "week weekend month year stuff way ways reason reasons problem problems issue issues result results example "
  + "seen wanted step steps stage stages gets tool tools system systems "
  + "examples everyone anybody nobody yourself myself themselves itself himself herself ours theirs mine").split(" "));
const COLS = ["replies", "reposts", "likes", "bookmarks", "views"];

// ---------- helpers ----------

const now = () => Math.floor(Date.now() / 1000);

function num(v: any): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[,_\s]/g, ""));
  return Number.isFinite(n) ? Math.trunc(n) : null;
}
function str(v: any): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s : null;
}
function jsonish(v: any): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return v;
  try { return JSON.stringify(v); } catch { return null; }
}
function dayStart(ts = now()): number {
  const d = new Date(ts * 1000);
  d.setHours(0, 0, 0, 0);
  return Math.floor(d.getTime() / 1000);
}
function dayString(ts = now()): string {
  const d = new Date(ts * 1000), p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function stamp(ts: number | null): string {
  if (!ts) return "-";
  const d = new Date(ts * 1000), p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function ago(ts: number | null): string {
  if (!ts) return "-";
  const s = Math.max(0, now() - ts);
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${(s / 3600).toFixed(1)}h`;
  return `${(s / 86400).toFixed(1)}d`;
}
function compact(n: number | null): string {
  if (n === null || n === undefined) return "?";
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}m`;
}
function oneLine(text: any, max = 180): string {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max - 3) + "..." : s;
}
function parseDur(s: string): number {
  const m = /^(\d+)\s*([smhdw])$/i.exec(String(s).trim());
  if (!m) throw new Error(`bad duration: ${s} (use 30m, 24h, 7d, 2w)`);
  const unit = m[2].toLowerCase(), n = Number(m[1]);
  return n * (unit === "s" ? 1 : unit === "m" ? 60 : unit === "h" ? 3600 : unit === "d" ? 86400 : 604800);
}
function median(xs: number[]): number {
  if (!xs.length) return 0;
  const a = [...xs].sort((x, y) => x - y), mid = a.length >> 1;
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}
function dbBytes(): number {
  try { return statSync(dbPath()).size; } catch { return 0; }
}

// Columns added after the first release. Only columns, indexes and tables are added, so this is
// safe to run on every open, including on a database made by the current code.
const MIGRATIONS: Record<string, [string, string][]> = {
  posts: [["protected", "INTEGER"], ["quote_protected", "INTEGER"], ["text_v", "INTEGER"], ["quote_v", "INTEGER"]],
  sightings: [["sid", "TEXT"], ["mine", "INTEGER"], ["dirty", "INTEGER"]],
  trends: [["tid", "TEXT"], ["mine", "INTEGER"], ["dirty", "INTEGER"]],
  authors: [["protected", "INTEGER"], ["dirty", "INTEGER"]],
};

// Rows that exist before the migration get sid or tid, mine = 1 and dirty = 0: they were captured
// before lock detection, so they never upload.
function migrate(db: Database) {
  const missing: [string, string, string][] = [];
  for (const [table, cols] of Object.entries(MIGRATIONS)) {
    const have = new Set((db.query(`PRAGMA table_info(${table})`).all() as any[]).map((c) => String(c.name)));
    for (const [name, type] of cols) if (!have.has(name)) missing.push([table, name, type]);
  }
  // A database that is already current takes no write lock here.
  if (missing.length) {
    db.transaction(() => {
      for (const [table, name, type] of missing) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
      const added = new Set(missing.map(([table, name]) => `${table}.${name}`));
      for (const [table, col] of [["sightings", "sid"], ["trends", "tid"]] as const) {
        if (!added.has(`${table}.${col}`)) continue;
        const edit = db.query(`UPDATE ${table} SET ${col} = ?, mine = 1, dirty = 0 WHERE rowid = ?`);
        for (const r of db.query(`SELECT rowid AS rid FROM ${table} WHERE ${col} IS NULL`).all() as any[]) edit.run(randomUUID(), r.rid);
      }
      if (added.has("authors.dirty")) db.exec("UPDATE authors SET dirty = 0 WHERE dirty IS NULL");
      if (added.has("authors.protected")) db.exec("UPDATE authors SET protected = 0 WHERE protected IS NULL");
      // posts.protected and quote_protected stay NULL on older rows, which every reader treats as 0.
    }).immediate();
  }
  // New rows always carry an id, so a NULL sid or tid can only come from an older database.
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS sightings_sid ON sightings(sid);
    CREATE UNIQUE INDEX IF NOT EXISTS trends_tid ON trends(tid);`);
}

function openDb(readonly = false): Database {
  const path = dbPath();
  if (!readonly && path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  let db: Database;
  try {
    db = new Database(path, { readonly, create: !readonly });
  } catch (e: any) {
    throw new Error(`cannot open ${path}: ${e?.message ?? e}`);
  }
  db.exec("PRAGMA busy_timeout = 5000");
  if (!readonly) {
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");
    db.exec(SCHEMA);
    migrate(db);
  }
  return db;
}

// ---------- ingest ----------

function ingestPost(db: Database, p: any, ts: number, syncable: boolean) {
  if (!p || p.id === null || p.id === undefined || p.id === "") return;
  const id = String(p.id), seenAt = num(p.seen_at) ?? ts;
  const surface = str(p.surface) ?? "other", context = str(p.context);
  const ex = db.query("SELECT * FROM posts WHERE id = ?").get(id) as any;
  const dirty = syncable ? 1 : 0;

  const cutIn = p.text_cut === null || p.text_cut === undefined ? null : (p.text_cut ? 1 : 0);
  let text = ex?.text ?? null, textCut = ex?.text_cut ?? null;
  // A cut text never replaces a known full one.
  const guarded = typeof p.text === "string" && !!ex && ex.text_cut === 0 && cutIn !== 0;
  // Provenance: the stored text and quote fields upload only when a capture carrying `v` set them
  // last. Text or a quote first stored by an old extension therefore never leaves this machine.
  let textV = ex?.text_v ?? null, quoteV = ex?.quote_v ?? null;
  if (typeof p.text === "string" && !guarded) { text = p.text; textCut = cutIn; textV = syncable ? 1 : 0; }
  const quoteAuthor = str(p.quote_author), quoteText = str(p.quote_text);
  if (quoteAuthor !== null || quoteText !== null) quoteV = syncable ? 1 : 0;

  const row = {
    id, author: str(p.author) ?? ex?.author ?? null, author_name: str(p.author_name) ?? ex?.author_name ?? null,
    verified: num(p.verified) ?? ex?.verified ?? null, text, text_cut: textCut, text_v: textV,
    lang: str(p.lang) ?? ex?.lang ?? null, created_at: num(p.created_at) ?? ex?.created_at ?? null,
    kind: str(p.kind) ?? ex?.kind ?? null, thread_id: str(p.thread_id) ?? ex?.thread_id ?? null,
    reply_to: str(p.reply_to) ?? ex?.reply_to ?? null, quote_author: quoteAuthor ?? ex?.quote_author ?? null,
    quote_text: quoteText ?? ex?.quote_text ?? null, quote_v: quoteV, links: jsonish(p.links) ?? ex?.links ?? null,
    media: jsonish(p.media) ?? ex?.media ?? null, bookmarked: Math.max(num(p.bookmarked) ?? 0, ex?.bookmarked ?? 0),
    first_seen: ex?.first_seen ?? seenAt, last_seen: Math.max(ex?.last_seen ?? 0, seenAt),
    replies: num(p.replies) ?? ex?.replies ?? null, reposts: num(p.reposts) ?? ex?.reposts ?? null,
    likes: num(p.likes) ?? ex?.likes ?? null, bookmarks: num(p.bookmarks) ?? ex?.bookmarks ?? null,
    views: num(p.views) ?? ex?.views ?? null,
    // A lock seen once is never forgotten.
    protected: Math.max(num(p.protected) ?? 0, num(ex?.protected) ?? 0),
    quote_protected: Math.max(num(p.quote_protected) ?? 0, num(ex?.quote_protected) ?? 0) };
  const cols = Object.keys(row);
  db.query(`INSERT INTO posts(${cols.join(",")}) VALUES(${cols.map(() => "?").join(",")})
    ON CONFLICT(id) DO UPDATE SET ${cols.filter((c) => c !== "id").map((c) => `${c} = excluded.${c}`).join(", ")}`)
    .run(...(cols.map((c) => (row as any)[c]) as any[]));

  // One sighting per post+surface+context; renewed only after 30 minutes with changed counts.
  // Only this machine's rows are matched, so a pooled row is never written by a capture.
  const last = db.query(
    `SELECT rowid AS rid, * FROM sightings WHERE post_id = ? AND surface = ? AND context IS ? AND COALESCE(mine, 1) = 1
     ORDER BY seen_at DESC, rowid DESC LIMIT 1`
  ).get(id, surface, context) as any;
  const counts = COLS.map((k) => num(p[k]));
  const onScreen = Math.max(last?.on_screen ?? 0, p.on_screen ? 1 : 0);
  const changed = !!last && counts.some((v, i) => v !== null && v !== last[COLS[i]]);
  const insert = () => db.query(
    `INSERT INTO sightings(post_id, sid, mine, dirty, seen_at, surface, context, on_screen, reposted_by, ${COLS.join(",")})
     VALUES(?,?,?,?,?,?,?,?,?,${COLS.map(() => "?").join(",")})`
  ).run(id, randomUUID(), 1, dirty, seenAt, surface, context, onScreen,
    str(p.reposted_by) ?? last?.reposted_by ?? null, ...(counts as any[]));

  if (!last) insert();
  else if (seenAt - last.seen_at >= 1800 && changed) insert();
  else db.query(
    `UPDATE sightings SET seen_at = MAX(COALESCE(seen_at, 0), ?), on_screen = MAX(COALESCE(on_screen, 0), ?),
       reposted_by = COALESCE(?, reposted_by), dirty = COALESCE(dirty, 0) + COALESCE(?, 0),
       ${COLS.map((k) => `${k} = COALESCE(?, ${k})`).join(", ")}
     WHERE rowid = ?`
  ).run(seenAt, onScreen, str(p.reposted_by), dirty, ...(counts as any[]), last.rid);
}

function ingestTrend(db: Database, t: any, syncable: boolean) {
  const name = str(t?.name);
  if (!name) return;
  const seenAt = num(t.seen_at) ?? now(), surface = str(t.surface) ?? "other";
  const rank = num(t.rank), category = str(t.category), detail = str(t.detail), dirty = syncable ? 1 : 0;
  // One row per name and surface per 30 minutes: update the latest row inside the window,
  // otherwise open a new snapshot. seen_at is left alone so snapshots keep a 30-minute cadence.
  // Only this machine's rows are matched.
  const last = db.query(
    `SELECT rowid AS rid, seen_at FROM trends WHERE name = ? AND surface = ? AND COALESCE(mine, 1) = 1
     ORDER BY seen_at DESC, rowid DESC LIMIT 1`
  ).get(name, surface) as any;
  if (last && seenAt - last.seen_at < 1800) {
    db.query(`UPDATE trends SET rank = COALESCE(?, rank), category = COALESCE(?, category), detail = COALESCE(?, detail),
        dirty = COALESCE(dirty, 0) + COALESCE(?, 0) WHERE rowid = ?`)
      .run(rank, category, detail, dirty, last.rid);
  } else {
    db.query("INSERT INTO trends(tid, mine, dirty, seen_at, surface, rank, name, category, detail) VALUES(?,?,?,?,?,?,?,?,?)")
      .run(randomUUID(), 1, dirty, seenAt, surface, rank, name, category, detail);
  }
}

function ingestAuthor(db: Database, a: any, ts: number, syncable: boolean) {
  const handle = str(a?.handle)?.replace(/^@/, "");
  if (!handle) return;
  db.query(`INSERT INTO authors(handle, name, verified, followers, following, bio, updated_at, protected, dirty)
    VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(handle) DO UPDATE SET name = COALESCE(excluded.name, name),
      verified = COALESCE(excluded.verified, verified), followers = COALESCE(excluded.followers, followers),
      following = COALESCE(excluded.following, following), bio = COALESCE(excluded.bio, bio),
      protected = MAX(COALESCE(excluded.protected, 0), COALESCE(protected, 0)),
      dirty = COALESCE(dirty, 0) + COALESCE(excluded.dirty, 0),
      updated_at = excluded.updated_at`)
    .run(handle, str(a.name), num(a.verified), num(a.followers), num(a.following), str(a.bio), ts,
      num(a.protected) ?? 0, syncable ? 1 : 0);
}

function ingestAll(db: Database, msg: any): number {
  const ts = now(), day = dayString(ts);
  // Only an extension that reports a version this host can sync creates uploadable rows.
  const syncable = versionAtLeast(msg?.v, MIN_SYNC_VERSION);
  db.transaction(() => {
    for (const p of Array.isArray(msg.posts) ? msg.posts : []) ingestPost(db, p, ts, syncable);
    for (const t of Array.isArray(msg.trends) ? msg.trends : []) ingestTrend(db, t, syncable);
    for (const a of Array.isArray(msg.authors) ? msg.authors : []) ingestAuthor(db, a, ts, syncable);
    for (const h of Array.isArray(msg.health) ? msg.health : []) {
      const surface = str(h?.surface);
      if (!surface) continue;
      db.query(`INSERT INTO health(day, surface, drawn, saved, skipped, failed) VALUES(?,?,?,?,?,?)
        ON CONFLICT(day, surface) DO UPDATE SET drawn = COALESCE(drawn, 0) + excluded.drawn,
          saved = COALESCE(saved, 0) + excluded.saved, skipped = COALESCE(skipped, 0) + excluded.skipped,
          failed = COALESCE(failed, 0) + excluded.failed`)
        .run(day, surface, num(h.drawn) ?? 0, num(h.saved) ?? 0, num(h.skipped) ?? 0, num(h.failed) ?? 0);
    }
  })();
  return postsFirstSeenToday(db);
}

function postsFirstSeenToday(db: Database): number {
  return Number((db.query("SELECT COUNT(*) AS n FROM posts WHERE first_seen >= ?").get(dayStart()) as any)?.n ?? 0);
}

// ---------- reads ----------

type Opts = { since?: string; limit?: number; surface?: string; context?: string; author?: string;
  lang?: string; kind?: string; minLikes?: number; by?: string;
  // Side panel only: post-date window, sort direction, search words, several authors, post format.
  posted?: string; dir?: string; q?: string; authors?: string[]; format?: string };
type Ranked = { id: string; author: string | null; text: string | null; created_at: number | null;
  seen_at: number | null; likes: number | null; views: number | null; replies: number | null;
  reposts: number | null; bookmarks: number | null; speed: number | null; rate: number | null;
  lift: number | null; age: number | null; projected: number | null; estimated: boolean; rough: boolean };

// Every word must match, as a prefix. Null when the text holds no searchable word.
function ftsMatch(words: string): string | null {
  const terms = words.toLowerCase().match(/[a-z0-9_]+/g) ?? [];
  return terms.length ? terms.map((t) => `"${t}"*`).join(" AND ") : null;
}

const FORMATS: Record<string, (a: string) => string> = {
  photo: (a) => `${a}.media LIKE '%photo%'`,
  video: (a) => `(${a}.media LIKE '%video%' OR ${a}.media LIKE '%gif%')`,
  link: (a) => `COALESCE(${a}.links, '') != ''`,
  text: (a) => `COALESCE(${a}.media, '') = '' AND COALESCE(${a}.links, '') = ''`,
};

function postFilters(o: Opts, alias = "p"): { sql: string[]; params: any[] } {
  const w: string[] = [], params: any[] = [];
  if (o.posted) { w.push(`COALESCE(${alias}.created_at, ${alias}.first_seen) >= ?`); params.push(now() - parseDur(o.posted)); }
  if (o.authors?.length) { w.push(`lower(${alias}.author) IN (${o.authors.map(() => "?").join(",")})`); params.push(...o.authors.map((a) => a.toLowerCase())); }
  if (o.format && FORMATS[o.format]) w.push(FORMATS[o.format](alias));
  const match = o.q ? ftsMatch(o.q) : null;
  if (match) { w.push(`${alias}.rowid IN (SELECT rowid FROM posts_fts WHERE posts_fts MATCH ?)`); params.push(match); }
  if (o.since) { w.push(`${alias}.first_seen >= ?`); params.push(now() - parseDur(o.since)); }
  if (o.surface) { w.push(`EXISTS (SELECT 1 FROM sightings s2 WHERE s2.post_id = ${alias}.id AND s2.surface = ?)`); params.push(o.surface); }
  if (o.context) { w.push(`EXISTS (SELECT 1 FROM sightings s3 WHERE s3.post_id = ${alias}.id AND lower(s3.context) = lower(?))`); params.push(o.context); }
  if (o.author) { w.push(`lower(${alias}.author) = ?`); params.push(o.author.toLowerCase().replace(/^@/, "")); }
  if (o.lang) { w.push(`${alias}.lang = ?`); params.push(o.lang); }
  if (o.kind) { w.push(`${alias}.kind = ?`); params.push(o.kind); }
  if (o.minLikes != null) { w.push(`COALESCE(${alias}.likes, 0) >= ?`); params.push(o.minLikes); }
  return { sql: w, params };
}

const RATE_MIN_VIEWS = 1000;

const SORT_KEYS: Record<string, keyof Ranked> = { speed: "speed", likes: "likes", views: "views", rate: "rate", lift: "lift",
  replies: "replies", reposts: "reposts", bookmarks: "bookmarks", new: "created_at", projected: "projected" };

// Projected views: a post's views at 48 hours old, the age where For You stops serving it.
// The model starts from the built-in curve below and replaces it bin by bin with local evidence:
// growth measured from posts in this capture that were read at two ages.
// A reading under 2 hours old missed by about 70% when tested, so its estimate is marked rough.
const AGE_BINS = [0, 0.5, 1, 2, 4, 6, 9, 12, 18, 24, 36, 48].map((h) => h * 3600);
const FULL_AGE = AGE_BINS[AGE_BINS.length - 1];
const ROUGH_AGE = 2 * 3600;
const MIN_PAIR_POSTS = 3;
// Measured from about 1,900 captured posts in November 2026; used for an age bin until this
// database has its own evidence for that bin. Aligned with AGE_BINS by index.
const DEFAULT_SHARES = [0.0453, 0.128, 0.2175, 0.3425, 0.4492, 0.5576, 0.6328, 0.7239, 0.792, 0.792, 0.8206, 1];
const ageBin = (age: number) => AGE_BINS.filter((edge) => age >= edge).length - 1;

// For each age bin, the share of its 48-hour views a post has usually reached. A bin with local
// evidence uses it; every other bin uses DEFAULT_SHARES.
function viewShares(db: Database): Map<number, number> {
  const firstRead = new Map<string, Map<number, number>>();
  for (const r of db.query(`SELECT s.post_id, s.seen_at - p.created_at AS age, s.views FROM sightings s
       JOIN posts p ON p.id = s.post_id WHERE s.views > 0 AND s.seen_at - p.created_at >= ?
       ORDER BY s.seen_at, s.rowid`).all(AGE_BINS[0]) as any[]) {
    const bins = firstRead.get(r.post_id) ?? new Map<number, number>();
    if (!bins.has(ageBin(r.age))) bins.set(ageBin(r.age), r.views);
    firstRead.set(r.post_id, bins);
  }
  // Growth from one age bin to a later one, in logs, for every post read in both.
  const growth = new Map<string, number[]>();
  for (const bins of firstRead.values()) {
    const read = [...bins].sort((a, b) => a[0] - b[0]);
    read.forEach(([i, early], x) => read.slice(x + 1).forEach(([j, late]) => {
      if (late >= early) growth.set(`${i}-${j}`, [...(growth.get(`${i}-${j}`) ?? []), Math.log(late / early)]);
    }));
  }
  const links = [...growth].filter(([, logs]) => logs.length >= MIN_PAIR_POSTS).map(([key, logs]) => {
    const [i, j] = key.split("-").map(Number);
    return { i, j, log: median(logs), n: logs.length };
  });
  // Each bin's log share is the weighted average of what its links say, with the 48-hour bin fixed at 0.
  const last = AGE_BINS.length - 1, logShare = new Map<number, number>([[last, 0]]);
  for (let pass = 0; pass < 200; pass++) {
    for (let b = 0; b < last; b++) {
      let sum = 0, weight = 0;
      for (const l of links) {
        if (l.i === b && logShare.has(l.j)) { sum += l.n * (logShare.get(l.j)! - l.log); weight += l.n; }
        if (l.j === b && logShare.has(l.i)) { sum += l.n * (logShare.get(l.i)! + l.log); weight += l.n; }
      }
      if (weight) logShare.set(b, sum / weight);
    }
  }
  // A bin with local evidence keeps it; every other bin takes the built-in share.
  // View counts only go up, so a younger bin can't be further along than an older one.
  const shares = new Map<number, number>();
  let cap = 1;
  for (let b = last; b >= 0; b--) {
    cap = Math.min(cap, logShare.has(b) ? Math.exp(logShare.get(b)!) : DEFAULT_SHARES[b]);
    shares.set(b, cap);
  }
  return shares;
}

function rankPosts(db: Database, o: Opts): Ranked[] {
  return rankAll(db, o).slice(0, o.limit ?? 20);
}

// Every post that passes the filters, sorted. Posts with no value for the sort key go last either way.
function rankAll(db: Database, o: Opts): Ranked[] {
  const f = postFilters(o), where = f.sql.length ? "WHERE " + f.sql.join(" AND ") : "";
  const rows = db.query(`WITH first AS (
       SELECT post_id, likes, seen_at, ROW_NUMBER() OVER (PARTITION BY post_id ORDER BY seen_at, rowid) AS rn
       FROM sightings)
     SELECT p.id, p.author, p.text, p.created_at, p.first_seen, p.last_seen, p.likes, p.views,
            p.replies, p.reposts, p.bookmarks, f.likes AS s_likes, f.seen_at AS s_seen
     FROM posts p LEFT JOIN first f ON f.post_id = p.id AND f.rn = 1 ${where}`).all(...(f.params as any[])) as any[];

  const byAuthor = new Map<string, { id: string; likes: number }[]>();
  for (const r of db.query("SELECT id, author, likes FROM posts WHERE author IS NOT NULL AND likes IS NOT NULL").all() as any[]) {
    const k = String(r.author).toLowerCase();
    byAuthor.set(k, [...(byAuthor.get(k) ?? []), { id: r.id, likes: r.likes }]);
  }

  const shares = viewShares(db);
  const out: Ranked[] = rows.map((r) => {
    const likes = r.s_likes ?? r.likes, seenAt = r.s_seen ?? r.first_seen;
    // projected: the latest view count, scaled up by how far along posts usually are at that age.
    const readAge = r.created_at && r.last_seen ? r.last_seen - r.created_at : null;
    const share = readAge === null ? undefined : shares.get(ageBin(readAge));
    // Zero views so far is nothing to scale up, so a young post with none has no estimate.
    const projected = r.views != null && share && (r.views > 0 || readAge! >= FULL_AGE) ? r.views / share : null;
    const estimated = projected !== null && readAge! < FULL_AGE;
    const rough = estimated && readAge! < ROUGH_AGE;
    // speed uses the earliest sighting, floored at 0.5 hours of age.
    const hours = r.created_at && seenAt ? Math.max((seenAt - r.created_at) / 3600, 0.5) : null;
    const speed = likes !== null && hours !== null ? likes / hours : null;
    // rate needs enough views to mean something; a post with 5 views and 1 like is noise.
    const rate = likes !== null && r.views >= RATE_MIN_VIEWS ? likes / r.views : null;
    const others = (byAuthor.get(String(r.author ?? "").toLowerCase()) ?? []).filter((x) => x.id !== r.id);
    const base = others.length >= 3 ? median(others.map((x) => x.likes)) : 0;
    // lift: likes against the same author's median over their other saved posts (needs 3+).
    const lift = likes !== null && base > 0 ? likes / base : null;
    return { id: String(r.id), author: r.author, text: r.text, created_at: r.created_at, seen_at: seenAt ?? null,
      likes, views: r.views, replies: r.replies, reposts: r.reposts, bookmarks: r.bookmarks, speed, rate, lift, age: hours,
      projected, estimated, rough };
  });

  const key = SORT_KEYS[(o.by ?? "speed").toLowerCase()] ?? "speed", sign = o.dir === "asc" ? 1 : -1;
  out.sort((a, b) => {
    const x = a[key] as number | null, y = b[key] as number | null;
    if (x === null || y === null) return (x === null ? 1 : 0) - (y === null ? 1 : 0);
    return sign * (x - y);
  });
  return out;
}

function metrics(r: Ranked, by: keyof Ranked): string {
  const v = r[by];
  const parts = [`${by}=${v === null ? "?" : Number(v).toFixed(2)}`, `likes=${compact(r.likes)}`, `views=${compact(r.views)}`];
  for (const k of ["replies", "reposts", "bookmarks"] as const) if (r[k] !== null) parts.push(`${k}=${compact(r[k])}`);
  if (r.age !== null) parts.push(`age=${r.age < 1 ? `${Math.round(r.age * 60)}m` : `${r.age.toFixed(1)}h`}`);
  return parts.join(" ");
}

function searchPosts(db: Database, words: string, o: Opts): any[] {
  const match = ftsMatch(words);
  if (!match) throw new Error("search needs at least one word");
  const f = postFilters(o);
  return db.query(`SELECT p.*, bm25(posts_fts) AS score FROM posts_fts
     JOIN posts p ON p.rowid = posts_fts.rowid
     WHERE ${["posts_fts MATCH ?", ...f.sql].join(" AND ")} ORDER BY score LIMIT ?`)
    .all(match, ...(f.params as any[]), o.limit ?? 20) as any[];
}

function trendSummary(db: Database, since = 86400, limit = 20) {
  return db.query(`SELECT name, MAX(surface) AS surface, MAX(category) AS category, COUNT(*) AS seen, MIN(rank) AS best, MAX(seen_at) AS last
     FROM trends WHERE seen_at >= ? GROUP BY name ORDER BY seen DESC, last DESC LIMIT ?`)
    .all(now() - since, limit) as any[];
}
function searchesToday(db: Database, since = 86400) {
  return db.query(`SELECT DISTINCT context FROM sightings
     WHERE surface = 'search' AND context IS NOT NULL AND seen_at >= ? ORDER BY context LIMIT 50`)
    .all(now() - since) as any[];
}
// Terms three or more people searched for, kept by a pull. Empty until then.
function poolSearches(db: Database) {
  return db.query("SELECT term, users FROM pool_searches ORDER BY users DESC, last_seen DESC, term LIMIT 50").all() as any[];
}
function healthToday(db: Database) {
  return db.query("SELECT * FROM health WHERE day = ? ORDER BY surface").all(dayString()) as any[];
}
function lastCapture(db: Database): number | null {
  // This machine's rows only: pooled ones say nothing about what this host recorded.
  const a = Number((db.query("SELECT MAX(seen_at) AS t FROM sightings WHERE COALESCE(mine, 1) = 1").get() as any)?.t ?? 0);
  const b = Number((db.query("SELECT MAX(seen_at) AS t FROM trends WHERE COALESCE(mine, 1) = 1").get() as any)?.t ?? 0);
  return Math.max(a, b) || null;
}

// ---------- topics ----------

function domainsOf(raw: any): string[] {
  if (!raw) return [];
  let arr: any[] = [];
  if (Array.isArray(raw)) arr = raw;
  else {
    const s = String(raw).trim();
    if (s.startsWith("[")) { try { arr = JSON.parse(s); } catch { arr = s.split(/[,\s]+/); } }
    else arr = s.split(/[,\s]+/);
  }
  const out: string[] = [];
  for (const v of arr) {
    const link = typeof v === "string" ? v : v && (v.domain ?? v.url ?? v.href);
    if (typeof link !== "string") continue;
    const d = link.trim().toLowerCase().replace(/^https?:\/\//, "").split(/[/?#]/)[0].replace(/^www\./, "");
    // X's own shortener and post links say nothing about where a link goes.
    if (d && d.includes(".") && !["t.co", "x.com", "twitter.com", "pic.x.com", "pic.twitter.com"].includes(d)) out.push(d);
  }
  return out;
}

function termsOf(p: any): string[] {
  const out: string[] = [];
  // Links are counted once, as domains, so their pieces ("https", "com") never become words.
  const body = String(p.text ?? "").toLowerCase()
    .replace(/https?:\/\/\S+/g, " ").replace(/\b[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?/g, " ").replace(/\u2019/g, "'");
  const toks = body.match(/[#$]?[a-z][a-z0-9_']*/g) ?? [];
  let prev: string | null = null;
  for (const t of toks) {
    if (t[0] === "#") { if (t.length > 2) out.push("hashtag:" + t); prev = null; continue; }
    if (t[0] === "$") { if (t.length > 2) out.push("cashtag:" + t); prev = null; continue; }
    if (t.length < 3 || STOP.has(t) || /^\d+$/.test(t)) { prev = null; continue; }
    out.push("word:" + t);
    if (prev) out.push(`phrase:${prev} ${t}`);
    prev = t;
  }
  for (const d of domainsOf(p.links)) out.push("domain:" + d);
  return out;
}

type TermCount = { w: number; n: number; authors: Set<string>; ids: string[]; top: string | null; topLikes: number };

// Counts terms in each post's own text. A quoted post is someone else's words, so it is left out.
function countTerms(db: Database, from: number, to: number, context?: string) {
  const map = new Map<string, TermCount>();
  const inContext = context ? " AND EXISTS (SELECT 1 FROM sightings s WHERE s.post_id = posts.id AND lower(s.context) = lower(?))" : "";
  const rows = db.query(`SELECT id, author, text, links, likes FROM posts WHERE first_seen >= ? AND first_seen < ?${inContext} ORDER BY first_seen, id`)
    .all(...([from, to, ...(context ? [context] : [])] as any[])) as any[];
  for (const r of rows) {
    const likes = Math.max(0, r.likes ?? 0), weight = Math.log(1 + likes), author = String(r.author ?? "").toLowerCase();
    for (const t of new Set(termsOf(r))) {
      const e = map.get(t) ?? { w: 0, n: 0, authors: new Set<string>(), ids: [], top: null, topLikes: -1 };
      e.w += weight; e.n += 1; e.ids.push(String(r.id));
      if (author) e.authors.add(author);
      if (likes > e.topLikes) { e.topLikes = likes; e.top = String(r.id); }
      map.set(t, e);
    }
  }
  // Fold a plural into its singular when both were seen ("agents" into "agent").
  for (const [term, e] of [...map]) {
    if (!term.startsWith("word:") || !term.endsWith("s")) continue;
    const base = map.get(term.slice(0, -1));
    if (!base) continue;
    const ids = new Set(base.ids);
    for (const id of e.ids) if (!ids.has(id)) { base.ids.push(id); base.n += 1; }
    base.w += e.w;
    for (const a of e.authors) base.authors.add(a);
    if (e.topLikes > base.topLikes) { base.topLikes = e.topLikes; base.top = e.top; }
    map.delete(term);
  }
  return map;
}

const isCommon = (w: string) => COMMON.has(w);
// A single word needs more authors behind it than a phrase, hashtag or link, and counts for less.
const MIN_AUTHORS: Record<string, number> = { word: 3 };
const SPECIFIC_BOOST = 3;

// A topic is something 2 or more authors wrote about. Phrases beat single words, everyday words never
// stand alone, and terms that come from the very same posts collapse into one.
function risingTerms(db: Database, since: string, limit: number, context?: string, kind?: string) {
  const span = parseDur(since), end = now(), start = end - span;
  const cur = countTerms(db, start, end + 1, context), prior = countTerms(db, start - 7 * 86400, start, context);
  const days = Math.max(span / 86400, 1 / 24);
  type Row = { term: string; kind: string; score: number; posts: number; authors: number; prior: number; top: string | null };
  const rows: (Row & { ids: string })[] = [];
  for (const [term, e] of cur) {
    const kind = term.split(":")[0], label = term.slice(kind.length + 1);
    if (e.authors.size < (MIN_AUTHORS[kind] ?? 2)) continue;
    if (kind === "word" && isCommon(label)) continue;
    if (kind === "phrase" && label.split(" ").every(isCommon)) continue;
    const priorW = prior.get(term)?.w ?? 0;
    const boost = kind === "word" ? 1 : SPECIFIC_BOOST;
    rows.push({ term, kind, score: (boost * ((e.w * 7) / days + 0.5)) / (priorW + 0.5), posts: e.n, authors: e.authors.size,
      prior: prior.get(term)?.n ?? 0, top: e.top, ids: e.ids.join(",") });
  }
  // Prefer the more specific term when two share the same posts.
  const rank = (k: string) => (k === "word" ? 1 : 0);
  rows.sort((a, b) => rank(a.kind) - rank(b.kind) || b.score - a.score || b.posts - a.posts);
  const seenSets = new Set<string>(), kept: (Row & { ids: string })[] = [];
  for (const r of rows) {
    if (seenSets.has(r.ids)) continue;
    if (r.kind === "word") {
      const w = r.term.slice(5);
      const covered = kept.some((k) => k.kind === "phrase" && k.term.slice(7).split(" ").includes(w) && k.posts >= 0.6 * r.posts);
      if (covered) continue;
    }
    seenSets.add(r.ids);
    kept.push(r);
  }
  kept.sort((a, b) => b.score - a.score || b.posts - a.posts);
  // The kind filter comes last, so a word a phrase already covers stays out either way.
  return kept.filter((r) => !kind || r.kind === kind).slice(0, limit).map(({ ids, ...r }) => r);
}

// ---------- output ----------

function printRows(rows: any[]) {
  if (!rows.length) return console.log("none");
  const cols = Object.keys(rows[0]);
  const fmt = (v: any) => (v === null || v === undefined ? "-" : String(v).replace(/[\t\n]/g, " "));
  console.log(cols.join("\t"));
  for (const r of rows) console.log(cols.map((c) => fmt(r[c])).join("\t"));
}

function postLine(p: any, tail: string): string {
  return [String(p.id), `@${String(p.author ?? "?").replace(/^@/, "")}`, tail, oneLine(p.text)].filter(Boolean).join(" ");
}
function countLine(p: any): string {
  return `likes=${compact(p.likes)} views=${compact(p.views)} replies=${compact(p.replies)} reposts=${compact(p.reposts)} bookmarks=${compact(p.bookmarks)} seen=${ago(p.first_seen)}`;
}

function topicLine(r: { term: string; score: number; posts: number; authors: number; prior: number; top: string | null }): string {
  return `${r.term} score=${r.score.toFixed(2)} posts=${r.posts} authors=${r.authors} prior=${r.prior} top=${r.top ?? "?"}`;
}

// ---------- commands ----------

function filtersFrom(x: any): Opts {
  return { since: typeof x.flags.since === "string" ? x.flags.since : undefined,
    limit: x.flags.limit ? Number(x.flags.limit) : undefined, minLikes: x.flags["min-likes"] ? Number(x.flags["min-likes"]) : undefined,
    surface: x.flags.surface, context: typeof x.flags.context === "string" ? x.flags.context : undefined, author: x.flags.author, lang: x.flags.lang, kind: x.flags.kind, by: x.flags.by };
}

function cmdToday(db: Database, x: any) {
  const context = typeof x.flags.context === "string" ? x.flags.context : undefined;
  const top = rankPosts(db, { since: "24h", limit: 8, by: "speed", context });
  const trends = trendSummary(db), searches = searchesToday(db), pool = poolSearches(db);
  const rising = risingTerms(db, "24h", 10, context);
  if (x.flags.json) return console.log(JSON.stringify({
    posts: postsFirstSeenToday(db), top, trends, searches, rising, health: healthToday(db), last_capture: lastCapture(db),
    ...(pool.length ? { pool_searches: pool } : {}) }));
  console.log(`posts=${postsFirstSeenToday(db)} trends=${trends.length} last=${stamp(lastCapture(db))}`);
  console.log("fastest");
  for (const r of top) console.log(postLine(r, metrics(r, "speed")));
  console.log("trends");
  for (const t of trends) console.log(`${t.name} x${t.seen} surface=${t.surface} rank=${t.best ?? "?"} last=${stamp(t.last)}`);
  console.log("searches");
  for (const s of searches) console.log(oneLine(s.context, 120));
  // What the pool says other people searched for. Nothing is printed when it holds nothing.
  if (pool.length) {
    console.log("pool searches");
    for (const t of pool) console.log(`${oneLine(t.term, 100)} users=${t.users}`);
  }
  console.log("rising");
  for (const r of rising) console.log(topicLine(r));
  const bad = healthToday(db).filter((h) => (h.failed ?? 0) > 0);
  if (bad.length) {
    console.log("failures");
    for (const h of bad) console.log(`${h.surface} failed=${h.failed} drawn=${h.drawn} saved=${h.saved}`);
  }
}

function cmdTop(db: Database, x: any) {
  const o = filtersFrom(x), by = (o.by ?? "speed").toLowerCase();
  if (!["speed", "likes", "views", "rate", "lift", "projected"].includes(by)) throw new Error(`bad --by: ${by}`);
  const rows = rankPosts(db, o);
  if (x.flags.json) return console.log(JSON.stringify(rows));
  for (const r of rows) console.log(postLine(r, metrics(r, by as keyof Ranked)));
}

function cmdSearch(db: Database, x: any) {
  const rows = searchPosts(db, x.pos.join(" "), filtersFrom(x));
  if (x.flags.json) return console.log(JSON.stringify(rows));
  for (const r of rows) console.log(postLine(r, countLine(r)));
}

function cmdTopics(db: Database, x: any) {
  const rows = risingTerms(db, x.flags.since ?? "7d", x.flags.limit ? Number(x.flags.limit) : 20,
    typeof x.flags.context === "string" ? x.flags.context : undefined);
  if (x.flags.json) return console.log(JSON.stringify(rows));
  for (const r of rows) console.log(topicLine(r));
}

function cmdAuthor(db: Database, x: any) {
  const handle = (x.pos[0] ?? "").replace(/^@/, "").toLowerCase();
  if (!handle) throw new Error("usage: xport author <handle>");
  const o = filtersFrom(x);
  const posts = (o.since ? db.query(`SELECT * FROM posts WHERE lower(author) = ? AND first_seen >= ? ORDER BY first_seen DESC LIMIT ?`)
    .all(handle, now() - parseDur(o.since), o.limit ?? 20)
    : db.query("SELECT * FROM posts WHERE lower(author) = ? ORDER BY first_seen DESC LIMIT ?").all(handle, o.limit ?? 20)) as any[];
  const all = db.query("SELECT likes FROM posts WHERE lower(author) = ? AND likes IS NOT NULL").all(handle) as any[];
  const likes = all.map((r) => Number(r.likes));
  const author = db.query("SELECT * FROM authors WHERE lower(handle) = ?").get(handle) as any;
  const summary = { handle, shown: posts.length, saved: all.length, median_likes: likes.length ? median(likes) : null, max_likes: likes.length ? Math.max(...likes) : null };
  if (x.flags.json) return console.log(JSON.stringify({ ...summary, author, posts }));
  console.log(`@${handle} shown=${summary.shown} saved=${summary.saved} median_likes=${summary.median_likes ?? "?"} max_likes=${summary.max_likes ?? "?"}`);
  if (author) console.log(`followers=${compact(author.followers)} following=${compact(author.following)} bio=${oneLine(author.bio, 100)}`);
  for (const p of posts) console.log(postLine(p, countLine(p)));
}

function cmdThread(db: Database, x: any) {
  const id = (x.pos[0] ?? "").trim();
  if (!id) throw new Error("usage: xport thread <id>");
  const root = db.query("SELECT * FROM posts WHERE id = ?").get(id) as any, rootId = root?.id ?? root?.thread_id ?? id;
  const rows = db.query("SELECT * FROM posts WHERE id = ? OR thread_id = ? OR reply_to = ? ORDER BY created_at, first_seen")
    .all(rootId, rootId, rootId) as any[];
  if (x.flags.json) return console.log(JSON.stringify(rows));
  if (!rows.length) return console.log("none");
  for (const p of rows) console.log(postLine(p, `kind=${p.kind ?? "?"} ${countLine(p)}`));
}

function cmdTrends(db: Database, x: any) {
  const rows = trendSummary(db, parseDur(x.flags.since ?? "7d"), x.flags.limit ? Number(x.flags.limit) : 50);
  if (x.flags.json) return console.log(JSON.stringify(rows));
  for (const r of rows) console.log(`${r.name} x${r.seen} best=${r.best ?? "?"} last=${stamp(r.last)}`);
}

function cmdSql(db: Database, x: any) {
  const q = x.pos.join(" ").trim();
  if (!q) throw new Error('usage: xport sql "<query>"');
  const kw = (q.split(/[\s(]+/)[0] ?? "").toLowerCase();
  if (!["select", "with", "explain", "pragma", "values"].includes(kw)) throw new Error("read-only: only select, with, explain, pragma, values");
  const rows = db.query(q).all() as any[];
  if (x.flags.json) return console.log(JSON.stringify(rows));
  printRows(rows);
}

function cmdSchema(db: Database, x: any) {
  const out: Record<string, string[]> = {};
  for (const t of ["posts", "sightings", "trends", "authors", "health", "posts_fts"]) {
    out[t] = (db.query(`PRAGMA table_info(${t})`).all() as any[]).map((c) => `${c.name} ${c.type}${c.pk ? " pk" : ""}`.trim());
  }
  if (x.flags.json) return console.log(JSON.stringify(out));
  for (const [t, cols] of Object.entries(out)) console.log(`${t}: ${cols.join(", ")}`);
}

function cmdStatus(db: Database, x: any) {
  const one = (q: string) => Number((db.query(q).get() as any)?.n ?? 0);
  const health = healthToday(db), pool = syncStatus(db);
  const s = { posts: one("SELECT COUNT(*) AS n FROM posts"), sightings: one("SELECT COUNT(*) AS n FROM sightings"),
    trends: one("SELECT COUNT(*) AS n FROM trends"), authors: one("SELECT COUNT(*) AS n FROM authors"),
    today_posts: postsFirstSeenToday(db), db_bytes: dbBytes(), last_capture: lastCapture(db), health, sync: pool };
  if (x.flags.json) return console.log(JSON.stringify(s));
  console.log(`posts=${s.posts} sightings=${s.sightings} trends=${s.trends} authors=${s.authors} today=${s.today_posts}`);
  console.log(`db=${(s.db_bytes / 1024 / 1024).toFixed(2)}MB path=${dbPath()}`);
  console.log(`last=${stamp(s.last_capture)}`);
  if (!pool.configured) console.log("sync off");
  else {
    const notes = [pool.update_needed ? "update-needed" : "", pool.error ? `error=${oneLine(pool.error, 80)}` : ""].filter(Boolean);
    console.log(`sync pending=${pool.pending} last_push=${stamp(pool.last_push)} last_pull=${stamp(pool.last_pull)}${notes.length ? ` ${notes.join(" ")}` : ""}`);
  }
  if (!health.length) return console.log("health none");
  console.log("health");
  for (const h of health) console.log(`${h.surface} drawn=${h.drawn} saved=${h.saved} skipped=${h.skipped} failed=${h.failed}`);
}

function pruneIds(db: Database, cutoff: number): string[] {
  return (db.query("SELECT id FROM posts WHERE COALESCE(last_seen, first_seen, 0) < ?").all(cutoff) as any[])
    .map((r) => String(r.id));
}

function doPrune(db: Database, ids: string[]) {
  db.transaction(() => {
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500), ph = chunk.map(() => "?").join(",");
      db.query(`DELETE FROM sightings WHERE post_id IN (${ph})`).run(...(chunk as any[]));
      db.query(`DELETE FROM posts WHERE id IN (${ph})`).run(...(chunk as any[]));
    }
  })();
  db.exec("VACUUM");
}

function cmdPrune(db: Database, x: any) {
  const older = typeof x.flags["older-than"] === "string" ? x.flags["older-than"] : "180d";
  const ids = pruneIds(db, now() - parseDur(older));
  const ph = ids.map(() => "?").join(",");
  const sightings = ids.length
    ? Number((db.query(`SELECT COUNT(*) AS n FROM sightings WHERE post_id IN (${ph})`).get(...(ids as any[])) as any)?.n ?? 0)
    : 0;
  if (x.flags.json) {
    if (ids.length && x.flags.yes) doPrune(db, ids);
    return console.log(JSON.stringify({ older_than: older, posts: ids.length, sightings, deleted: !!x.flags.yes }));
  }
  console.log(`older-than=${older} posts=${ids.length} sightings=${sightings}`);
  if (!ids.length) return;
  if (!x.flags.yes) {
    const ok = prompt("delete? y/N");
    if (!ok || !ok.trim().toLowerCase().startsWith("y")) return console.log("aborted");
  }
  doPrune(db, ids);
  console.log(`deleted posts=${ids.length} sightings=${sightings}`);
}

// ---------- native messaging ----------

// Reads one framed message. Chrome keeps the pipe open until it gets a reply, so this
// must stop at the frame's length and never wait for end-of-input.
async function readStdin(): Promise<Uint8Array> {
  let buf = new Uint8Array(0);
  const reader = Bun.stdin.stream().getReader();
  for (;;) {
    if (buf.byteLength >= 4) {
      const len = new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getUint32(0, true);
      if (buf.byteLength >= 4 + len) break;
    }
    const { value, done } = await reader.read();
    if (done) break;
    const next = new Uint8Array(buf.byteLength + value.byteLength);
    next.set(buf, 0);
    next.set(value as Uint8Array, buf.byteLength);
    buf = next;
  }
  reader.releaseLock();
  return buf;
}

function decodeFrame(buf: Uint8Array): any {
  if (buf.byteLength >= 4) {
    const len = new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getUint32(0, true);
    if (len > 0 && 4 + len <= buf.byteLength) return JSON.parse(new TextDecoder().decode(buf.subarray(4, 4 + len)));
  }
  return JSON.parse(new TextDecoder().decode(buf).trim());
}

function encodeFrame(obj: unknown): Uint8Array {
  const body = new TextEncoder().encode(JSON.stringify(obj));
  const out = new Uint8Array(4 + body.byteLength);
  new DataView(out.buffer).setUint32(0, body.byteLength, true);
  out.set(body, 4);
  return out;
}

function panelPayload(db: Database) {
  return {
    ok: true,
    today: { posts: postsFirstSeenToday(db),
      trends: Number((db.query("SELECT COUNT(*) AS n FROM trends WHERE seen_at >= ?").get(dayStart()) as any)?.n ?? 0) },
    last_capture: lastCapture(db), db_bytes: dbBytes(),
    top: rankPosts(db, { since: "24h", limit: 10, by: "speed" }),
    trends: trendSummary(db, 86400, 10),
    recent: db.query(`SELECT s.post_id, s.seen_at, s.surface, s.context, s.on_screen, s.likes, p.author, p.text
       FROM sightings s LEFT JOIN posts p ON p.id = s.post_id
       WHERE COALESCE(s.mine, 1) = 1
       ORDER BY s.seen_at DESC, s.rowid DESC LIMIT 10`).all() as any[],
    health: healthToday(db),
    sync: syncStatus(db), update: updateInfo(),
  };
}

// ---------- side panel pages ----------
// One payload per tab, so a refresh only does the work the open tab needs.

const PANEL_SORTS = Object.keys(SORT_KEYS);
const PANEL_WINDOWS = ["24h", "7d", "30d", "all"];
const PANEL_KINDS = ["post", "reply", "quote"];
const PANEL_SURFACES = ["home", "search", "explore", "post", "profile", "bookmarks", "likes", "list", "community", "top_posts", "other"];
const PANEL_MAX_ROWS = 200;
const oneOf = (v: any, allowed: string[], fallback: string) => (allowed.includes(String(v)) ? String(v) : fallback);

function totals(db: Database) {
  const one = (q: string) => Number((db.query(q).get() as any)?.n ?? 0);
  return { posts: one("SELECT COUNT(*) AS n FROM posts"), sightings: one("SELECT COUNT(*) AS n FROM sightings"),
    trends: one("SELECT COUNT(*) AS n FROM trends"), authors: one("SELECT COUNT(*) AS n FROM authors") };
}

function panelBase(db: Database) {
  const failed = Number((db.query("SELECT COALESCE(SUM(failed), 0) AS n FROM health WHERE day = ?").get(dayString()) as any)?.n ?? 0);
  return { ok: true, last_capture: lastCapture(db), failed_today: failed, sync: syncStatus(db), update: updateInfo() };
}

function overviewPayload(db: Database) {
  const start = dayStart();
  const hourly = new Array(24).fill(0);
  for (const r of db.query(`SELECT CAST((first_seen - ?) / 3600 AS INTEGER) AS h, COUNT(*) AS n
     FROM posts WHERE first_seen >= ? GROUP BY h`).all(start, start) as any[]) {
    if (r.h >= 0 && r.h < 24) hourly[r.h] = Number(r.n);
  }
  return {
    ...panelBase(db), db_bytes: dbBytes(),
    today: { posts: postsFirstSeenToday(db),
      trends: Number((db.query("SELECT COUNT(DISTINCT name) AS n FROM trends WHERE seen_at >= ?").get(start) as any)?.n ?? 0),
      authors: Number((db.query("SELECT COUNT(DISTINCT lower(author)) AS n FROM posts WHERE first_seen >= ?").get(start) as any)?.n ?? 0) },
    totals: totals(db), hourly,
    surfaces: db.query("SELECT surface, COUNT(*) AS n FROM sightings WHERE seen_at >= ? GROUP BY surface ORDER BY n DESC").all(start) as any[],
    // Same window as the Posts tab (the post's own date), so "See all" continues this list.
    top: rankPosts(db, { posted: "24h", limit: 3, by: "speed" }),
    rising: risingTerms(db, "24h", 8),
  };
}

// The panel's search text: "@handle" tokens name authors, the rest are words to match.
function splitSearch(q: string): { authors: string[]; words: string } {
  return { authors: (q.match(/@\w+/g) ?? []).map((h) => h.slice(1)), words: q.replace(/@\w+/g, " ") };
}

// How many saved posts the Posts tab lists for this search text, over all time with no filters.
function searchCount(db: Database, text: string): number {
  const { authors, words } = splitSearch(text.slice(0, 100));
  if (!ftsMatch(words) && !authors.length) return 0;
  const f = postFilters({ q: words, authors });
  return Number((db.query(`SELECT COUNT(*) AS n FROM posts p WHERE ${f.sql.join(" AND ")}`).get(...(f.params as any[])) as any)?.n ?? 0);
}

// Search, filters and sort all apply together. The window is on the post's own date, so the ages
// shown in the list agree with it. "@handle" in the search narrows to that author.
function postsPayload(db: Database, msg: any) {
  const by = oneOf(msg?.by, PANEL_SORTS, "speed"), since = oneOf(msg?.since, PANEL_WINDOWS, "24h");
  const dir = msg?.dir === "asc" ? "asc" : "desc";
  const limit = Math.min(Math.max(num(msg?.limit) ?? 25, 1), PANEL_MAX_ROWS);
  const q = (str(msg?.q) ?? "").slice(0, 100);
  const { authors, words } = splitSearch(q);
  const kind = oneOf(msg?.kind, PANEL_KINDS, ""), format = oneOf(msg?.format, Object.keys(FORMATS), "");
  const surface = oneOf(msg?.surface, PANEL_SURFACES, "");
  // Top posts are seen under a ranking (window, metric, country). The reply lists the ones saved,
  // most posts first, so the panel only offers rankings that exist.
  const contexts = surface !== "top_posts" ? [] : (db.query(`SELECT context FROM sightings
     WHERE surface = 'top_posts' AND context IS NOT NULL GROUP BY context
     ORDER BY COUNT(DISTINCT post_id) DESC, context LIMIT 30`).all() as any[]).map((r) => String(r.context));
  const context = contexts.find((c) => c === String(msg?.context ?? "")) ?? "";
  const all = rankAll(db, { posted: since === "all" ? undefined : since, by, dir, q: words, authors,
    kind: kind || undefined, format: format || undefined, surface: surface || undefined, context: context || undefined });
  const have = (k: "likes" | "views") => all.map((r) => r[k]).filter((v): v is number => v !== null);
  const likes = have("likes"), views = have("views");
  const viewed = all.filter((r) => r.likes !== null && !!r.views);
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const viewSum = sum(viewed.map((r) => r.views as number));
  return { ...panelBase(db), by, dir, since, kind, format, surface, context, contexts, q,
    mode: ftsMatch(words) || authors.length ? "search" : "rank", total: all.length,
    stats: { median_likes: likes.length ? median(likes) : null, median_views: views.length ? median(views) : null,
      rate: viewSum ? sum(viewed.map((r) => r.likes as number)) / viewSum : null },
    rows: all.slice(0, limit) };
}

// One post for the panel's post view: its ranked row with the latest counts, and every reading of it.
function postPayload(db: Database, msg: any) {
  const id = str(msg?.id) ?? "";
  const ranked = rankAll(db, {}).find((r) => r.id === id);
  const latest = db.query("SELECT likes, replies, reposts, bookmarks, views FROM posts WHERE id = ?").get(id) as any;
  const readings = db.query(`SELECT seen_at, surface, views, likes, replies, reposts, bookmarks FROM sightings
     WHERE post_id = ? ORDER BY seen_at, rowid`).all(id) as any[];
  // The like rate is redone from the latest counts, so it agrees with the numbers shown beside it.
  const rate = latest?.likes != null && latest.views >= RATE_MIN_VIEWS ? latest.likes / latest.views : null;
  return { ...panelBase(db), id, row: ranked ? { ...ranked, ...latest, rate } : null, readings };
}

const RISING_KINDS = ["phrase", "word", "hashtag", "cashtag", "domain"];

// Rising terms can be narrowed to one kind and to one Home tab. The reply lists the Home tabs
// seen in the window so the panel only offers ones that exist.
function trendsPayload(db: Database, msg: any) {
  const since = oneOf(msg?.since, ["24h", "7d"], "24h"), span = parseDur(since);
  const contexts = (db.query(`SELECT context FROM sightings WHERE surface = 'home' AND context IS NOT NULL AND seen_at >= ?
     GROUP BY context ORDER BY COUNT(DISTINCT post_id) DESC LIMIT 12`).all(now() - span) as any[]).map((r) => String(r.context));
  const asked = String(msg?.context ?? "").toLowerCase();
  const context = contexts.find((c) => c.toLowerCase() === asked) ?? "";
  const kind = oneOf(msg?.kind, RISING_KINDS, "");
  // A trend is a name X showed, not a post. "posts" says how many saved posts a search for it finds,
  // so the panel can tell a trend it has posts for from one it does not.
  const trends = trendSummary(db, span, 100).map((t) => ({ ...t, posts: searchCount(db, String(t.name ?? "")) }));
  return { ...panelBase(db), since, kind, context, contexts, trends,
    rising: risingTerms(db, since, 30, context || undefined, kind || undefined) };
}

function capturePayload(db: Database) {
  return { ...panelBase(db), db_bytes: dbBytes(), totals: totals(db), health: healthToday(db),
    recent: db.query(`SELECT s.post_id, s.seen_at, s.surface, s.on_screen, p.author, p.text
       FROM sightings s LEFT JOIN posts p ON p.id = s.post_id
       WHERE COALESCE(s.mine, 1) = 1
       ORDER BY s.seen_at DESC, s.rowid DESC LIMIT 15`).all() as any[] };
}

function queryPayload(db: Database, msg: any) {
  const name = str(msg?.name) ?? "panel";
  if (name === "overview") return overviewPayload(db);
  if (name === "posts") return postsPayload(db, msg);
  if (name === "trends") return trendsPayload(db, msg);
  if (name === "capture") return capturePayload(db);
  if (name === "post") return postPayload(db, msg);
  return panelPayload(db);
}

function handleMessage(msg: any): any {
  const db = openDb();
  try {
    const type = str(msg?.type);
    if (type === "ingest") return { ok: true, today: ingestAll(db, msg) };
    if (type === "query") return queryPayload(db, msg);
    throw new Error(`unknown message type: ${type ?? "missing"}`);
  } finally {
    db.close();
  }
}

// Starts this program again, detached, for background work: this source file through Bun, or the
// compiled program itself. A program is launched by Chrome, so it has no arguments to inherit.
function spawnSelf(...args: string[]) {
  const self = String(Bun.main ?? "");
  const argv = /\.(ts|tsx|js|mjs|cjs)$/.test(self) ? [self, ...args] : args;
  const child = spawn(process.execPath, argv, { detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", () => {});
  child.unref();
}

// Runs after the reply is written, and never delays or changes it. With no config.json nothing
// happens at all. The child is detached, so the host may exit at once.
function startBackgroundSync() {
  try {
    if (!readConfig()) return;
    const db = openDb();
    let due = false;
    try { due = syncDue(db); } finally { db.close(); }
    if (!due) return;
    spawnSelf("sync", "--quiet");
  } catch { /* a capture or a query is never affected by sync */ }
}

// Once a day, after the reply, a detached run asks GitHub for the latest release. The time is
// written first, so a burst of messages starts one check. XPORT_UPDATE_CHECK=off is for tests.
function startBackgroundUpdateCheck() {
  try {
    if (process.env.XPORT_UPDATE_CHECK === "off" || !updateDue()) return;
    writeState({ checked_at: now() });
    spawnSelf("update", "--check", "--quiet");
  } catch { /* a capture or a query is never affected by the update check */ }
}

async function hostMain() {
  let reply: any;
  try {
    const msg = decodeFrame(await readStdin());
    reply = str(msg?.type) === "update" ? await applyUpdate() : handleMessage(msg);
  } catch (e: any) {
    reply = { ok: false, error: String(e?.message ?? e) };
  }
  await Bun.write(Bun.stdout, encodeFrame(reply));
  startBackgroundSync();
  startBackgroundUpdateCheck();
  process.exit(0);
}

// ---------- argv ----------

function parseArgs(argv: string[]) {
  const pos: string[] = [], flags: Record<string, any> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json" || a === "--yes") { flags[a.slice(2)] = true; continue; }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 0) { flags[a.slice(2, eq)] = a.slice(eq + 1); continue; }
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) { flags[a.slice(2)] = true; continue; }
      flags[a.slice(2)] = next;
      i++;
      continue;
    }
    pos.push(a);
  }
  return { pos, flags };
}

const COMMANDS: Record<string, (db: Database, x: any) => void> = {
  today: cmdToday, top: cmdTop, search: cmdSearch, topics: cmdTopics, author: cmdAuthor,
  thread: cmdThread, trends: cmdTrends, sql: cmdSql, status: cmdStatus, schema: cmdSchema, prune: cmdPrune,
};
// Read commands start the same detached sync the host starts, after printing their output. They
// never wait on it, and with no config.json nothing happens at all.
const SYNC_AFTER = new Set(["today", "top", "search", "topics", "author", "thread", "trends"]);

const USAGE = "usage: xport today|top|search|topics|author|thread|trends|sql|status|schema|prune"
  + "|sync|connect|disconnect|update [--json]\n"
  + "  xport update          installs the latest release; --check only looks, --off / --on sets the daily check\n"
  + `  xport connect [url]   url defaults to ${DEFAULT_SERVER}; the token is typed at a hidden prompt or piped in`;

async function main() {
  const first = process.argv[2] ?? "";
  if (first === "host" || first.startsWith("chrome-extension://")) return void hostMain();

  const x = parseArgs(process.argv.slice(2));
  const cmd = x.pos.shift() ?? "";
  if (x.flags.version || cmd === "version") return console.log(VERSION);
  if (!cmd || cmd === "help") return console.log(USAGE);
  // The pool server and its admin keep their own database, so they never open the capture one.
  if (cmd === "serve" || cmd === "admin") {
    const server = await import("./server.ts");
    if (cmd === "serve") return void (await server.cmdServe(x));
    return void server.cmdAdmin(x);
  }
  if (cmd === "update") return void (await cmdUpdate(x));
  if (cmd === "disconnect") {
    const db = openDb();
    try { cmdDisconnect(db); } finally { db.close(); }
    return;
  }
  if (cmd === "connect" || cmd === "sync") {
    const db = openDb();
    try {
      if (cmd === "connect") await cmdConnect(db, x);
      else await cmdSync(db, x);
    } finally {
      db.close();
    }
    return;
  }
  const fn = COMMANDS[cmd];
  if (!fn) throw new Error(`unknown command: ${cmd} (try: xport help)`);
  const db = openDb(cmd === "sql");
  try {
    fn(db, x);
  } finally {
    db.close();
  }
  // After the output, never before it and never waited on.
  if (SYNC_AFTER.has(cmd)) startBackgroundSync();
}

if (import.meta.main) {
  try {
    await main();
  } catch (e: any) {
    console.error(`xport: ${String(e?.message ?? e)}`);
    process.exit(1);
  }
}
