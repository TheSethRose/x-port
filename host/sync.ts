// X-Port pool sync client: config, upload filter, push and pull. Nothing here runs without config.json.
// State lives in the sync(key, value) table: server, lock_until, next_try, error, update_needed,
// blocked, last_push, last_pull, cursor (the pull position, the server's seq).

import type { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { dataDir } from "./paths.ts";

// The host version, printed by `xport --version`. It must match manifest.json.
export const VERSION = "1.1.0";
// The pool every install uses, so a contributor only ever enters a token.
export const DEFAULT_SERVER = "https://pool.seth-rose.dev";
// An ingest from an extension at this version or newer may upload the rows it creates.
export const MIN_SYNC_VERSION = "1.1.0";
// Rows per request, from the server's limits.
export const LIMITS = { sightings: 200, trends: 200, authors: 50 };
const MAX_BODY = 1_000_000, LEASE = 120, BACKOFF = 300, TIMEOUT_MS = 10_000;
// A push is due 60 seconds after the last one when rows are waiting; a pull is due 300 seconds after the last one.
const PUSH_EVERY = 60, PULL_EVERY = 300;
// The server's page cap, the decoded size a pull reply may reach, and the pages one run may read.
const PULL_PAGE = 2000, PULL_BYTES = 16 * 1024 * 1024, PULL_PAGES = 200;
// Pool rows the server no longer serves are dropped locally after this long.
const POOL_KEEP = 30 * 86400;
// dirty is a counter: every change adds one, and a push clears it only while it still holds the
// value that was read. A change made during an upload therefore stays dirty for the next push.
const COUNTS = ["replies", "reposts", "likes", "bookmarks", "views"];
const POST_FIELDS = ["id", "author", "author_name", "verified", "text", "text_cut", "lang", "created_at", "kind",
  "thread_id", "reply_to", "quote_author", "quote_text", "links", "media"];
const now = () => Math.floor(Date.now() / 1000);

// The server sends JSON; these keep a pulled row to the same shape the ingest path uses.
const num = (v: any): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : null;
};
const str = (v: any): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s : null;
};
const jsonish = (v: any): string | null => {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return v;
  try { return JSON.stringify(v); } catch { return null; }
};

export type Config = { server: string; token: string };
export type Pushed = { requests: number; sightings: number; trends: number; authors: number; rejected: number };
export type SyncResult = { ok: boolean; skipped?: "off" | "blocked" | "waiting" | "busy"; error?: string | null;
  push?: Pushed; pull?: Pulled };
export type SyncState = { configured: boolean; last_push: number | null; last_pull: number | null;
  pending: number; error: string | null; update_needed: boolean };

// ---------- paths and config ----------

// XPORT_DB overrides the database path. config.json sits next to it.
export function dbPath(): string {
  const env = process.env.XPORT_DB;
  if (env && env.trim()) return env.trim();
  return join(dataDir(), "xport.db");
}
export function configPath(): string {
  return join(dirname(dbPath()), "config.json");
}
export function readConfig(): Config | null {
  try {
    const c = JSON.parse(readFileSync(configPath(), "utf8"));
    return typeof c?.server === "string" && c.server && typeof c?.token === "string" && c.token
      ? { server: c.server, token: c.token } : null;
  } catch { return null; }
}
// Owner-only, and never echoed anywhere. Written to a temporary file in the same folder and
// renamed over the old one, so a crash never leaves a half-written config behind.
function writeConfig(cfg: Config) {
  const path = configPath(), dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `.config.json.${process.pid}.${randomUUID()}`);
  try {
    writeFileSync(tmp, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
    // On Windows the mode is ignored. Everywhere else the token must really be owner-only.
    if (process.platform !== "win32") {
      try { chmodSync(tmp, 0o600); } catch (e: any) {
        throw new Error(`cannot set owner-only access on ${path}: ${e?.message ?? e}`);
      }
      const mode = statSync(tmp).mode & 0o777;
      if (mode !== 0o600) throw new Error(`cannot set owner-only access on ${path}: mode ${mode.toString(8)}`);
    }
    renameSync(tmp, path);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch {}
    throw e;
  }
}

// ---------- versions ----------

export function versionAtLeast(v: unknown, min: string): boolean {
  if (typeof v !== "string" || !/^\d+(\.\d+)*$/.test(v.trim())) return false;
  const a = v.trim().split(".").map(Number), b = min.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return true;
}

// HTTPS only, except for this machine.
export function baseUrl(raw: string): string {
  let u: URL;
  try { u = new URL(String(raw).trim()); } catch { throw new Error(`bad server url: ${raw}`); }
  const local = u.hostname === "127.0.0.1" || u.hostname === "localhost";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) {
    throw new Error("server url must be https (http is allowed only for 127.0.0.1 and localhost)");
  }
  if (u.search || u.hash) throw new Error("server url must not carry a query or a fragment");
  return (u.origin + u.pathname).replace(/\/+$/, "");
}

