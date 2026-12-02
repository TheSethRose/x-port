// X-Port pool server: contributors push their captures here and pull the pooled data.
// Bun 1.4, bun:sqlite, no packages. Times are unix seconds. IDs are strings.
// It sits behind a public tunnel, so every request is treated as hostile.
// Never import xport.ts from here: it runs its CLI at import.

import { Database } from "bun:sqlite";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { dataDir } from "./paths";

const COLS = ["replies", "reposts", "likes", "bookmarks", "views"];
const POST_COLS = ["author", "author_name", "verified", "text", "text_cut", "lang", "created_at", "kind", "thread_id",
  "reply_to", "quote_author", "quote_text", "links", "media", "first_seen", "last_seen", ...COLS];
const SIGHTING_COLS = ["seen_at", "surface", "context", "search_term", "on_screen", ...COLS];
const TREND_COLS = ["seen_at", "surface", "rank", "name", "category", "detail"];
const AUTHOR_COLS = ["name", "verified", "followers", "following", "bio", "updated_at"];
// Surfaces whose context is the pool's business, and the home tabs that count as one.
const CONTEXT_SURFACES = new Set(["search", "top_posts", "explore"]);
const HOME_TABS = /^(for you|following)$/i;
const BANNED_SURFACES = new Set(["community", "bookmarks", "likes"]);