// Which server a connect uses: the default pool unless a URL is given, always checked by baseUrl.
export function resolveServer(arg?: string): string {
  const raw = typeof arg === "string" ? arg.trim() : "";
  return baseUrl(raw || DEFAULT_SERVER);
}

// ---------- sync table ----------

export function syncGet(db: Database, key: string): string | null {
  return (db.query("SELECT value FROM sync WHERE key = ?").get(key) as any)?.value ?? null;
}
// A null value deletes the key.
export function syncSet(db: Database, key: string, value: string | number | null) {
  if (value === null) db.query("DELETE FROM sync WHERE key = ?").run(key);
  else db.query("INSERT INTO sync(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(key, String(value));
}

const OFF: SyncState = { configured: false, last_push: null, last_pull: null, pending: 0, error: null, update_needed: false };

// What the panel and `xport status` show. Reads no network and never throws.
export function syncStatus(db: Database): SyncState {
  try {
    if (!readConfig()) return { ...OFF };
    const at = (k: string) => {
      const n = Number(syncGet(db, k));
      return Number.isFinite(n) && n > 0 ? n : null;
    };
    return { configured: true, last_push: at("last_push"), last_pull: at("last_pull"),
      pending: Number((db.query("SELECT COUNT(*) AS n FROM sightings WHERE dirty > 0").get() as any)?.n ?? 0),
      error: syncGet(db, "error"), update_needed: !!syncGet(db, "update_needed") };
  } catch { return { ...OFF }; }
}

// ---------- requests ----------

export class SyncError extends Error {
  constructor(public status: number, message: string, public retryAfter: number | null = null,
    public minVersion: string | null = null) {
    super(message);
  }
}

// The server named in config.json changed while a run was in progress, so the run stops without
// writing anything against the new one.
class PoolChanged extends Error {
  constructor() { super("server changed during the sync; nothing was written"); }
}

// True while config.json still names the server this run started with.
function sameServer(cfg: Config): boolean {
  return readConfig()?.server === cfg.server;
}

// One call to the server. Throws SyncError on any failure; status 0 means no reply at all.
export async function request(cfg: Config, path: string,
  o: { body?: string; timeoutMs?: number } = {}): Promise<any> {
  const url = baseUrl(cfg.server) + path;
  const headers: Record<string, string> = { Authorization: `Bearer ${cfg.token}`, "X-Xport-Version": VERSION };
  if (o.body !== undefined) headers["Content-Type"] = "application/json";
  let res: Response, data: any = null;
  try {
    // A redirect is refused, so the token never goes to another host.
    res = await fetch(url, { method: o.body === undefined ? "GET" : "POST", headers, body: o.body,
      redirect: "error", signal: AbortSignal.timeout(o.timeoutMs ?? TIMEOUT_MS) });
    try { data = await res.json(); } catch (e: any) { if (e?.name === "TimeoutError") throw e; }
  } catch (e: any) {
    throw new SyncError(0, e?.name === "TimeoutError" ? "request timed out"
      : `cannot reach server: ${String(e?.message ?? e).slice(0, 160)}`);
  }
  if (!res.ok || data?.ok !== true) {
    const min = typeof data?.min_version === "string" ? data.min_version : null;
    const retry = Number(data?.retry_after);
    throw new SyncError(res.status, typeof data?.error === "string" && data.error ? data.error.slice(0, 200) : `http ${res.status}`,
      Number.isFinite(retry) && retry > 0 ? retry : null, min);
  }
  return data;
}

// A pull reply is read through a hard cap on its decoded size, so a broken or hostile server cannot
// make the client hold more than 16 MB before it has checked anything.
async function requestPull(cfg: Config, path: string, timeoutMs: number): Promise<any> {
  const headers: Record<string, string> = { Authorization: `Bearer ${cfg.token}`, "X-Xport-Version": VERSION,
    "Accept-Encoding": "gzip" };
  let res: Response, text = "", data: any = null;
  try {
    res = await fetch(baseUrl(cfg.server) + path, { method: "GET", headers, redirect: "error",
      signal: AbortSignal.timeout(timeoutMs) });
    const reader = res.body?.getReader();
    if (!reader) throw new SyncError(0, "pull reply has no body");
    const decoder = new TextDecoder();
    let bytes = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value?.byteLength ?? 0;
      if (bytes > PULL_BYTES) {
        try { await reader.cancel(); } catch {}
        throw new SyncError(0, `pull reply is larger than ${PULL_BYTES / 1024 / 1024} MB`);
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } catch (e: any) {
    if (e instanceof SyncError) throw e;
    throw new SyncError(0, e?.name === "TimeoutError" || e?.name === "AbortError" ? "request timed out"
      : `cannot reach server: ${String(e?.message ?? e).slice(0, 160)}`);
  }
  try { data = JSON.parse(text); } catch { data = null; }
  if (!res.ok || data?.ok !== true) {
    const min = typeof data?.min_version === "string" ? data.min_version : null;
    const retry = Number(data?.retry_after);
    throw new SyncError(res.status, typeof data?.error === "string" && data.error ? data.error.slice(0, 200) : `http ${res.status}`,
      Number.isFinite(retry) && retry > 0 ? retry : null, min);
  }
  return data;
}

// ---------- upload filter ----------

// The surface and context a sighting uploads with. Null means it never uploads.
export function wirePlace(surface: string | null, context: string | null): { surface: string; context: string | null } | null {
  const s = surface ?? "other";
  if (s === "community") return null;
  if (s === "bookmarks" || s === "likes") return { surface: "other", context: null };
  const keep = s === "search" || s === "top_posts" || s === "explore"
    || (s === "home" && ["for you", "following"].includes(String(context ?? "").trim().toLowerCase()));
  return { surface: s, context: keep ? context : null };
}

// A sighting row and its post row as one upload item, or null when it stays on this machine.
// `bookmarked` and `reposted_by` are never part of the shape.
export function wireSighting(s: any, p: any): any | null {
  const place = wirePlace(s.surface, s.context);
  // A locked post, and a post holding a locked quote, never upload at all.
  if (!p || p.protected === 1 || p.quote_protected === 1 || !place) return null;
  const post: any = {};
  for (const k of POST_FIELDS) post[k] = p[k] ?? null;
  // Text and quote fields leave only when a capture carrying `v` set them last.
  if (p.text_v !== 1) { post.text = null; post.text_cut = null; }
  if (p.quote_v !== 1) { post.quote_author = null; post.quote_text = null; }
  const out: any = { sid: s.sid, seen_at: s.seen_at, surface: place.surface, context: place.context, on_screen: s.on_screen };
  for (const k of COUNTS) out[k] = s[k] ?? null;
  return { ...out, post };
}

// Dirty rows that may never upload stop counting as pending, so a push always finishes.
function dropUnsendable(db: Database) {
  db.exec(`UPDATE sightings SET dirty = 0 WHERE dirty > 0
      AND (COALESCE(mine, 1) != 1 OR surface = 'community'
        OR NOT EXISTS (SELECT 1 FROM posts p WHERE p.id = sightings.post_id
          AND COALESCE(p.protected, 0) != 1 AND COALESCE(p.quote_protected, 0) != 1));
    UPDATE trends SET dirty = 0 WHERE dirty > 0 AND COALESCE(mine, 1) != 1;
    UPDATE authors SET dirty = 0 WHERE dirty > 0 AND COALESCE(protected, 0) = 1;`);
}

function localDay(ts: number): string {
  const d = new Date(ts * 1000), p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// One request's rows with the dirty counter each was read at.
type Sent = { ids: string[]; dirty: number[] };
type Batch = { json: string; sightings: Sent; trends: Sent; authors: Sent };
const noSent = (): Sent => ({ ids: [], dirty: [] });

// The next request body, within the row and size limits.
function takeBatch(db: Database, withHealth: boolean): Batch {
  return db.transaction(() => {
    const health = !withHealth ? [] : db.query(`SELECT day, surface, drawn, saved, skipped, failed FROM health
       WHERE day >= ? ORDER BY day, surface`).all(localDay(now() - 86400)) as any[];
    const getPost = db.query("SELECT * FROM posts WHERE id = ?");
    // Each wire item keeps the row that produced it, so the counter read here is the one cleared later.
    const sightingRows = (db.query("SELECT * FROM sightings WHERE dirty > 0 AND COALESCE(mine, 1) = 1 ORDER BY rowid LIMIT ?")
      .all(LIMITS.sightings) as any[])
      .map((s) => ({ row: s, item: wireSighting(s, getPost.get(s.post_id)) }))
      .filter((x) => x.item) as { row: any; item: any }[];
    const sightings = sightingRows.map((x) => x.item);
    const trendRows = db.query(`SELECT dirty, tid, seen_at, surface, rank, name, category, detail FROM trends
       WHERE dirty > 0 AND COALESCE(mine, 1) = 1 ORDER BY rowid LIMIT ?`).all(LIMITS.trends) as any[];
    const authorRows = db.query(`SELECT dirty, handle, name, verified, followers, following, bio, updated_at FROM authors
       WHERE dirty > 0 AND COALESCE(protected, 0) != 1 ORDER BY rowid LIMIT ?`).all(LIMITS.authors) as any[];

    // Over 1 MB: drop rows from the end until it fits. A single row goes whatever its size.
    const keep = { sightings: sightings.length, trends: trendRows.length, authors: authorRows.length };
    const body = () => JSON.stringify({ sightings: sightings.slice(0, keep.sightings), trends: trendRows.slice(0, keep.trends),
      authors: authorRows.slice(0, keep.authors), health });
    let json = body();
    while (Buffer.byteLength(json) > MAX_BODY && (keep.sightings > 1 || keep.trends > 1 || keep.authors > 1)) {
      if (keep.sightings > 1 && keep.sightings >= keep.trends && keep.sightings >= keep.authors) keep.sightings = keep.sightings >> 1;
      else if (keep.trends > 1 && keep.trends >= keep.authors) keep.trends = keep.trends >> 1;
      else keep.authors = Math.max(1, keep.authors >> 1);
      json = body();
    }
    const sent = (rows: any[], col: string, n: number): Sent => ({
      ids: rows.slice(0, n).map((r) => String(r[col])), dirty: rows.slice(0, n).map((r) => Number(r.dirty) || 0) });
    return { json, sightings: sent(sightingRows.map((x) => x.row), "sid", keep.sightings),
      trends: sent(trendRows, "tid", keep.trends), authors: sent(authorRows, "handle", keep.authors) };
  }).immediate();
}

// Clears exactly the counters that were sent. A row changed since then keeps its higher count and
// uploads again later.
function clearSent(db: Database, b: Batch) {
  db.transaction(() => {
    for (const [table, col, sent] of [["sightings", "sid", b.sightings], ["trends", "tid", b.trends],
      ["authors", "handle", b.authors]] as const) {
      if (!sent.ids.length) continue;
      const stmt = db.query(`UPDATE ${table} SET dirty = 0 WHERE ${col} = ? AND dirty = ?`);
      for (let i = 0; i < sent.ids.length; i++) stmt.run(sent.ids[i], sent.dirty[i]);
    }
  }).immediate();
}

// Every row of the batch must be accounted for: accepted plus rejected must equal what was sent.
// A reply that does not add up is a failed push, and nothing is cleared.
function acknowledged(r: any, b: Batch): boolean {
  const rejected = Array.isArray(r?.rejected) ? new Set(r.rejected.map((x: any) => String(x?.id ?? ""))) : new Set<string>();
  const ok = (key: string, sent: Sent) => {
    const taken = Number(r?.accepted?.[key]);
    const turnedDown = sent.ids.filter((id) => rejected.has(id)).length;
    return Number.isInteger(taken) && taken >= 0 && taken + turnedDown === sent.ids.length;
  };
  return ok("sightings", b.sightings) && ok("trends", b.trends) && ok("authors", b.authors);
}

// Uploads every dirty row, one request per batch. Accepted and rejected rows both stop being dirty.
async function pushRows(db: Database, cfg: Config, timeoutMs: number, renew: () => void): Promise<Pushed> {
  const sent: Pushed = { requests: 0, sightings: 0, trends: 0, authors: 0, rejected: 0 };
  for (;;) {
    if (!sameServer(cfg)) throw new PoolChanged();
    // Rows a capture made while the push was running may never upload either.
    dropUnsendable(db);
    const b = takeBatch(db, sent.requests === 0);
    if (!b.sightings.ids.length && !b.trends.ids.length && !b.authors.ids.length) break;
    renew();
    const r = await request(cfg, "/v1/push", { body: b.json, timeoutMs });
    if (!acknowledged(r, b)) {
      throw new SyncError(0, `push reply does not account for the ${b.sightings.ids.length} sightings, `
        + `${b.trends.ids.length} trends and ${b.authors.ids.length} authors sent`);
    }
    if (!sameServer(cfg)) throw new PoolChanged();
    clearSent(db, b);
    sent.requests++;
    sent.sightings += Number(r.accepted?.sightings ?? 0);
    sent.trends += Number(r.accepted?.trends ?? 0);
    sent.authors += Number(r.accepted?.authors ?? 0);
    sent.rejected += Array.isArray(r.rejected) ? r.rejected.length : 0;
  }
  if (sent.requests) {
    if (!sameServer(cfg)) throw new PoolChanged();
    syncSet(db, "last_push", now());
  }
  return sent;
}

// ---------- pull ----------

export type Pulled = { pages: number; posts: number; sightings: number; trends: number; authors: number; searches: number };
const noPull = (): Pulled => ({ pages: 0, posts: 0, sightings: 0, trends: 0, authors: 0, searches: 0 });

// A pulled post follows the ingest rules, except that a pull never sets or clears what is this
// machine's own: bookmarked, protected and quote_protected stay exactly as they were. A post this
// machine captured itself keeps its own words and author; only counts and the seen window move.
function applyPulledPost(db: Database, p: any) {
  const id = str(p?.id);
  if (!id) return;
  const ex = db.query("SELECT * FROM posts WHERE id = ?").get(id) as any;
  const mine = !!ex && !!db.query("SELECT 1 AS n FROM sightings WHERE post_id = ? AND COALESCE(mine, 1) = 1 LIMIT 1").get(id);
  const cut = p.text_cut === null || p.text_cut === undefined ? null : (p.text_cut ? 1 : 0);
  let text = ex?.text ?? null, textCut = ex?.text_cut ?? null;
  // A cut text never replaces a known full one.
  const guarded = typeof p.text === "string" && !!ex && ex.text_cut === 0 && cut !== 0;
  if (!mine && typeof p.text === "string" && !guarded) { text = p.text; textCut = cut; }
  const first = num(p.first_seen) ?? num(p.last_seen) ?? now(), last = num(p.last_seen) ?? first;
  // Counts follow the newer reading. A pulled reading older than the local one changes nothing.
  const fresh = !ex || last >= (ex.last_seen ?? 0);
  // Every field a capture of this machine owns stays as it is.
  const own = (col: string, pulled: any) => (mine ? ex?.[col] ?? null : pulled ?? ex?.[col] ?? null);
  const row: any = {
    id, author: own("author", str(p.author)), author_name: own("author_name", str(p.author_name)),
    verified: own("verified", num(p.verified)), text, text_cut: textCut,
    lang: own("lang", str(p.lang)), created_at: own("created_at", num(p.created_at)),
    kind: own("kind", str(p.kind)), thread_id: own("thread_id", str(p.thread_id)),
    reply_to: own("reply_to", str(p.reply_to)),
    quote_author: own("quote_author", str(p.quote_author)), quote_text: own("quote_text", str(p.quote_text)),
    links: own("links", jsonish(p.links)), media: own("media", jsonish(p.media)),
    bookmarked: ex?.bookmarked ?? 0,
    first_seen: ex ? Math.min(ex.first_seen ?? first, first) : first,
    last_seen: ex ? Math.max(ex.last_seen ?? 0, last) : last,
    protected: ex?.protected ?? null, quote_protected: ex?.quote_protected ?? null };
  for (const k of COUNTS) row[k] = fresh ? num(p[k]) ?? ex?.[k] ?? null : ex?.[k] ?? null;
  const cols = Object.keys(row);
  db.query(`INSERT INTO posts(${cols.join(",")}) VALUES(${cols.map(() => "?").join(",")})
    ON CONFLICT(id) DO UPDATE SET ${cols.filter((c) => c !== "id").map((c) => `${c} = excluded.${c}`).join(", ")}`)
    .run(...(cols.map((c) => row[c]) as any[]));
}

// Sightings and trends are saved by sid and tid as pooled rows. mine and dirty are never touched
// on a row that already exists, and a row this machine captured is never changed by a pull.
function applyPulledSighting(db: Database, s: any) {
  const sid = str(s?.sid), postId = str(s?.post_id);
  if (!sid || !postId) return;
  const seenAt = num(s.seen_at), onScreen = num(s.on_screen), counts = COUNTS.map((k) => num(s[k]));
  const ex = db.query("SELECT rowid AS rid, mine FROM sightings WHERE sid = ?").get(sid) as any;
  if (ex && Number(ex.mine ?? 1) === 1) return;
  if (!ex) {
    db.query(`INSERT INTO sightings(post_id, sid, mine, dirty, seen_at, surface, context, on_screen, reposted_by, ${COUNTS.join(",")})
      VALUES(?, ?, 0, 0, ?, ?, ?, ?, NULL, ${COUNTS.map(() => "?").join(",")})`)
      .run(postId, sid, seenAt, str(s.surface) ?? "other", str(s.context), onScreen ?? 0, ...(counts as any[]));
    return;
  }
  db.query(`UPDATE sightings SET post_id = ?, seen_at = COALESCE(?, seen_at), surface = ?, context = ?,
      on_screen = COALESCE(?, on_screen), ${COUNTS.map((k) => `${k} = COALESCE(?, ${k})`).join(", ")} WHERE rowid = ?`)
    .run(postId, seenAt, str(s.surface) ?? "other", str(s.context), onScreen, ...(counts as any[]), ex.rid);
}

function applyPulledTrend(db: Database, t: any) {
  const tid = str(t?.tid), name = str(t?.name);
  if (!tid || !name) return;
  const ex = db.query("SELECT mine FROM trends WHERE tid = ?").get(tid) as any;
  if (ex && Number(ex.mine ?? 1) === 1) return;
  db.query(`INSERT INTO trends(tid, mine, dirty, seen_at, surface, rank, name, category, detail) VALUES(?, 0, 0, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(tid) DO UPDATE SET seen_at = COALESCE(excluded.seen_at, seen_at), surface = COALESCE(excluded.surface, surface),
      rank = COALESCE(excluded.rank, rank), name = excluded.name, category = COALESCE(excluded.category, category),
      detail = COALESCE(excluded.detail, detail)`)
    .run(tid, num(t.seen_at), str(t.surface) ?? "other", num(t.rank), name, str(t.category), str(t.detail));
}

// The newest update wins. A pull never touches protected or dirty.
function applyPulledAuthor(db: Database, a: any) {
  const handle = str(a?.handle)?.replace(/^@/, "");
  if (!handle) return;
  db.query(`INSERT INTO authors(handle, name, verified, followers, following, bio, updated_at, protected, dirty)
    VALUES(?, ?, ?, ?, ?, ?, ?, 0, 0)
    ON CONFLICT(handle) DO UPDATE SET name = COALESCE(excluded.name, name), verified = COALESCE(excluded.verified, verified),
      followers = COALESCE(excluded.followers, followers), following = COALESCE(excluded.following, following),
      bio = COALESCE(excluded.bio, bio), updated_at = excluded.updated_at
    WHERE COALESCE(excluded.updated_at, 0) >= COALESCE(authors.updated_at, 0)`)
    .run(handle, str(a.name), num(a.verified), num(a.followers), num(a.following), str(a.bio), num(a.updated_at));
}

// The server sends the whole list once a page ends, so it replaces what this machine had.
function replaceSearches(db: Database, rows: any[]) {
  db.exec("DELETE FROM pool_searches");
  const add = db.query("INSERT OR REPLACE INTO pool_searches(term, users, last_seen) VALUES(?, ?, ?)");
  for (const r of rows.slice(0, 1000)) {
    const term = str(r?.term);
    if (term) add.run(term, num(r.users) ?? 0, num(r.last_seen) ?? 0);
  }
}

const list = (v: any): any[] => (Array.isArray(v) ? v : []);

// The shape and the limits a page must meet before any of it is applied. Null means the pull fails.
function checkPage(page: any, limit: number, after: number): { next: number; rows: number } | null {
  if (!page || typeof page !== "object") return null;
  for (const k of ["posts", "sightings", "trends", "authors"]) if (!Array.isArray(page[k])) return null;
  if (page.searches !== undefined && page.searches !== null && !Array.isArray(page.searches)) return null;
  if (typeof page.more !== "boolean") return null;
  const next = num(page.next);
  if (next === null || next < 0) return null;
  const rows = page.posts.length + page.sightings.length + page.trends.length + page.authors.length;
  if (rows > limit) return null;
  // A page that says there is more must move the cursor forward, or the pull would loop.
  if (page.more && next <= after) return null;
  return { next, rows };
}

// One page, in one transaction, so a failure halfway through leaves the page unapplied.
function applyPage(db: Database, page: any, cfg: Config): Pulled {
  const n = noPull();
  return db.transaction(() => {
    for (const p of list(page?.posts)) { applyPulledPost(db, p); n.posts++; }
    for (const s of list(page?.sightings)) { applyPulledSighting(db, s); n.sightings++; }
    for (const t of list(page?.trends)) { applyPulledTrend(db, t); n.trends++; }
    for (const a of list(page?.authors)) { applyPulledAuthor(db, a); n.authors++; }
    if (Array.isArray(page?.searches)) { replaceSearches(db, page.searches); n.searches = page.searches.length; }
    const next = num(page?.next);
    if (next !== null && next >= 0) {
      if (!sameServer(cfg)) throw new PoolChanged();
      syncSet(db, "cursor", next);
    }
    return n;
  }).immediate();
}

// Drops pool rows the server no longer serves, and posts left with no sighting behind them.
function prunePool(db: Database) {
  const cutoff = now() - POOL_KEEP;
  db.transaction(() => {
    db.query("DELETE FROM sightings WHERE COALESCE(mine, 1) = 0 AND COALESCE(seen_at, 0) < ?").run(cutoff);
    db.query("DELETE FROM trends WHERE COALESCE(mine, 1) = 0 AND COALESCE(seen_at, 0) < ?").run(cutoff);
    db.query(`DELETE FROM posts WHERE COALESCE(last_seen, first_seen, 0) < ?
      AND NOT EXISTS (SELECT 1 FROM sightings s WHERE s.post_id = posts.id)`).run(cutoff);
  }).immediate();
}

// Reads every page after the stored cursor. Every page is checked before it is applied, and a
// run reads at most 200 pages.
async function pullRows(db: Database, cfg: Config, o: { timeoutMs: number }, renew: () => void): Promise<Pulled> {
  const out = noPull();
  let after = Math.max(0, num(syncGet(db, "cursor")) ?? 0), finished = false;
  for (;;) {
    if (out.pages >= PULL_PAGES) throw new SyncError(0, `pull stopped after ${PULL_PAGES} pages`);
    renew();
    const page = await requestPull(cfg, `/v1/pull?after=${after}&limit=${PULL_PAGE}`, o.timeoutMs);
    const shape = checkPage(page, PULL_PAGE, after);
    if (!shape) throw new SyncError(0, "unexpected pull reply");
    const got = applyPage(db, page, cfg);
    out.pages++;
    out.posts += got.posts; out.sightings += got.sightings; out.trends += got.trends;
    out.authors += got.authors; out.searches = got.searches;
    after = shape.next;
    if (page.more !== true) { finished = true; break; }
  }
  if (!sameServer(cfg)) throw new PoolChanged();
  syncSet(db, "last_pull", now());
  // Only a pull that reached the end knows the pool's shape, so only that one clears old rows.
  if (finished) {
    if (!sameServer(cfg)) throw new PoolChanged();
    prunePool(db);
  }
  return out;
}

// ---------- one sync run ----------

// Records a failed request: back off, and flag an old client or a refused token.
export function noteFailure(db: Database, e: any): string {
  const message = String(e?.message ?? e).slice(0, 300);
  if (e?.status === 426) syncSet(db, "update_needed", e.minVersion ?? "1");
  if (e?.status === 401 || e?.status === 403) syncSet(db, "blocked", String(e.status));
  syncSet(db, "error", message);
  syncSet(db, "next_try", now() + Math.max(BACKOFF, Number(e?.retryAfter) || 0));
  return message;
}
export function noteSuccess(db: Database) {
  for (const k of ["error", "next_try", "update_needed"]) syncSet(db, k, null);
}

// Why sync may not run now, or null when it may. No network call is made when this returns a reason.
export function syncHold(db: Database): SyncResult | null {
  if (!readConfig()) return { ok: false, skipped: "off" };
  if (syncGet(db, "blocked")) return { ok: false, skipped: "blocked", error: syncGet(db, "error") };
  if (Number(syncGet(db, "next_try") ?? 0) > now()) return { ok: false, skipped: "waiting", error: syncGet(db, "error") };
  return null;
}

// The lease: one sync at a time. Returns renew and release, or null when another run holds it.
export function takeLease(db: Database): { renew: () => void; release: () => void } | null {
  let held = "";
  const take = (mustOwn: boolean) => db.transaction(() => {
    const cur = syncGet(db, "lock_until");
    if (mustOwn ? cur !== held : Number(cur ?? 0) > now()) return false;
    held = String(now() + LEASE);
    syncSet(db, "lock_until", held);
    return true;
  }).immediate();
  if (!take(false)) return null;
  return { renew: () => void take(true), release: () => { if (syncGet(db, "lock_until") === held) syncSet(db, "lock_until", null); } };
}

// Push, then pull, inside one lease. A failure in either step backs off and nothing is retried early.
export async function runSync(db: Database, o: { timeoutMs?: number } = {}): Promise<SyncResult> {
  const hold = syncHold(db);
  if (hold) return hold;
  const cfg = readConfig()!, lease = takeLease(db);
  if (!lease) return { ok: false, skipped: "busy" };
  try {
    const timeoutMs = o.timeoutMs ?? TIMEOUT_MS;
    // cfg.server is the server this run started with. Every write checks it still holds.
    const push = await pushRows(db, cfg, timeoutMs, lease.renew);
    const pull = await pullRows(db, cfg, { timeoutMs }, lease.renew);
    if (!sameServer(cfg)) return { ok: false, error: new PoolChanged().message };
    noteSuccess(db);
    return { ok: true, push, pull };
  } catch (e: any) {
    // A server switched under a running sync is not a failure worth backing off over, and nothing
    // may be written for it.
    if (e instanceof PoolChanged) return { ok: false, error: e.message };
    return { ok: false, error: noteFailure(db, e) };
  } finally {
    lease.release();
  }
}

// Whether a step is due now: a push needs rows waiting and 60 seconds since the last one; a pull
// needs 300. Never inside a backoff, never while blocked. Reads no network.
export function syncDue(db: Database): boolean {
  try {
    if (!readConfig() || syncGet(db, "blocked")) return false;
    const t = now();
    if (Number(syncGet(db, "next_try") ?? 0) > t) return false;
    const dirty = Number((db.query("SELECT COUNT(*) AS n FROM sightings WHERE dirty > 0").get() as any)?.n ?? 0);
    if (dirty > 0 && t - Number(syncGet(db, "last_push") ?? 0) >= PUSH_EVERY) return true;
    return t - Number(syncGet(db, "last_pull") ?? 0) >= PULL_EVERY;
  } catch { return false; }
}

// ---------- commands ----------

export async function cmdSync(db: Database, x: any) {
  const r = await runSync(db), quiet = !!x.flags.quiet;
  if (!r.ok) process.exitCode = 1;
  if (quiet) return;
  if (x.flags.json) return console.log(JSON.stringify(r));
  if (r.ok) {
    const p = r.push!, q = r.pull!;
    console.log(`pushed requests=${p.requests} sightings=${p.sightings} trends=${p.trends} authors=${p.authors} rejected=${p.rejected}`);
    return console.log(`pulled pages=${q.pages} posts=${q.posts} sightings=${q.sightings} trends=${q.trends} authors=${q.authors} searches=${q.searches}`);
  }
  if (r.skipped === "off") return console.error("xport: not connected (run: xport connect)");
  if (r.skipped === "busy") return console.error("xport: another sync is running");
  if (r.skipped === "blocked") return console.error(`xport: sync is blocked (${r.error ?? "token refused"}); run xport connect again`);
  if (r.skipped === "waiting") {
    const wait = Math.max(0, Number(syncGet(db, "next_try") ?? 0) - now());
    return console.error(`xport: waiting ${wait}s after a failure (${r.error ?? "unknown"})`);
  }
  console.error(`xport: sync failed: ${r.error}`);
}

// Echo off while the token is typed, and always back on afterwards, even when reading fails.
function echoOff(): () => void {
  const restore = () => {
    try { spawnSync("stty", [saved || "echo"], { stdio: ["inherit", "ignore", "ignore"] }); } catch {}
    // Whatever the saved state said, echo must be on again.
    try { spawnSync("stty", ["echo"], { stdio: ["inherit", "ignore", "ignore"] }); } catch {}
  };
  let saved = "";
  try {
    const r = spawnSync("stty", ["-g"], { stdio: ["inherit", "pipe", "ignore"] });
    saved = r.status === 0 ? String(r.stdout ?? "").trim() : "";
    spawnSync("stty", ["-echo"], { stdio: ["inherit", "ignore", "ignore"] });
  } catch { /* no stty here: the token is still read, only not hidden */ }
  return restore;
}

// One line of the token, from stdin only. Nothing else is read and nothing is echoed.
async function readToken(): Promise<string> {
  const tty = !!process.stdin.isTTY;
  if (tty) process.stderr.write("token: ");
  const restore = tty ? echoOff() : null;
  const reader = Bun.stdin.stream().getReader(), decoder = new TextDecoder();
  let buf = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (value) buf += decoder.decode(value, { stream: true });
      const nl = buf.search(/[\r\n]/);
      if (nl >= 0) return buf.slice(0, nl).trim();
      if (done) return buf.trim();
    }
  } finally {
    try { reader.releaseLock(); } catch {}
    if (restore) restore();
    if (tty) process.stderr.write("\n");
  }
}

export async function cmdConnect(db: Database, x: any) {
  // No URL means the default pool. A URL is still taken, for tests and local servers.
  const server = resolveServer(x.pos[0]);
  // The token comes from stdin: typed at a hidden prompt, or piped in. There is no flag for it,
  // because a flag would put it in the process list.
  const token = await readToken();
  if (!token) throw new Error("no token given");
  // No sync may be running, or the cursor and the server could disagree.
  const lease = takeLease(db);
  if (!lease) throw new Error("a sync is running, try again in a moment");
  try {
    let who: any;
    try {
      who = await request({ server, token }, "/v1/ping");
    } catch (e: any) {
      if (e?.status === 426) throw new Error(`update needed: the server requires version ${e.minVersion ?? "newer"} (this is ${VERSION})`);
      throw new Error(`connect failed: ${e?.message ?? e}`);
    }
    writeConfig({ server, token });
    // A different server starts from nothing. The same one only drops what stopped sync.
    if (syncGet(db, "server") !== server) db.exec("DELETE FROM sync");
    else for (const k of ["blocked", "error", "next_try", "update_needed"]) syncSet(db, k, null);
    syncSet(db, "server", server);
    console.log(`connected server=${server} user=${who.user ?? "?"}`);
  } finally {
    lease.release();
  }
}

export function cmdDisconnect(db: Database) {
  // A sync that is mid-flight must finish before the config it is using disappears.
  const lease = takeLease(db);
  if (!lease) throw new Error("a sync is running, try again in a moment");
  try {
    const had = existsSync(configPath());
    rmSync(configPath(), { force: true });
    console.log(had ? "disconnected" : "not connected");
  } finally {
    lease.release();
  }
}