export const MAX_BODY = 1024 * 1024;
const MAX_ROWS: Record<string, number> = { sightings: 200, trends: 200, authors: 50, health: 100 };
const MAX_PULL = 2000;
const MAX_REPLY_CHARS = 4_000_000; // a pull page stops early past this, so huge texts cannot build a huge reply
const MAX_COUNT = 1e11;
const MAX_TEXT = 30_000, MAX_STR = 300, MAX_JSON = 10_000;
const SEARCH_LIMIT = 200, SEARCH_USERS = 3, SEARCH_DAYS = 7;
const RATE_MAX = 60, RATE_WINDOW_MS = 60_000;
const DAY = 86400;
const PULL_DAYS = 30; // a pull never sends a row last seen longer ago than this
const HEALTH_DAYS = 3; // how far a health row's day may sit from the server's clock
const FUTURE_SLACK = 300; // seconds a post's creation time may run ahead of this server's clock
const SNOWFLAKE_EPOCH_MS = 1288834974657n;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VERSION_RE = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'active', last_push INTEGER);
CREATE TABLE IF NOT EXISTS posts(
  id TEXT PRIMARY KEY, author TEXT, author_name TEXT, verified INTEGER,
  text TEXT, text_cut INTEGER, lang TEXT, created_at INTEGER,
  kind TEXT, thread_id TEXT, reply_to TEXT, quote_author TEXT, quote_text TEXT,
  links TEXT, media TEXT, first_seen INTEGER, last_seen INTEGER,
  replies INTEGER, reposts INTEGER, likes INTEGER, bookmarks INTEGER, views INTEGER,
  text_by INTEGER, counts_at INTEGER, seq INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sightings(
  user_id INTEGER NOT NULL, sid TEXT NOT NULL, post_id TEXT NOT NULL, seen_at INTEGER, surface TEXT, context TEXT,
  search_term TEXT,
  on_screen INTEGER, replies INTEGER, reposts INTEGER, likes INTEGER, bookmarks INTEGER, views INTEGER,
  received_at INTEGER NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY(user_id, sid)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS trends(
  user_id INTEGER NOT NULL, tid TEXT NOT NULL, seen_at INTEGER, surface TEXT, rank INTEGER, name TEXT,
  category TEXT, detail TEXT, seq INTEGER NOT NULL, PRIMARY KEY(user_id, tid)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS authors(
  handle TEXT PRIMARY KEY, name TEXT, verified INTEGER, followers INTEGER, following INTEGER, bio TEXT,
  updated_at INTEGER, updated_by INTEGER, seq INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS health(
  user_id INTEGER NOT NULL, day TEXT NOT NULL, surface TEXT NOT NULL, drawn INTEGER, saved INTEGER,
  skipped INTEGER, failed INTEGER, client_version TEXT, PRIMARY KEY(user_id, day, surface)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
-- Rows a user has saved today, so the daily caps survive a restart.
CREATE TABLE IF NOT EXISTS daily(
  user_id INTEGER NOT NULL, day INTEGER NOT NULL, sightings INTEGER NOT NULL DEFAULT 0,
  trends INTEGER NOT NULL DEFAULT 0, authors INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(user_id, day)) WITHOUT ROWID;
-- The seq counter as it stood before the first write of each UTC day. Lets a first pull jump past old rows.
CREATE TABLE IF NOT EXISTS seq_days(day INTEGER PRIMARY KEY, seq INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS posts_seq ON posts(seq);
CREATE UNIQUE INDEX IF NOT EXISTS sightings_seq ON sightings(seq);
CREATE UNIQUE INDEX IF NOT EXISTS trends_seq ON trends(seq);
CREATE UNIQUE INDEX IF NOT EXISTS authors_seq ON authors(seq);
-- Clients store pool rows by sid and tid alone, so one user must not be able to reuse another's.
CREATE UNIQUE INDEX IF NOT EXISTS sightings_sid ON sightings(sid);
CREATE UNIQUE INDEX IF NOT EXISTS trends_tid ON trends(tid);
-- The range scan behind the search term grouping, covering the term and the user.
CREATE INDEX IF NOT EXISTS sightings_terms ON sightings(seen_at, search_term, user_id) WHERE surface = 'search';
`;

type Args = { pos: string[]; flags: Record<string, any> };
type User = { id: number; name: string; token_hash: string; status: string };
type Caps = { sightings: number; trends: number; authors: number };

const DEFAULT_CAPS: Caps = { sightings: 20_000, trends: 5_000, authors: 2_000 };

/** A search term as the pool groups it: trimmed, lower case, with no trailing ` [latest]`. */
const normalizeTerm = (term: string) => term.trim().toLowerCase().replace(/\s*\[latest\]$/, "").trim();

/** A context is kept only where the upload filter allows one. */
function keepContext(surface: string, context: string | null): string | null {
  if (context === null) return null;
  if (CONTEXT_SURFACES.has(surface)) return context;
  return surface === "home" && HOME_TABS.test(context) ? context : null;
}

// ---------- database ----------

/** Adds what an older server.db needs, before the schema can create the new indexes. */
function migrate(db: Database) {
  const exists = db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sightings'").get();
  if (!exists) return; // a new database takes every column and index from the schema
  db.exec("DROP INDEX IF EXISTS sightings_search"); // superseded by sightings_terms
  const cols = db.query("PRAGMA table_info(sightings)").all() as any[];
  if (cols.some((c) => c.name === "search_term")) return;
  db.exec("ALTER TABLE sightings ADD COLUMN search_term TEXT");
  // Fill it for the search rows saved before the column existed.
  const rows = db.query("SELECT user_id, sid, context FROM sightings WHERE surface = 'search' AND context IS NOT NULL").all() as any[];
  if (!rows.length) return;
  const set = db.prepare("UPDATE sightings SET search_term = ? WHERE user_id = ? AND sid = ?");
  try {
    db.transaction(() => { for (const r of rows) set.run(normalizeTerm(String(r.context)), r.user_id, r.sid); }).immediate();
  } finally {
    set.finalize();
  }
}

export function openServerDb(path: string): Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  let db: Database;
  try {
    db = new Database(path, { create: true });
  } catch (e: any) {
    throw new Error(`cannot open ${path}: ${e?.message ?? e}`);
  }
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA synchronous = NORMAL");
  migrate(db);
  db.exec(SCHEMA);
  if (path !== ":memory:" && process.platform !== "win32") {
    try { chmodSync(path, 0o600); } catch { /* not ours to change */ }
  }
  return db;
}

function getMeta(db: Database, key: string): string | null {
  return (db.query("SELECT value FROM meta WHERE key = ?").get(key) as any)?.value ?? null;
}
function setMeta(db: Database, key: string, value: string) {
  db.query("INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}

const hashToken = (token: string) => createHash("sha256").update(token).digest();

/** Creates a user. The raw token is returned once and never stored. */
export function addUser(db: Database, name: string, at = Math.floor(Date.now() / 1000)): { id: number; token: string } {
  const clean = String(name ?? "").trim();
  if (!clean || clean.length > 100 || /[\u0000-\u001f\u007f]/.test(clean)) throw new Error("user name must be 1 to 100 plain characters");
  const token = randomBytes(32).toString("base64url");
  const row = db.query("INSERT INTO users(name, token_hash, created_at, status) VALUES(?, ?, ?, 'active') RETURNING id")
    .get(clean, hashToken(token).toString("hex"), at) as any;
  return { id: Number(row.id), token };
}

// ---------- row checks ----------

/** A row that breaks a rule. The message becomes the `reason` sent back. */
class Bad extends Error {}
class HttpError extends Error {
  constructor(public status: number, message: string, public retryAfter?: number) { super(message); }
}
const bad = (reason: string): never => { throw new Bad(reason); };
const isObj = (v: any) => !!v && typeof v === "object" && !Array.isArray(v);

function vStr(v: any, name: string, max = MAX_STR): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string" && typeof v !== "number") bad(`${name} must be text`);
  const s = String(v).trim();
  if (s.length > max) bad(`${name} too long`);
  return s ? s : null;
}
function vInt(v: any, name: string): number | null {
  if (v === null || v === undefined) return null;
  let n = NaN;
  if (typeof v === "number") n = v;
  else if (typeof v === "string") {
    const s = v.replace(/[,_\s]/g, "");
    if (!s) return null;
    n = Number(s);
  }
  if (!Number.isInteger(n) || n < 0 || n > MAX_COUNT) bad(`${name} must be a whole number from 0 to 10^11`);
  return n;
}
function vFlag(v: any, name: string): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v === 0 || v === 1) return v;
  return bad(`${name} must be 0 or 1`);
}
function vJson(v: any, name: string): string | null {
  if (v === null || v === undefined) return null;
  let s: string | null = null;
  if (typeof v === "string") s = v;
  else if (typeof v === "object") { try { s = JSON.stringify(v); } catch { s = null; } }
  if (s === null) return bad(`${name} must be text or JSON`);
  if (s.length > MAX_JSON) bad(`${name} too long`);
  return s;
}
function vUuid(v: any, name: string): string {
  if (typeof v !== "string" || !UUID.test(v)) bad(`bad ${name}`);
  return v.toLowerCase();
}
const shortId = (v: any): string | null => (typeof v === "string" || typeof v === "number" ? String(v).slice(0, 64) : null);

/** Creation time in seconds held inside a post ID, or null for IDs below 10^13. */
function idTime(id: string): number | null {
  if (id.length < 14) return null;
  return Number((BigInt(id) >> 22n) + SNOWFLAKE_EPOCH_MS) / 1000;
}

function readPost(p: any, received: number) {
  if (!isObj(p)) bad("post missing");
  if (typeof p.id !== "string" || !/^[1-9]\d{0,19}$/.test(p.id)) bad("bad post id");
  const id: string = p.id;
  let created = vInt(p.created_at, "created_at");
  const fromId = idTime(id);
  if (fromId !== null) {
    if (created === null) created = Math.floor(fromId);
    else if (Math.abs(created - fromId) > 2) bad("created_at does not match the post id");
  }
  if (created !== null && created > received + FUTURE_SLACK) bad("created_at is in the future");
  if (p.text !== null && p.text !== undefined && typeof p.text !== "string") bad("text must be text");
  if (typeof p.text === "string" && p.text.length > MAX_TEXT) bad("text too long");
  return {
    id, created_at: created,
    text: typeof p.text === "string" ? (p.text as string) : null,
    text_cut: vFlag(p.text_cut, "text_cut"),
    author: vStr(p.author, "author"), author_name: vStr(p.author_name, "author_name"),
    verified: vFlag(p.verified, "verified"), lang: vStr(p.lang, "lang"), kind: vStr(p.kind, "kind"),
    thread_id: vStr(p.thread_id, "thread_id"), reply_to: vStr(p.reply_to, "reply_to"),
    quote_author: vStr(p.quote_author, "quote_author"), quote_text: vStr(p.quote_text, "quote_text", MAX_TEXT),
    links: vJson(p.links, "links"), media: vJson(p.media, "media"),
  };
}

/**
 * A client time held between `lo` and the server clock. A time that is missing or ahead of the clock
 * keeps the value saved the first time, so a repeated push changes nothing.
 */
function clampTime(raw: number | null, lo: number, received: number, prev: number | null | undefined): number {
  if (raw === null || raw > received) return Math.min(prev ?? received, received);
  return Math.max(raw, Math.min(lo, received));
}

const differs = (a: any, b: any, cols: string[]) => cols.some((c) => (a[c] ?? null) !== (b[c] ?? null));

// ---------- push ----------

function savePost(db: Database, uid: number, p: ReturnType<typeof readPost>, seenAt: number,
  counts: Record<string, number | null> | null, received: number, nextSeq: () => number) {
  const ex = db.query("SELECT * FROM posts WHERE id = ?").get(p.id) as any;
  let text = ex?.text ?? null, textCut = ex?.text_cut ?? null, textBy = ex?.text_by ?? null;
  // A cut text never replaces a known full one.
  const guarded = !!ex && ex.text_cut === 0 && p.text_cut !== 0;
  if (p.text !== null && !guarded && (!ex || p.text !== ex.text || p.text_cut !== ex.text_cut)) {
    text = p.text; textCut = p.text_cut; textBy = uid;
  }
  // Counts follow the sighting that arrived last.
  const useCounts = !!counts && received >= (ex?.counts_at ?? 0);
  // Author and creation time are part of what the post is: the first non-null value wins.
  const row: any = {
    author: ex?.author ?? p.author ?? null, author_name: p.author_name ?? ex?.author_name ?? null,
    verified: p.verified ?? ex?.verified ?? null, text, text_cut: textCut,
    lang: p.lang ?? ex?.lang ?? null, created_at: ex?.created_at ?? p.created_at ?? null,
    kind: p.kind ?? ex?.kind ?? null, thread_id: p.thread_id ?? ex?.thread_id ?? null,
    reply_to: p.reply_to ?? ex?.reply_to ?? null, quote_author: p.quote_author ?? ex?.quote_author ?? null,
    quote_text: p.quote_text ?? ex?.quote_text ?? null, links: p.links ?? ex?.links ?? null,
    media: p.media ?? ex?.media ?? null,
    first_seen: Math.min(ex?.first_seen ?? seenAt, seenAt), last_seen: Math.max(ex?.last_seen ?? seenAt, seenAt),
    text_by: textBy, counts_at: useCounts ? received : ex?.counts_at ?? null };
  for (const k of COLS) row[k] = (useCounts ? counts![k] : null) ?? ex?.[k] ?? null;
  if (ex && !differs(row, ex, [...POST_COLS, "text_by"])) return;
  const cols = [...POST_COLS, "text_by", "counts_at"];
  db.query(`INSERT INTO posts(id, ${cols.join(",")}, seq) VALUES(?, ${cols.map(() => "?").join(",")}, ?)
    ON CONFLICT(id) DO UPDATE SET ${cols.map((c) => `${c} = excluded.${c}`).join(", ")}, seq = excluded.seq`)
    .run(p.id, ...cols.map((c) => row[c]), nextSeq());
}

function saveSighting(db: Database, uid: number, s: any, received: number, nextSeq: () => number) {
  const sid = vUuid(s.sid, "sid");
  const post = readPost(s.post, received);
  const seenAt = vInt(s.seen_at, "seen_at");
  // Lower case, so a client cannot get past the surface rules or the search context rule with "Home".
  const surface = (vStr(s.surface, "surface") ?? "other").toLowerCase();
  // A client that edits its own upload filter can still not send these, and it cannot invent a context.
  if (BANNED_SURFACES.has(surface)) bad("surface");
  const context = keepContext(surface, vStr(s.context, "context"));
  const row: any = {
    surface, context, search_term: surface === "search" && context !== null ? normalizeTerm(context) : null,
    on_screen: vFlag(s.on_screen, "on_screen") };
  for (const k of COLS) row[k] = vInt(s[k], k);
  const ex = db.query("SELECT * FROM sightings WHERE sid = ?").get(sid) as any;
  if (ex && ex.user_id !== uid) bad("sid is already in use");
  if (ex && ex.post_id !== post.id) bad("sid belongs to another post");
  row.seen_at = clampTime(seenAt, post.created_at ?? 0, received, ex?.seen_at);

  const changed = !ex || differs(row, ex, SIGHTING_COLS);
  savePost(db, uid, post, row.seen_at, changed ? row : null, received, nextSeq);
  if (!changed) return;
  db.query(`INSERT INTO sightings(user_id, sid, post_id, ${SIGHTING_COLS.join(",")}, received_at, seq)
    VALUES(?, ?, ?, ${SIGHTING_COLS.map(() => "?").join(",")}, ?, ?)
    ON CONFLICT(user_id, sid) DO UPDATE SET ${SIGHTING_COLS.map((c) => `${c} = excluded.${c}`).join(", ")},
      received_at = excluded.received_at, seq = excluded.seq`)
    .run(uid, sid, post.id, ...SIGHTING_COLS.map((c) => row[c]), received, nextSeq());
}

function saveTrend(db: Database, uid: number, t: any, received: number, nextSeq: () => number) {
  const tid = vUuid(t.tid, "tid");
  const seenAt = vInt(t.seen_at, "seen_at");
  const row: any = {
    surface: (vStr(t.surface, "surface") ?? "other").toLowerCase(), rank: vInt(t.rank, "rank"),
    name: vStr(t.name, "name") ?? bad("name missing"),
    category: vStr(t.category, "category"), detail: vStr(t.detail, "detail") };
  const ex = db.query("SELECT * FROM trends WHERE tid = ?").get(tid) as any;
  if (ex && ex.user_id !== uid) bad("tid is already in use");
  row.seen_at = clampTime(seenAt, 0, received, ex?.seen_at);
  if (ex && !differs(row, ex, TREND_COLS)) return;
  db.query(`INSERT INTO trends(user_id, tid, ${TREND_COLS.join(",")}, seq) VALUES(?, ?, ${TREND_COLS.map(() => "?").join(",")}, ?)
    ON CONFLICT(user_id, tid) DO UPDATE SET ${TREND_COLS.map((c) => `${c} = excluded.${c}`).join(", ")}, seq = excluded.seq`)
    .run(uid, tid, ...TREND_COLS.map((c) => row[c]), nextSeq());
}

function saveAuthor(db: Database, uid: number, a: any, received: number, nextSeq: () => number) {
  const handle = vStr(a.handle, "handle")?.replace(/^@/, "") || bad("handle missing");
  const updatedAt = vInt(a.updated_at, "updated_at");
  const inRow: any = {
    name: vStr(a.name, "name"), verified: vFlag(a.verified, "verified"), followers: vInt(a.followers, "followers"),
    following: vInt(a.following, "following"), bio: vStr(a.bio, "bio") };
  const ex = db.query("SELECT * FROM authors WHERE handle = ?").get(handle) as any;
  inRow.updated_at = clampTime(updatedAt, 0, received, ex?.updated_at);
  if (ex && inRow.updated_at < (ex.updated_at ?? 0)) return; // older than what the pool holds
  const row: any = { updated_at: inRow.updated_at };
  for (const k of AUTHOR_COLS) if (k !== "updated_at") row[k] = inRow[k] ?? ex?.[k] ?? null;
  if (ex && !differs(row, ex, AUTHOR_COLS)) return;
  db.query(`INSERT INTO authors(handle, ${AUTHOR_COLS.join(",")}, updated_by, seq) VALUES(?, ${AUTHOR_COLS.map(() => "?").join(",")}, ?, ?)
    ON CONFLICT(handle) DO UPDATE SET ${AUTHOR_COLS.map((c) => `${c} = excluded.${c}`).join(", ")},
      updated_by = excluded.updated_by, seq = excluded.seq`)
    .run(handle, ...AUTHOR_COLS.map((c) => row[c]), uid, nextSeq());
}

function saveHealth(db: Database, uid: number, h: any, received: number, clientVersion: string | null) {
  if (typeof h.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(h.day)) bad("bad day");
  // Clients send their last 2 local days. Anything far from today would only fill the table.
  const dayMs = Date.parse(h.day + "T00:00:00Z");
  if (!(Math.abs(dayMs / 1000 - received) <= HEALTH_DAYS * DAY)) bad("day out of range");
  const surface = vStr(h.surface, "surface") ?? bad("surface missing");
  db.query(`INSERT INTO health(user_id, day, surface, drawn, saved, skipped, failed, client_version) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(user_id, day, surface) DO UPDATE SET drawn = excluded.drawn, saved = excluded.saved,
      skipped = excluded.skipped, failed = excluded.failed, client_version = excluded.client_version`)
    .run(uid, h.day, surface, vInt(h.drawn, "drawn") ?? 0, vInt(h.saved, "saved") ?? 0,
      vInt(h.skipped, "skipped") ?? 0, vInt(h.failed, "failed") ?? 0, clientVersion);
}

function push(db: Database, uid: number, body: any, received: number, clientVersion: string | null, caps: Caps) {
  if (!isObj(body)) throw new HttpError(400, "body must be a JSON object");
  const lists: Record<string, any[]> = {};
  for (const [key, max] of Object.entries(MAX_ROWS)) {
    const v = body[key];
    if (v === null || v === undefined) { lists[key] = []; continue; }
    if (!Array.isArray(v)) throw new HttpError(400, `${key} must be a list`);
    if (v.length > max) throw new HttpError(400, `too many ${key}: at most ${max} per request`);
    lists[key] = v;
  }
  const accepted: Record<string, number> = { sightings: 0, trends: 0, authors: 0 };
  const rejected: { id: string | null; reason: string }[] = [];

  db.transaction(() => {
    const start = Number(getMeta(db, "seq") ?? 0);
    let seq = start;
    const nextSeq = () => ++seq;
    // Every check in a save runs before its first write, so a rejected row leaves nothing behind.
    const each = (kind: string, idKey: string | null, save: (row: any) => void) => {
      for (const row of lists[kind]) {
        try {
          if (!isObj(row)) bad("not an object");
          save(row);
          if (kind in accepted) accepted[kind]++;
        } catch (e) {
          if (!(e instanceof Bad)) throw e;
          if (idKey) rejected.push({ id: shortId(row?.[idKey]), reason: e.message });
        }
      }
    };
    each("sightings", "sid", (s) => saveSighting(db, uid, s, received, nextSeq));
    each("trends", "tid", (t) => saveTrend(db, uid, t, received, nextSeq));
    each("authors", "handle", (a) => saveAuthor(db, uid, a, received, nextSeq));
    each("health", null, (h) => saveHealth(db, uid, h, received, clientVersion));

    // The daily caps count what the pool keeps for this user today. Throwing rolls back every write,
    // so a request that would pass a cap changes nothing at all.
    const day = Math.floor(received / DAY);
    const used = db.query("SELECT sightings, trends, authors FROM daily WHERE user_id = ? AND day = ?").get(uid, day) as any;
    const total = {
      sightings: (used?.sightings ?? 0) + accepted.sightings,
      trends: (used?.trends ?? 0) + accepted.trends,
      authors: (used?.authors ?? 0) + accepted.authors,
    };
    const wait = DAY - (received % DAY); // seconds until the next UTC day
    for (const kind of ["sightings", "trends", "authors"] as const) {
      if (total[kind] > caps[kind]) throw new HttpError(429, "daily cap", wait);
    }
    db.query(`INSERT INTO daily(user_id, day, sightings, trends, authors) VALUES(?, ?, ?, ?, ?)
      ON CONFLICT(user_id, day) DO UPDATE SET sightings = excluded.sightings, trends = excluded.trends,
        authors = excluded.authors`)
      .run(uid, day, total.sightings, total.trends, total.authors);

    if (seq !== start) {
      setMeta(db, "seq", String(seq));
      db.query("INSERT OR IGNORE INTO seq_days(day, seq) VALUES(?, ?)").run(day, start);
    }
    db.query("UPDATE users SET last_push = ? WHERE id = ?").run(received, uid);
  }).immediate();
  return { ok: true, accepted, rejected };
}

// ---------- pull ----------

const PULL_SQL: Record<string, string> = {
  posts: `SELECT id, ${POST_COLS.join(", ")}, seq FROM posts WHERE seq > ?1 AND COALESCE(last_seen, 0) >= ?2 ORDER BY seq`,
  sightings: `SELECT sid, post_id, seen_at, surface, CASE WHEN surface = 'search' THEN NULL ELSE context END AS context,
      on_screen, ${COLS.join(", ")}, seq
    FROM sightings WHERE seq > ?1 AND COALESCE(seen_at, 0) >= ?2 AND user_id != ?3 ORDER BY seq`,
  trends: `SELECT tid, ${TREND_COLS.join(", ")}, seq FROM trends
    WHERE seq > ?1 AND COALESCE(seen_at, 0) >= ?2 AND user_id != ?3 ORDER BY seq`,
  authors: `SELECT handle, ${AUTHOR_COLS.join(", ")}, seq FROM authors WHERE seq > ?1 AND COALESCE(updated_at, 0) >= ?2 ORDER BY seq`,
};
const PULL_TABLES = Object.keys(PULL_SQL);

function searches(db: Database, nowSec: number) {
  // The grouping runs in SQL over the stored term, so a busy pool never loads its search history.
  return db.query(`SELECT s.search_term AS term, COUNT(DISTINCT s.user_id) AS users, MAX(s.seen_at) AS last_seen
    FROM sightings s JOIN users u ON u.id = s.user_id
    WHERE s.surface = 'search' AND s.seen_at >= ?1 AND s.search_term IS NOT NULL AND u.status = 'active'
    GROUP BY s.search_term
    HAVING COUNT(DISTINCT s.user_id) >= ${SEARCH_USERS}
    ORDER BY users DESC, last_seen DESC, s.search_term
    LIMIT ${SEARCH_LIMIT}`).all(nowSec - SEARCH_DAYS * DAY) as { term: string; users: number; last_seen: number }[];
}

function pull(db: Database, uid: number, after: number, limit: number, nowSec: number) {
  // One read transaction, so the counter and the rows come from the same snapshot.
  return db.transaction(() => {
    const counter = Number(getMeta(db, "seq") ?? 0);
    // A pull never sends a row last seen before this, on a first pull or any later one. A first pull
    // can start at `floor`: every row at or below it was written before that day, so it is older.
    const cutoff = nowSec - PULL_DAYS * DAY;
    let start = after;
    if (after === 0) {
      const floor = db.query("SELECT seq FROM seq_days WHERE day <= ? ORDER BY day DESC LIMIT 1").get(Math.floor(cutoff / DAY)) as any;
      start = Number(floor?.seq ?? 0);
    }
    const out: Record<string, any[]> = { posts: [], sightings: [], trends: [], authors: [] };
    const stmts = PULL_TABLES.map((t) => db.prepare(PULL_SQL[t]));
    let more = false, last = start, count = 0, chars = 0;
    try {
      // Merge the four tables by seq, reading one row ahead in each.
      const iters = stmts.map((s, i) => (i === 0 || i === 3 ? s.iterate(start, cutoff) : s.iterate(start, cutoff, uid)) as Iterator<any>);
      const heads = iters.map((it) => it.next());
      for (;;) {
        let pick = -1;
        heads.forEach((h, i) => { if (!h.done && (pick < 0 || h.value.seq < heads[pick].value.seq)) pick = i; });
        if (pick < 0) break;
        if (count >= limit || chars >= MAX_REPLY_CHARS) { more = true; break; }
        const { seq, ...row } = heads[pick].value;
        out[PULL_TABLES[pick]].push(row);
        last = seq;
        count++;
        chars += 300 + (row.text?.length ?? 0) + (row.quote_text?.length ?? 0) + (row.links?.length ?? 0) + (row.media?.length ?? 0);
        heads[pick] = iters[pick].next();
      }
      for (const it of iters) it.return?.();
    } finally {
      for (const s of stmts) s.finalize();
    }
    const reply: any = { ok: true, next: more ? last : counter, more, ...out };
    if (!more) reply.searches = searches(db, nowSec);
    return reply;
  })();
}

// ---------- http ----------

function parseVersion(v: string | null): number[] | null {
  const m = VERSION_RE.exec(String(v ?? "").trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
function olderThan(a: number[], b: number[]): boolean {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

function acceptsGzip(req: Request): boolean {
  for (const part of (req.headers.get("accept-encoding") ?? "").split(",")) {
    const [name, ...params] = part.trim().toLowerCase().split(";").map((s) => s.trim());
    if (name !== "gzip" && name !== "x-gzip") continue;
    const q = params.find((p) => p.startsWith("q="));
    return !q || Number(q.slice(2)) > 0;
  }
  return false;
}

function send(req: Request, status: number, obj: any, minVersion: string, extra: Record<string, string> = {}): Response {
  const headers: Record<string, string> = { "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store", vary: "Accept-Encoding", ...extra };
  const body = JSON.stringify({ ...obj, min_version: minVersion });
  if (!acceptsGzip(req)) return new Response(body, { status, headers });
  return new Response(Bun.gzipSync(Buffer.from(body)), { status, headers: { ...headers, "content-encoding": "gzip" } });
}

/** Finds the user for a bearer token. Every stored hash is compared in constant time, with no early exit. */
function authenticate(db: Database, req: Request): User | null {
  const m = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.get("authorization") ?? "");
  const hash = hashToken(m ? m[1] : "");
  let found: User | null = null;
  for (const u of db.query("SELECT id, name, token_hash, status FROM users").all() as User[]) {
    const stored = Buffer.from(u.token_hash, "hex");
    if (stored.length === hash.length && timingSafeEqual(stored, hash) && m) found = u;
  }
  return found;
}

/** Reads the body, giving up as soon as it passes the cap. Null means too large. */
async function readBody(req: Request): Promise<Uint8Array | null> {
  const declared = req.headers.get("content-length");
  if (declared !== null && !(Number(declared) <= MAX_BODY)) return null;
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY) {
      try { await reader.cancel(); } catch { /* already closed */ }
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.byteLength; }
  return all;
}

function queryInt(url: URL, name: string, fallback: number): number {
  const raw = url.searchParams.get(name);
  if (raw === null) return fallback;
  if (!/^\d{1,15}$/.test(raw)) throw new HttpError(400, `${name} must be a whole number`);
  return Number(raw);
}

/**
 * The whole server as one function, so tests can call it without a socket.
 * `opts.now` is a clock in milliseconds, for tests. `opts.caps` shrinks the daily caps, for tests.
 */
export function createHandler(db: Database, opts: { now?: () => number; caps?: Partial<Caps> } = {}): (req: Request) => Promise<Response> {
  const nowMs = opts.now ?? Date.now;
  const caps: Caps = { ...DEFAULT_CAPS, ...opts.caps };
  const hits = new Map<number, number[]>(); // user id -> times of this minute's requests

  return async (req: Request): Promise<Response> => {
    let minVersion = "0.0.0";
    try {
      minVersion = getMeta(db, "min_version") ?? "0.0.0";
      const fail = (status: number, error: string, extra: any = {}, headers: Record<string, string> = {}) =>
        send(req, status, { ok: false, error, ...extra }, minVersion, headers);

      const user = authenticate(db, req);
      if (!user) return fail(401, "bad token");
      if (user.status !== "active") return fail(403, "banned");

      const ms = nowMs();
      const recent = (hits.get(user.id) ?? []).filter((t) => t > ms - RATE_WINDOW_MS);
      if (recent.length >= RATE_MAX) {
        hits.set(user.id, recent);
        const wait = Math.max(1, Math.ceil((recent[0] + RATE_WINDOW_MS - ms) / 1000));
        return fail(429, "rate limited", { retry_after: wait }, { "retry-after": String(wait) });
      }
      recent.push(ms);
      hits.set(user.id, recent);

      const client = parseVersion(req.headers.get("x-xport-version"));
      if (olderThan(client ?? [0, 0, 0], parseVersion(minVersion) ?? [0, 0, 0])) return fail(426, "client too old");

      const url = new URL(req.url);
      const nowSec = Math.floor(ms / 1000);
      const route = (method: string) => (req.method === method ? null : fail(405, "method not allowed", {}, { allow: method }));

      if (url.pathname === "/v1/ping") {
        return route("GET") ?? send(req, 200, { ok: true, user: user.name }, minVersion);
      }
      if (url.pathname === "/v1/pull") {
        const wrong = route("GET");
        if (wrong) return wrong;
        const limit = queryInt(url, "limit", MAX_PULL);
        if (limit < 1) throw new HttpError(400, "limit must be at least 1");
        return send(req, 200, pull(db, user.id, queryInt(url, "after", 0), Math.min(limit, MAX_PULL), nowSec), minVersion);
      }
      if (url.pathname === "/v1/push") {
        const wrong = route("POST");
        if (wrong) return wrong;
        const bytes = await readBody(req);
        if (!bytes) return fail(413, "too large");
        let body: any;
        try {
          body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
        } catch {
          return fail(400, "body is not valid JSON");
        }
        const version = client ? client.join(".") : null;
        return send(req, 200, push(db, user.id, body, nowSec, version, caps), minVersion);
      }
      return fail(404, "not found");
    } catch (e: any) {
      if (e instanceof HttpError) {
        const extra = e.retryAfter === undefined ? {} : { retry_after: e.retryAfter };
        const headers = e.retryAfter === undefined ? {} : { "retry-after": String(e.retryAfter) };
        return send(req, e.status, { ok: false, error: e.message, ...extra }, minVersion, headers);
      }
      // Never log the request: it holds a token and private captures.
      console.error(`xport serve: ${e?.name ?? "error"}: ${e?.message ?? e}`);
      return send(req, 500, { ok: false, error: "server error" }, minVersion);
    }
  };
}

// ---------- commands ----------

function serverDbPath(flags: Record<string, any>): string {
  return typeof flags?.db === "string" && flags.db.trim() ? flags.db.trim() : join(dataDir(), "server.db");
}

/**
 * Whether something is listening on a socket path. Only a refused or a missing socket proves the file
 * is a leftover: a probe that times out, or fails another way, may be a live server that is busy.
 */
async function socketState(path: string, ms = 1000): Promise<"up" | "stale" | "unclear"> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = (state: "up" | "stale" | "unclear") => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve(state);
    };
    const failed = (e: any) => {
      const code = e?.code ?? "";
      done(code === "ECONNREFUSED" || code === "ENOENT" ? "stale" : "unclear");
    };
    timer = setTimeout(() => done("unclear"), ms);
    Bun.connect({
      unix: path,
      socket: {
        // Settle before ending it: ending the socket calls back into close.
        open(socket) { done("up"); try { socket.end(); } catch { /* already closing */ } },
        data() {},
        error(_socket: any, e: any) { failed(e); },
        close() { done("unclear"); },
        connectError(_socket: any, e: any) { failed(e); },
      },
    }).catch(failed);
  });
}

/** `xport serve [--socket <path> | --port <n>] [--db <path>]`. Returns the running server. */
export async function cmdServe(x: Args) {
  const flags = x?.flags ?? {};
  if (flags.socket !== undefined && flags.port !== undefined) throw new Error("use --socket or --port, not both");
  let port: number | null = null;
  if (flags.port !== undefined) {
    if (!/^\d{1,5}$/.test(String(flags.port)) || Number(flags.port) > 65535) throw new Error("--port needs a number from 0 to 65535");
    port = Number(flags.port);
  }
  if (flags.socket !== undefined && (typeof flags.socket !== "string" || !flags.socket.trim())) throw new Error("--socket needs a path");

  const path = port !== null ? null : flags.socket ? String(flags.socket).trim() : join(dataDir(), "xport.sock");
  if (path) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    if (existsSync(path)) {
      if (!lstatSync(path).isSocket()) throw new Error(`${path} exists and is not a socket`);
      const state = await socketState(path);
      if (state === "up") throw new Error(`already running at ${path}`);
      // A timed-out or otherwise unclear probe proves nothing, so never risk a second server on it.
      if (state !== "stale") throw new Error(`already running at ${path} (the socket did not accept a connection)`);
      unlinkSync(path); // refused the connection, so an earlier run left it behind
    }
  }

  const db = openServerDb(serverDbPath(flags));
  const common = {
    fetch: createHandler(db),
    maxRequestBodySize: MAX_BODY,
    error: () => new Response(JSON.stringify({ ok: false, error: "server error" }),
      { status: 500, headers: { "content-type": "application/json; charset=utf-8" } }),
  };
  if (port !== null) {
    const server = Bun.serve({ ...common, hostname: "127.0.0.1", port });
    console.log(`xport serve: listening on http://127.0.0.1:${server.port}`);
    return server;
  }

  // Create the socket owner-only from the start, then set the mode outright.
  const oldMask = process.umask(0o177);
  let server;
  try {
    server = Bun.serve({ ...common, unix: path! });
  } finally {
    process.umask(oldMask);
  }
  if (process.platform !== "win32") chmodSync(path!, 0o600);
  console.log(`xport serve: listening on socket ${path}`);
  return server;
}

const isoTime = (ts: number | null) => (ts ? new Date(ts * 1000).toISOString().slice(0, 16).replace("T", " ") : "-");

/** `xport admin add-user <name> | users | min-version <v> | ban <id> | unban <id>`, with `--db <path>`. */
export function cmdAdmin(x: Args) {
  const [cmd, ...rest] = x?.pos ?? [];
  const usage = "usage: xport admin add-user <name> | users | min-version <v> | ban <id> | unban <id>";
  if (!["add-user", "users", "min-version", "ban", "unban"].includes(cmd)) throw new Error(usage);
  const db = openServerDb(serverDbPath(x?.flags ?? {}));
  try {
    if (cmd === "add-user") {
      const { id, token } = addUser(db, rest.join(" "));
      console.log(`Added user ${id} (${rest.join(" ").trim()}). This token is shown once and is not stored:`);
      console.log(token);
    } else if (cmd === "users") {
      const users = db.query("SELECT id, name, status, created_at, last_push FROM users ORDER BY id").all() as any[];
      console.log(["id", "name", "status", "created", "last push", "sightings"].join("\t"));
      for (const u of users) {
        const n = (db.query("SELECT COUNT(*) AS n FROM sightings WHERE user_id = ?").get(u.id) as any).n;
        console.log([u.id, u.name, u.status, isoTime(u.created_at), isoTime(u.last_push), n].join("\t"));
      }
    } else if (cmd === "min-version") {
      const v = parseVersion(rest[0] ?? null);
      if (!v) throw new Error("usage: xport admin min-version <major.minor.patch>");
      setMeta(db, "min_version", v.join("."));
      console.log(`Minimum client version is now ${v.join(".")}`);
    } else {
      if (!/^\d+$/.test(rest[0] ?? "")) throw new Error(`usage: xport admin ${cmd} <user id>`);
      const status = cmd === "ban" ? "banned" : "active";
      const done = db.query("UPDATE users SET status = ? WHERE id = ?").run(status, Number(rest[0]));
      if (!done.changes) throw new Error(`no user with id ${rest[0]}`);
      console.log(`User ${rest[0]} is now ${status}`);
    }
  } finally {
    db.close();
  }
}
