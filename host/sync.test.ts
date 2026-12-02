// X-Port pool sync tests: migration, upload filter, push, lease, failures and the CLI.
// Every test gets its own XPORT_DB in the OS temp dir, so config.json sits next to it.
import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { VERSION, baseUrl, configPath, resolveServer, runSync, syncGet, syncSet, takeLease, wirePlace, wireSighting } from "./sync.ts";
import { removeTemp } from "./testkit.ts";

const BUN = process.execPath;
const SCRIPT = join(import.meta.dir, "xport.ts");
// In-process calls read XPORT_DB. Point it at a throwaway path so no test can touch the real data folder.
const SAFE_DB = join(mkdtempSync(join(tmpdir(), "xport-sync-safe-")), "xport.db");
process.env.XPORT_DB = SAFE_DB;
const now = () => Math.floor(Date.now() / 1000);
const T = now() - 1800;

// Every temp folder this file made, with the database inside it, removed after its test.
const temps: { dir: string; db: string }[] = [];

afterEach(async () => {
  process.env.XPORT_DB = SAFE_DB;
  for (const t of temps.splice(0)) await removeTemp(t.dir, t.db);
});

function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), "xport-sync-"));
  const db = join(dir, "xport.db");
  temps.push({ dir, db });
  return db;
}

function point(db: string): string {
  process.env.XPORT_DB = db;
  return db;
}

function frame(obj: any): Uint8Array {
  const body = new TextEncoder().encode(JSON.stringify(obj));
  const out = new Uint8Array(4 + body.length);
  new DataView(out.buffer).setUint32(0, body.length, true);
  out.set(body, 4);
  return out;
}

function host(dbPath: string, msg: any) {
  const r = Bun.spawnSync([BUN, SCRIPT, "host"], {
    env: { ...process.env, XPORT_DB: dbPath }, stdin: frame(msg), stdout: "pipe", stderr: "pipe",
  });
  const out = Buffer.from(r.stdout as Uint8Array);
  if (out.length < 4) throw new Error(`short reply: ${out.toString()} ${r.stderr}`);
  return JSON.parse(out.subarray(4, 4 + out.readUInt32LE(0)).toString("utf8"));
}

// Async, because the stub server shares this process: a blocking spawn would deadlock it.
async function cli(dbPath: string, args: string[], stdin?: string) {
  const proc = Bun.spawn([BUN, SCRIPT, ...args], {
    env: { ...process.env, XPORT_DB: dbPath },
    stdin: stdin === undefined ? "ignore" : Buffer.from(stdin),
    stdout: "pipe", stderr: "pipe",
  });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const code = await proc.exited;
  return { code, out: out.trim(), err: err.trim() };
}

function q<T>(dbPath: string, fn: (db: Database) => T): T {
  const db = new Database(dbPath, { readonly: true });
  try { db.exec("PRAGMA busy_timeout = 5000"); return fn(db); } finally { db.close(); }
}

// Writes from the test itself, such as a row a pull would have written.
function w<T>(dbPath: string, fn: (db: Database) => T): T {
  const db = new Database(dbPath);
  try { db.exec("PRAGMA busy_timeout = 5000"); return fn(db); } finally { db.close(); }
}

const count = (dbPath: string, sql: string, ...p: any[]) =>
  q(dbPath, (db) => Number((db.query(sql).get(...(p as any[])) as any)?.n ?? 0));

const syncGetValue = (dbPath: string, key: string): string | null =>
  q(dbPath, (db) => (db.query("SELECT value FROM sync WHERE key = ?").get(key) as any)?.value ?? null);

function post(over: any = {}) {
  return {
    id: "19abc", author: "seth", author_name: "Seth", verified: 1, text: "hello world about ai agents",
    text_cut: 0, lang: "en", created_at: T - 7200, kind: "post", surface: "home", context: null,
    on_screen: 0, replies: 4, reposts: 2, likes: 100, bookmarks: 3, views: 5000,
    seen_at: T, ...over,
  };
}

// ---------- stub server ----------

type Hit = { path: string; body: any; token: string | null; version: string | null };
type Reply = { status?: number; body?: any };

const ping: Reply = { body: { ok: true, user: "seth", min_version: "1.1.0" } };
// An empty pull page, so a sync finishes its pull step against the stub.
const nothing: Reply = { body: { ok: true, min_version: "1.1.0", next: 0, more: false,
  posts: [], sightings: [], trends: [], authors: [], searches: [] } };
const accepted = (hit: Hit): Reply => ({
  body: { ok: true, min_version: "1.1.0", rejected: [],
    accepted: { sightings: hit.body?.sightings?.length ?? 0, trends: hit.body?.trends?.length ?? 0,
      authors: hit.body?.authors?.length ?? 0 } },
});

function stub(reply: (hit: Hit) => Reply | Promise<Reply> =
  (h) => (h.path === "/v1/ping" ? ping : h.path === "/v1/pull" ? nothing : accepted(h))) {
  const hits: Hit[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const text = await req.text().catch(() => "");
      const hit: Hit = { path: new URL(req.url).pathname, body: text ? JSON.parse(text) : null,
        token: req.headers.get("authorization"), version: req.headers.get("x-xport-version") };
      hits.push(hit);
      const r = await reply(hit);
      return Response.json(r.body ?? { ok: false }, { status: r.status ?? 200 });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, hits,
    pushes: () => hits.filter((h) => h.path === "/v1/push"), stop: () => server.stop(true) };
}

// A config.json next to the database, as `xport connect` would write it.
function configure(url: string, token = "test-token") {
  writeFileSync(configPath(), JSON.stringify({ server: url, token }) + "\n", { mode: 0o600 });
}

async function initDb(db: string) {
  const r = await cli(db, ["status"]);
  if (r.code !== 0) throw new Error(`status failed: ${r.err}`);
  point(db);
}

// ---------- schema and migration ----------

// The schema this release shipped before sync: the same tables, without the sync columns.
const OLD_SCHEMA = `
CREATE TABLE posts(id TEXT PRIMARY KEY, author TEXT, author_name TEXT, verified INTEGER,
  text TEXT, text_cut INTEGER, lang TEXT, created_at INTEGER,
  kind TEXT, thread_id TEXT, reply_to TEXT, quote_author TEXT, quote_text TEXT,
  links TEXT, media TEXT, bookmarked INTEGER, first_seen INTEGER, last_seen INTEGER,
  replies INTEGER, reposts INTEGER, likes INTEGER, bookmarks INTEGER, views INTEGER);
CREATE TABLE sightings(post_id TEXT, seen_at INTEGER, surface TEXT, context TEXT, on_screen INTEGER,
  reposted_by TEXT, replies INTEGER, reposts INTEGER, likes INTEGER, bookmarks INTEGER, views INTEGER);
CREATE TABLE trends(seen_at INTEGER, surface TEXT, rank INTEGER, name TEXT, category TEXT, detail TEXT);
CREATE TABLE authors(handle TEXT PRIMARY KEY, name TEXT, verified INTEGER, followers INTEGER,
  following INTEGER, bio TEXT, updated_at INTEGER);
CREATE TABLE health(day TEXT, surface TEXT, drawn INTEGER, saved INTEGER, skipped INTEGER, failed INTEGER,
  PRIMARY KEY(day, surface));
CREATE VIRTUAL TABLE posts_fts USING fts5(text, quote_text, author, content='posts', content_rowid='rowid');
CREATE TRIGGER posts_ai AFTER INSERT ON posts BEGIN
  INSERT INTO posts_fts(rowid, text, quote_text, author)
  VALUES (new.rowid, new.text, new.quote_text, new.author); END;
CREATE TRIGGER posts_ad AFTER DELETE ON posts BEGIN
  INSERT INTO posts_fts(posts_fts, rowid, text, quote_text, author)
  VALUES ('delete', old.rowid, old.text, old.quote_text, old.author); END;
CREATE TRIGGER posts_au AFTER UPDATE ON posts BEGIN
  INSERT INTO posts_fts(posts_fts, rowid, text, quote_text, author)
  VALUES ('delete', old.rowid, old.text, old.quote_text, old.author);
  INSERT INTO posts_fts(rowid, text, quote_text, author)
  VALUES (new.rowid, new.text, new.quote_text, new.author); END;`;

describe("schema", () => {
  test("the host and extension versions agree", async () => {
    const manifest = JSON.parse(readFileSync(join(import.meta.dir, "..", "extension", "manifest.json"), "utf8"));
    expect(VERSION).toBe("1.1.0");
    expect(manifest.version).toBe(VERSION);
    expect((await cli(tempDb(), ["--version"])).out).toBe(VERSION);
  });

  test("status reports sync off and creates the sync tables", async () => {
    const db = tempDb();
    const r = await cli(db, ["status"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("posts=0");
    expect(r.out).toContain("sync off");
    expect(JSON.parse((await cli(db, ["status", "--json"])).out).sync).toEqual(
      { configured: false, last_push: null, last_pull: null, pending: 0, error: null, update_needed: false });
    const tables = q(db, (d) => (d.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as any[]).map((x) => x.name));
    for (const t of ["sync", "pool_searches"]) expect(tables).toContain(t);
  });

  test("a database from the current release is migrated in place", async () => {
    const db = tempDb();
    const old = new Database(db);
    old.exec(OLD_SCHEMA);
    old.query("INSERT INTO posts(id, author, text, first_seen, last_seen) VALUES('old1', 'ann', 'before sync', ?, ?)").run(T, T);
    old.query(`INSERT INTO sightings(post_id, seen_at, surface, context, on_screen, likes) VALUES('old1', ?, 'home', NULL, 1, 7)`).run(T);
    old.query("INSERT INTO trends(seen_at, surface, rank, name) VALUES(?, 'explore', 1, 'Old trend')").run(T);
    old.query("INSERT INTO authors(handle, name, followers) VALUES('ann', 'Ann', 10)").run();
    old.close();

    expect((await cli(db, ["status"])).code).toBe(0);

    const cols = (t: string) => q(db, (d) => (d.query(`PRAGMA table_info(${t})`).all() as any[]).map((c) => String(c.name)));
    for (const c of ["protected", "quote_protected"]) expect(cols("posts")).toContain(c);
    for (const c of ["sid", "mine", "dirty"]) expect(cols("sightings")).toContain(c);
    for (const c of ["tid", "mine", "dirty"]) expect(cols("trends")).toContain(c);
    for (const c of ["protected", "dirty"]) expect(cols("authors")).toContain(c);

    const s = q(db, (d) => d.query("SELECT sid, mine, dirty FROM sightings").get() as any);
    expect(typeof s.sid).toBe("string");
    expect(s.sid.length).toBeGreaterThan(20);
    expect(s.mine).toBe(1);
    expect(s.dirty).toBe(0);
    const t = q(db, (d) => d.query("SELECT tid, mine, dirty FROM trends").get() as any);
    expect(typeof t.tid).toBe("string");
    expect([t.mine, t.dirty]).toEqual([1, 0]);
    expect(q(db, (d) => d.query("SELECT protected, dirty FROM authors").get() as any)).toEqual({ protected: 0, dirty: 0 });

    // Running it again changes nothing, and the new columns really work.
    expect((await cli(db, ["status"])).code).toBe(0);
    expect(q(db, (d) => (d.query("SELECT sid FROM sightings").get() as any).sid)).toBe(s.sid);
    host(db, { type: "ingest", v: "1.1.0", posts: [post({ id: "new1" })] });
    expect(count(db, "SELECT COUNT(*) AS n FROM sightings WHERE dirty = 1")).toBe(1);
  });
});

// ---------- dirty flag ----------

describe("dirty flag", () => {
  test("a versioned ingest creates uploadable rows and an old one does not", () => {
    const db = tempDb();
    host(db, { type: "ingest", v: "1.1.0", posts: [post({ id: "a", protected: 1, quote_protected: 1 })],
      trends: [{ name: "AI agents", surface: "explore", rank: 2, seen_at: T }],
      authors: [{ handle: "ann", name: "Ann", protected: 1 }] });
    expect(q(db, (d) => d.query("SELECT sid, mine, dirty FROM sightings").get() as any))
      .toMatchObject({ mine: 1, dirty: 1 });
    expect(q(db, (d) => d.query("SELECT tid, mine, dirty FROM trends").get() as any)).toMatchObject({ mine: 1, dirty: 1 });
    expect(q(db, (d) => d.query("SELECT protected, dirty FROM authors").get() as any)).toEqual({ protected: 1, dirty: 1 });
    expect(q(db, (d) => d.query("SELECT protected, quote_protected FROM posts").get() as any))
      .toEqual({ protected: 1, quote_protected: 1 });
    expect(count(db, "SELECT COUNT(*) AS n FROM sightings WHERE sid IS NULL")).toBe(0);

    host(db, { type: "ingest", posts: [post({ id: "b" })], trends: [{ name: "Older", surface: "explore" }],
      authors: [{ handle: "bob" }] });
    expect(count(db, "SELECT COUNT(*) AS n FROM sightings WHERE dirty = 0")).toBe(1);
    expect(count(db, "SELECT COUNT(*) AS n FROM trends WHERE dirty = 0")).toBe(1);
    expect(count(db, "SELECT COUNT(*) AS n FROM authors WHERE dirty = 0")).toBe(1);

    // A version that is not at least 1.1.0 never uploads either.
    host(db, { type: "ingest", v: "1.0.9", posts: [post({ id: "c" })] });
    host(db, { type: "ingest", v: "1.1.1", posts: [post({ id: "d" })] });
    expect(count(db, "SELECT COUNT(*) AS n FROM sightings WHERE dirty = 0")).toBe(2);
    expect(count(db, "SELECT COUNT(*) AS n FROM sightings WHERE dirty = 1")).toBe(2);
  });

  test("same-post updates keep the row uploadable", () => {
    const db = tempDb();
    host(db, { type: "ingest", v: "1.1.0", posts: [post({ id: "a", likes: 10, seen_at: T })] });
    const sid = q(db, (d) => (d.query("SELECT sid FROM sightings").get() as any).sid);
    host(db, { type: "ingest", v: "1.1.0", posts: [post({ id: "a", likes: 12, seen_at: T + 600 })] });
    expect(count(db, "SELECT COUNT(*) AS n FROM sightings")).toBe(1);
    expect(q(db, (d) => d.query("SELECT sid, dirty, likes FROM sightings").get() as any)).toEqual({ sid, dirty: 2, likes: 12 });

    // An old extension updating the same row leaves the counter alone.
    host(db, { type: "ingest", posts: [post({ id: "a", likes: 12, seen_at: T + 900 })] });
    expect(q(db, (d) => d.query("SELECT likes, dirty FROM sightings").get() as any)).toEqual({ likes: 12, dirty: 2 });
  });

  test("the 30 minute lookup ignores rows that came from the pool", () => {
    const db = tempDb();
    host(db, { type: "ingest", v: "1.1.0", posts: [post({ id: "a", likes: 10, seen_at: T })] });
    // A pooled row for the same post, surface and context, written by a pull.
    w(db, (d) => d.query(`INSERT INTO sightings(post_id, sid, mine, dirty, seen_at, surface, context, on_screen, likes)
      VALUES('a', 'pooled-sid', 0, 0, ?, 'search', NULL, 1, 999)`).run(T));

    // 10 minutes later, changed counts: it must open a row of this machine's own.
    host(db, { type: "ingest", v: "1.1.0", posts: [post({ id: "a", likes: 11, seen_at: T + 600, surface: "search" })] });
    expect(count(db, "SELECT COUNT(*) AS n FROM sightings")).toBe(3);
    expect(q(db, (d) => d.query("SELECT likes, dirty FROM sightings WHERE sid = 'pooled-sid'").get() as any))
      .toEqual({ likes: 999, dirty: 0 });
    expect(count(db, "SELECT COUNT(*) AS n FROM sightings WHERE mine = 1 AND surface = 'search' AND dirty = 1")).toBe(1);
  });
});

// ---------- upload filter ----------

describe("upload filter", () => {
  test("the surface and context rules", () => {
    expect(wirePlace("community", "x")).toBeNull();
    expect(wirePlace("bookmarks", "saved")).toEqual({ surface: "other", context: null });
    expect(wirePlace("likes", null)).toEqual({ surface: "other", context: null });
    expect(wirePlace("search", "ai agents")).toEqual({ surface: "search", context: "ai agents" });
    expect(wirePlace("top_posts", "24h · likes · USA")).toEqual({ surface: "top_posts", context: "24h · likes · USA" });
    expect(wirePlace("explore", "trending")).toEqual({ surface: "explore", context: "trending" });
    expect(wirePlace("home", "For you")).toEqual({ surface: "home", context: "For you" });
    expect(wirePlace("home", "following")).toEqual({ surface: "home", context: "following" });
    expect(wirePlace("home", "AI")).toEqual({ surface: "home", context: null });
    expect(wirePlace("home", null)).toEqual({ surface: "home", context: null });
    expect(wirePlace("profile", "ann")).toEqual({ surface: "profile", context: null });
    expect(wirePlace("post", "19abc")).toEqual({ surface: "post", context: null });
    expect(wirePlace(null, null)).toEqual({ surface: "other", context: null });
  });

  test("a sighting carries only uploadable fields", () => {
    const sighting = { sid: "s1", seen_at: T, surface: "search", context: "ai", on_screen: 1, reposted_by: "booster",
      bookmarked: 1, replies: 1, reposts: 2, likes: 3, bookmarks: 4, views: 5 };
    const p = { id: "19abc", author: "ann", text: "hi", text_cut: 0, text_v: 1, quote_author: "bo", quote_text: "quoted",
      quote_v: 1, bookmarked: 1, protected: 0, quote_protected: 0 };

    const out = wireSighting(sighting, p)!;
    expect(out).toEqual({ sid: "s1", seen_at: T, surface: "search", context: "ai", on_screen: 1,
      replies: 1, reposts: 2, likes: 3, bookmarks: 4, views: 5,
      post: { id: "19abc", author: "ann", author_name: null, verified: null, text: "hi", text_cut: 0, lang: null,
        created_at: null, kind: null, thread_id: null, reply_to: null, quote_author: "bo", quote_text: "quoted",
        links: null, media: null } });
    expect(Object.keys(out.post)).not.toContain("bookmarked");
    expect(Object.keys(out)).not.toContain("reposted_by");

    // Fields a capture without `v` set last never leave the machine.
    const stale = wireSighting(sighting, { ...p, text_v: 0, quote_v: 0 })!;
    expect([stale.post.text, stale.post.text_cut, stale.post.quote_author, stale.post.quote_text])
      .toEqual([null, null, null, null]);

    // A protected post, and a post holding a protected quote, both stay here.
    expect(wireSighting(sighting, { ...p, protected: 1 })).toBeNull();
    expect(wireSighting(sighting, { ...p, quote_protected: 1 })).toBeNull();
    expect(wireSighting({ ...sighting, surface: "community" }, p)).toBeNull();
    expect(wireSighting(sighting, null)).toBeNull();
  });

  test("what a push leaves out, end to end", async () => {
    const db = tempDb();
    const s = stub();
    try {
      await initDb(db);
      point(db);
      host(db, { type: "ingest", v: "1.1.0", posts: [
        post({ id: "p1", surface: "search", context: "ai" }),
        post({ id: "p2", surface: "bookmarks", context: "saved", bookmarked: 1, reposted_by: "booster" }),
        post({ id: "p3", surface: "community", context: null }),
        post({ id: "p4", surface: "home", context: "Following" }),
        post({ id: "p5", surface: "home", context: "AI" }),
        post({ id: "p6", surface: "home", context: null, protected: 1 }),
        post({ id: "p7", surface: "home", context: null, quote_protected: 1, quote_author: "bo", quote_text: "quoted" }),
      ], authors: [{ handle: "ann", followers: 5 }, { handle: "secret", protected: 1 }],
      health: [{ surface: "home", drawn: 9, saved: 7, skipped: 2, failed: 0 }] });
      // Configured after the capture, so the host's own background sync never races this one.
      configure(s.url);
      expect((await cli(db, ["sync"])).code).toBe(0);

      expect(s.pushes().length).toBe(1);
      const body = s.pushes()[0].body;
      const byPost = Object.fromEntries(body.sightings.map((x: any) => [x.post.id, x]));
      expect(Object.keys(byPost).sort()).toEqual(["p1", "p2", "p4", "p5"]);
      expect([byPost.p1.surface, byPost.p1.context]).toEqual(["search", "ai"]);
      expect([byPost.p2.surface, byPost.p2.context]).toEqual(["other", null]);
      expect([byPost.p4.surface, byPost.p4.context]).toEqual(["home", "Following"]);
      expect([byPost.p5.surface, byPost.p5.context]).toEqual(["home", null]);
      expect(byPost.p1.post.text).toBe("hello world about ai agents");
      for (const x of body.sightings) {
        expect(Object.keys(x)).not.toContain("reposted_by");
        expect(Object.keys(x.post)).not.toContain("bookmarked");
      }
      expect(body.authors.map((a: any) => a.handle)).toEqual(["ann"]);
      expect(body.health.length).toBe(1);
      expect(body.health[0]).toMatchObject({ surface: "home", drawn: 9, saved: 7, skipped: 2, failed: 0 });
      // Everything the filter refused is no longer pending, so a second sync sends nothing.
      expect(count(db, "SELECT COUNT(*) AS n FROM sightings WHERE dirty > 0")).toBe(0);
      expect((await cli(db, ["sync"])).out).toContain("requests=0");
    } finally { s.stop(); }
  });
});

describe("old captures", () => {
  test("text and quote fields from an old capture never upload", async () => {
    const db = tempDb();
    const s = stub();
    try {
      await initDb(db);
      point(db);
      // An extension with no version stored the text and the quote: privacy is unknown.
      host(db, { type: "ingest", posts: [post({ id: "a", text: "old words", quote_author: "bo", quote_text: "quoted words" })] });
      // A versioned capture sees the same post with no text of its own. It marks the sighting uploadable.
      host(db, { type: "ingest", v: "1.1.0", posts: [post({ id: "a", text: null, quote_author: null, quote_text: null, seen_at: T + 60 })] });
      configure(s.url);
      expect((await cli(db, ["sync"])).code).toBe(0);

      const sent = s.pushes()[0].body.sightings[0].post;
      expect(sent).toMatchObject({ id: "a", text: null, text_cut: null, quote_author: null, quote_text: null });
      expect(s.pushes()[0].body.sightings[0].sid).toBeTruthy();
    } finally { s.stop(); }
  });
});

// ---------- push ----------
describe("push", () => {
  test("accepted and rejected rows both stop being dirty", async () => {
    const db = tempDb();
    let rejected = "";
    const s = stub((hit) => {
      if (hit.path === "/v1/ping") return ping;
      if (hit.path === "/v1/pull") return nothing;
      rejected = hit.body.sightings[0].sid;
      return { body: { ok: true, min_version: "1.1.0",
        accepted: { sightings: hit.body.sightings.length - 1, trends: 1, authors: 0 },
        rejected: [{ id: rejected, reason: "bad id" }] } };
    });
    try {
      await initDb(db);
      point(db);
      host(db, { type: "ingest", v: "1.1.0", posts: [post({ id: "a" }), post({ id: "b" })],
        trends: [{ name: "AI agents", surface: "explore", seen_at: T }] });
      configure(s.url);
      const r = JSON.parse((await cli(db, ["sync", "--json"])).out);
      expect(r.push).toEqual({ requests: 1, sightings: 1, trends: 1, authors: 0, rejected: 1 });
      expect(q(db, (d) => d.query(`SELECT sid, dirty FROM sightings WHERE sid = ?`).get(rejected) as any))
        .toEqual({ sid: rejected, dirty: 0 });
      expect(count(db, "SELECT COUNT(*) AS n FROM sightings WHERE dirty > 0")).toBe(0);
      expect(count(db, "SELECT COUNT(*) AS n FROM trends WHERE dirty > 0")).toBe(0);
    } finally { s.stop(); }
  });

  test("more than 200 sightings go in several requests", async () => {
    const db = tempDb();
    const s = stub();
    try {
      await initDb(db);
      point(db);
      const posts = Array.from({ length: 201 }, (_, i) => post({ id: `p${i}` }));
      host(db, { type: "ingest", v: "1.1.0", posts });
      configure(s.url);
      const r = JSON.parse((await cli(db, ["sync", "--json"])).out);
      const pushes = s.pushes();
      expect(pushes.length).toBe(2);
      expect(pushes.map((p) => p.body.sightings.length)).toEqual([200, 1]);
      expect(r.push).toMatchObject({ requests: 2, sightings: 201 });
      expect(count(db, "SELECT COUNT(*) AS n FROM sightings WHERE dirty > 0")).toBe(0);
      // The server sees the host version on every request, with a bearer token.
      expect(pushes[0].token).toBe("Bearer test-token");
      expect(pushes[0].version).toBe("1.1.0");
    } finally { s.stop(); }
  });

  test("a reply that acknowledges nothing clears nothing", async () => {
    const db = tempDb();
    const s = stub((hit) => {
      if (hit.path === "/v1/ping") return ping;
      if (hit.path === "/v1/pull") return nothing;
      return { body: { ok: true, min_version: "1.1.0", accepted: { sightings: 0, trends: 0, authors: 0 }, rejected: [] } };
    });
    try {
      await initDb(db);
      point(db);
      host(db, { type: "ingest", v: "1.1.0", posts: [post({ id: "a" }), post({ id: "b" })],
        trends: [{ name: "AI agents", surface: "explore", seen_at: T }] });
      configure(s.url);
      const r = await cli(db, ["sync"]);
      expect(r.code).toBe(1);
      expect(r.err).toContain("push reply");
      // Not one row of the batch is cleared, and nothing retries early.
      expect(count(db, "SELECT COUNT(*) AS n FROM sightings WHERE dirty > 0")).toBe(2);
      expect(count(db, "SELECT COUNT(*) AS n FROM trends WHERE dirty > 0")).toBe(1);
      expect(Number(syncGetValue(db, "next_try"))).toBeGreaterThan(now() + 280);
      expect(syncGetValue(db, "last_push")).toBeNull();
    } finally { s.stop(); }
  });

  test("a change made while its row is uploading stays dirty", async () => {
    const db = tempDb();
    let pushes = 0, inside: any = null;
    const s = stub((hit) => {
      if (hit.path === "/v1/ping") return ping;
      if (hit.path === "/v1/pull") return nothing;
      pushes++;
      // A capture lands while the push is in flight, as a fresh sighting would.
      if (pushes === 1) w(db, (d) => d.query("UPDATE sightings SET likes = 55, dirty = COALESCE(dirty, 0) + 1").run());
      if (pushes === 2) inside = q(db, (d) => d.query("SELECT likes, dirty FROM sightings").get() as any);
      return accepted(hit);
    });
    try {
      await initDb(db);
      point(db);
      host(db, { type: "ingest", v: "1.1.0", posts: [post({ id: "a", likes: 10 })] });
      configure(s.url);

      const first = JSON.parse((await cli(db, ["sync", "--json"])).out);
      // The acknowledgment cleared only the counter it read, so the newer change went again.
      expect(inside).toEqual({ likes: 55, dirty: 2 });
      expect(first.push.sightings).toBe(2);
      expect(s.pushes().map((p) => p.body.sightings[0].likes)).toEqual([10, 55]);
      expect(count(db, "SELECT COUNT(*) AS n FROM sightings WHERE dirty > 0")).toBe(0);
    } finally { s.stop(); }
  });
});

// ---------- pull limits ----------

describe("pull limits", () => {
  // A stub whose pull reply is fixed, with a push reply that accepts everything.
  function pullStub(page: (n: number) => any) {
    let pages = 0;
    return stub((hit) => {
      if (hit.path === "/v1/ping") return ping;
      if (hit.path === "/v1/pull") return { body: page(++pages) };
      return accepted(hit);
    });
  }
  const good = { ok: true, min_version: "1.1.0", next: 5, more: false,
    posts: [], sightings: [], trends: [], authors: [], searches: [] };
  const ready = async () => {
    const db = tempDb();
    await initDb(db);
    point(db);
    host(db, { type: "ingest", posts: [post({ id: "a" })] });
    return db;
  };
  const pulls = (s: ReturnType<typeof stub>) => s.hits.filter((h) => h.path === "/v1/pull").length;

  test("a page with more rows than the limit applies nothing", async () => {
    const db = await ready();
    const tooMany = Array.from({ length: 2001 }, (_, i) => ({ sid: `sid-${i}`, post_id: "a", seen_at: T,
      surface: "home", on_screen: 0 }));
    const s = pullStub(() => ({ ...good, sightings: tooMany }));
    try {
      configure(s.url);
      const r = await cli(db, ["sync"]);
      expect(r.code).toBe(1);
      expect(r.err).toContain("unexpected pull reply");
      expect(count(db, "SELECT COUNT(*) AS n FROM sightings WHERE mine = 0")).toBe(0);
      expect(syncGetValue(db, "cursor")).toBeNull();
    } finally { s.stop(); }
  });

  test("a page that is not the expected shape applies nothing", async () => {
    const db = await ready();
    const s = pullStub(() => ({ ...good, sightings: {} }));
    try {
      configure(s.url);
      expect((await cli(db, ["sync"])).code).toBe(1);
      expect(syncGetValue(db, "cursor")).toBeNull();

      // A `more` page whose next does not move forward is refused the same way.
      const stuck = pullStub(() => ({ ...good, more: true, next: 0 }));
      try {
        w(db, (d) => d.query("DELETE FROM sync WHERE key IN ('cursor', 'next_try', 'error')").run());
        configure(stuck.url);
        const r = await cli(db, ["sync"]);
        expect(r.code).toBe(1);
        expect(r.err).toContain("unexpected pull reply");
        expect(syncGetValue(db, "cursor")).toBeNull();
      } finally { stuck.stop(); }
    } finally { s.stop(); }
  });

  test("a page over 16 MB is cut off while it is read", async () => {
    const db = await ready();
    const huge = "x".repeat(16 * 1024 * 1024 + 1024);
    const s = pullStub(() => ({ ...good, posts: [{ id: "9", text: huge, first_seen: T, last_seen: T }] }));
    try {
      configure(s.url);
      const r = await cli(db, ["sync"]);
      expect(r.code).toBe(1);
      expect(r.err).toContain("larger than 16 MB");
      expect(count(db, "SELECT COUNT(*) AS n FROM posts WHERE id = '9'")).toBe(0);
      expect(syncGetValue(db, "cursor")).toBeNull();
    } finally { s.stop(); }
  });

  test("a pull stops after 200 pages", async () => {
    const db = await ready();
    const s = pullStub((n) => ({ ...good, more: true, next: n }));
    try {
      configure(s.url);
      const r = await cli(db, ["sync"]);
      expect(r.code).toBe(1);
      expect(r.err).toContain("200 pages");
      expect(pulls(s)).toBe(200);
      expect(syncGetValue(db, "last_pull")).toBeNull();
    } finally { s.stop(); }
  });

  test("a pull never changes this machine's own rows", async () => {
    const db = tempDb();
    await initDb(db);
    point(db);
    host(db, { type: "ingest", v: "1.1.0", posts: [post({ id: "a", text: "local words", author: "me", likes: 100 })],
      trends: [{ name: "Mine", surface: "explore", seen_at: T }] });
    const sid = q(db, (d) => (d.query("SELECT sid FROM sightings").get() as any).sid);
    const tid = q(db, (d) => (d.query("SELECT tid FROM trends").get() as any).tid);
    const s = pullStub(() => ({ ...good, posts: [{ id: "a", author: "pool-author", text: "pool words",
      created_at: T - 9999, likes: 777, views: 42, replies: 5, reposts: 6, bookmarks: 7, first_seen: T - 500,
      last_seen: T + 500 }],
    sightings: [{ sid, post_id: "a", seen_at: T + 900, surface: "search", context: null, on_screen: 1, likes: 999 }],
    trends: [{ tid, seen_at: T + 900, surface: "explore", rank: 1, name: "Renamed" }] }));
    try {
      configure(s.url);
      expect((await cli(db, ["sync"])).code).toBe(0);
      // The words and the author are this machine's; counts and the seen window come from the pool.
      expect(q(db, (d) => d.query(`SELECT author, text, created_at, likes, views, first_seen, last_seen
        FROM posts WHERE id = 'a'`).get() as any))
        .toEqual({ author: "me", text: "local words", created_at: T - 7200, likes: 777, views: 42,
          first_seen: T - 500, last_seen: T + 500 });
      // This machine's own sighting and trend are left exactly as they were.
      expect(q(db, (d) => d.query("SELECT likes, mine, dirty FROM sightings WHERE sid = ?").get(sid) as any))
        .toEqual({ likes: 100, mine: 1, dirty: 0 });
      expect(q(db, (d) => d.query("SELECT name FROM trends WHERE tid = ?").get(tid) as any)).toEqual({ name: "Mine" });
      expect(count(db, "SELECT COUNT(*) AS n FROM sightings")).toBe(1);
    } finally { s.stop(); }
  });
});

// ---------- lease and failures ----------

describe("lease and failures", () => {
  test("one sync at a time", async () => {
    const db = point(tempDb());
    await initDb(db);
    const s = stub();
    try {
      configure(s.url);
      const d = new Database(db);
      try {
        // A live lease makes the next run skip without touching the network.
        syncSet(d, "lock_until", now() + 60);
        expect(await runSync(d)).toEqual({ ok: false, skipped: "busy" });
        expect(s.hits.length).toBe(0);

        // An expired lease is free to take.
        syncSet(d, "lock_until", now() - 1);
        const lease = takeLease(d);
        expect(lease).not.toBeNull();
        expect(takeLease(d)).toBeNull();
        expect(Number(syncGet(d, "lock_until"))).toBeGreaterThan(now() + 100);
        lease!.release();
        expect(syncGet(d, "lock_until")).toBeNull();
      } finally { d.close(); }
    } finally { s.stop(); }
  });

  test("a failure backs off and does not retry early", async () => {
    const db = tempDb();
    const s = stub(() => ({ status: 500, body: { ok: false, error: "server error", min_version: "1.1.0" } }));
    try {
      await initDb(db);
      point(db);
      host(db, { type: "ingest", v: "1.1.0", posts: [post({ id: "a" })] });
      configure(s.url);

      const first = await cli(db, ["sync"]);
      expect(first.code).toBe(1);
      expect(first.err).toContain("server error");
      expect(s.hits.length).toBe(1);
      const state = q(db, (d) => ({ next: Number((d.query("SELECT value FROM sync WHERE key = 'next_try'").get() as any).value),
        error: (d.query("SELECT value FROM sync WHERE key = 'error'").get() as any).value }));
      expect(state.next).toBeGreaterThan(now() + 280);
      expect(state.next).toBeLessThan(now() + 320);
      expect(state.error).toContain("server error");

      const second = await cli(db, ["sync"]);
      expect(second.code).toBe(1);
      expect(second.err).toContain("waiting");
      expect(s.hits.length).toBe(1);
      // The row still waits to upload, and status says so.
      expect(count(db, "SELECT COUNT(*) AS n FROM sightings WHERE dirty > 0")).toBe(1);
      const status = JSON.parse((await cli(db, ["status", "--json"])).out).sync;
      expect(status).toMatchObject({ configured: true, pending: 1 });
      expect(status.error).toContain("server error");
    } finally { s.stop(); }
  });

  test("a 426 asks for an update and a 401 blocks sync", async () => {
    const db = tempDb();
    let status = 426;
    const s = stub((hit) => {
      if (status === 426) return { status: 426, body: { ok: false, error: "client too old", min_version: "1.2.0" } };
      if (status === 401) return { status: 401, body: { ok: false, error: "bad token", min_version: "1.1.0" } };
      if (status === 403) return { status: 403, body: { ok: false, error: "banned", min_version: "1.1.0" } };
      return hit.path === "/v1/ping" ? ping : hit.path === "/v1/pull" ? nothing : accepted(hit);
    });
    try {
      await initDb(db);
      point(db);
      host(db, { type: "ingest", v: "1.1.0", posts: [post({ id: "a" })] });
      configure(s.url);

      expect((await cli(db, ["sync"])).code).toBe(1);
      expect(syncGetValue(db, "update_needed")).toBe("1.2.0");
      const r = JSON.parse((await cli(db, ["status", "--json"])).out).sync;
      expect(r.update_needed).toBe(true);
      expect((await cli(db, ["status"])).out).toContain("update-needed");

      // Clear the backoff and let the token be refused instead.
      w(db, (d) => d.query("DELETE FROM sync WHERE key IN ('next_try', 'update_needed')").run());
      status = 401;
      expect((await cli(db, ["sync"])).code).toBe(1);
      expect(syncGetValue(db, "blocked")).toBe("401");

      const before = s.hits.length;
      expect((await cli(db, ["sync"])).err).toContain("blocked");
      expect(s.hits.length).toBe(before);

      // The server takes the token again, and connecting clears the block.
      status = 200;
      expect((await cli(db, ["connect", s.url], "good\n")).code).toBe(0);
      expect(syncGetValue(db, "blocked")).toBeNull();
      expect((await cli(db, ["sync"])).code).toBe(0);
      expect(count(db, "SELECT COUNT(*) AS n FROM sightings WHERE dirty > 0")).toBe(0);

      // 403 means banned, and blocks the same way.
      host(db, { type: "ingest", v: "1.1.0", posts: [post({ id: "b" })] });
      w(db, (d) => syncSet(d, "blocked", null));
      status = 403;
      expect((await cli(db, ["sync"])).code).toBe(1);
      expect(syncGetValue(db, "blocked")).toBe("403");
    } finally { s.stop(); }
  });

  test("a request that never answers times out", async () => {
    const db = point(tempDb());
    await initDb(db);
    const s = stub(() => new Promise<Reply>(() => {}));
    try {
      host(db, { type: "ingest", v: "1.1.0", posts: [post({ id: "a" })] });
      configure(s.url);
      const d = new Database(db);
      try {
        const started = Date.now();
        const r = await runSync(d, { timeoutMs: 200 });
        expect(r.ok).toBe(false);
        expect(String(r.error)).toContain("timed out");
        expect(Date.now() - started).toBeLessThan(5000);
        expect(Number(syncGet(d, "next_try"))).toBeGreaterThan(now() + 280);
      } finally { d.close(); }
    } finally { s.stop(); }
  });
});

// ---------- connect, disconnect ----------

describe("connect and disconnect", () => {
  test("the server is the default pool unless a url is given", () => {
    // No network here: this only picks and checks the address.
    expect(resolveServer()).toBe("https://pool.seth-rose.dev");
    expect(resolveServer("")).toBe("https://pool.seth-rose.dev");
    expect(resolveServer("   ")).toBe("https://pool.seth-rose.dev");
    expect(resolveServer("https://pool.test/")).toBe("https://pool.test");
    expect(resolveServer(" http://127.0.0.1:3000/ ")).toBe("http://127.0.0.1:3000");
    expect(() => resolveServer("http://example.com")).toThrow(/https/);
    expect(() => resolveServer("not a url")).toThrow(/bad server url/);
  });

  test("https is required except for this machine", async () => {
    expect(() => baseUrl("http://example.com")).toThrow(/https/);
    expect(() => baseUrl("http://example.com:8080/x")).toThrow(/https/);
    expect(() => baseUrl("ftp://example.com")).toThrow(/https/);
    expect(() => baseUrl("not a url")).toThrow(/bad server url/);
    expect(() => baseUrl("https://pool.test/?a=1")).toThrow(/query/);
    expect(baseUrl("http://127.0.0.1:3000/")).toBe("http://127.0.0.1:3000");
    expect(baseUrl("http://localhost:8787")).toBe("http://localhost:8787");
    expect(baseUrl("https://pool.test/")).toBe("https://pool.test");

    const db = tempDb();
    const r = await cli(db, ["connect", "http://example.com"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("https");
    expect(existsSync(join(dirname(db), "config.json"))).toBe(false);
  });

  test("the token is read from stdin only, and the file is owner-only", async () => {
    const db = tempDb();
    const s = stub();
    try {
      await initDb(db);
      point(db);
      const r = await cli(db, ["connect", s.url], "piped-secret-token\n");
      expect(r.code).toBe(0);
      expect(r.out).toContain("connected");
      expect(r.out).toContain("user=seth");
      expect(`${r.out}${r.err}`).not.toContain("piped-secret-token");
      expect(s.hits.length).toBe(1);
      expect(s.hits[0].token).toBe("Bearer piped-secret-token");

      const cfg = JSON.parse(readFileSync(configPath(), "utf8"));
      expect(cfg).toEqual({ server: s.url, token: "piped-secret-token" });
      // Windows has no POSIX modes, so the 0600 check only means something elsewhere.
      if (process.platform !== "win32") expect(statSync(configPath()).mode & 0o777).toBe(0o600);
      // The file is written in its own folder and renamed into place, so no temporary copy is left.
      expect(readdirSync(dirname(configPath())).filter((f) => f !== "config.json" && f.startsWith(".config")))
        .toEqual([]);

      // There is no --token flag any more, and an empty stdin is not a token.
      expect((await cli(db, ["connect", s.url, "--token", "flag-token"])).code).toBe(1);
      expect(JSON.parse(readFileSync(configPath(), "utf8")).token).toBe("piped-secret-token");

      expect((await cli(db, ["disconnect"])).out).toBe("disconnected");
      expect(() => readFileSync(configPath())).toThrow();
      expect((await cli(db, ["disconnect"])).out).toBe("not connected");

      expect((await cli(db, ["status"])).out).toContain("sync off");
    } finally { s.stop(); }
  });

  test("connect and disconnect never run over a sync", async () => {
    const db = tempDb();
    const s = stub();
    try {
      await initDb(db);
      point(db);
      configure(s.url);
      w(db, (d) => syncSet(d, "lock_until", now() + 60));

      const connect = await cli(db, ["connect", s.url], "another-token\n");
      expect(connect.code).toBe(1);
      expect(connect.err).toContain("a sync is running, try again in a moment");
      expect(s.hits.length).toBe(0);
      expect(JSON.parse(readFileSync(configPath(), "utf8")).token).toBe("test-token");

      const disconnect = await cli(db, ["disconnect"]);
      expect(disconnect.code).toBe(1);
      expect(disconnect.err).toContain("a sync is running, try again in a moment");
      expect(existsSync(configPath())).toBe(true);

      // With the lease free, both work.
      w(db, (d) => syncSet(d, "lock_until", null));
      expect((await cli(db, ["disconnect"])).out).toBe("disconnected");
    } finally { s.stop(); }
  });

  test("connecting to a different server starts the pull from the beginning", async () => {
    const db = tempDb();
    const a = stub(), b = stub();
    try {
      await initDb(db);
      point(db);
      configure(a.url);
      w(db, (d) => syncSet(d, "cursor", 42));
      expect((await cli(db, ["connect", b.url], "tok\n")).code).toBe(0);
      expect(syncGetValue(db, "cursor")).toBeNull();
      expect(syncGetValue(db, "server")).toBe(b.url);
      // The same server keeps its place.
      w(db, (d) => syncSet(d, "cursor", 42));
      expect((await cli(db, ["connect", b.url], "tok\n")).code).toBe(0);
      expect(syncGetValue(db, "cursor")).toBe("42");
    } finally { a.stop(); b.stop(); }
  });

  test("a sync stops without writing when the server changes under it", async () => {
    const db = tempDb();
    const other = stub();
    const s = stub((hit) => {
      if (hit.path === "/v1/push") {
        // Another connect takes over while the push is in flight.
        configure(other.url, "other-token");
        return accepted(hit);
      }
      return hit.path === "/v1/ping" ? ping : nothing;
    });
    try {
      await initDb(db);
      point(db);
      host(db, { type: "ingest", v: "1.1.0", posts: [post({ id: "a" })] });
      configure(s.url);
      const r = await cli(db, ["sync"]);
      expect(r.code).toBe(1);
      expect(r.err).toContain("server changed");
      // Nothing is cleared and no progress is written against the new server.
      expect(count(db, "SELECT COUNT(*) AS n FROM sightings WHERE dirty > 0")).toBe(1);
      expect(syncGetValue(db, "cursor")).toBeNull();
      expect(syncGetValue(db, "last_push")).toBeNull();
      expect(syncGetValue(db, "last_pull")).toBeNull();
      expect(JSON.parse(readFileSync(configPath(), "utf8")).server).toBe(other.url);
    } finally { s.stop(); other.stop(); }
  });
});

// ---------- read commands ----------

describe("read commands", () => {
  test("a read command never waits on the pool", async () => {
    const db = tempDb();
    const s = stub(() => new Promise<Reply>(() => {}));
    try {
      await initDb(db);
      point(db);
      host(db, { type: "ingest", v: "1.1.0", posts: [post({ id: "a", text: "saved before the pool went quiet" })] });
      configure(s.url);
      const started = Date.now();
      const r = await cli(db, ["today"]);
      expect(r.code).toBe(0);
      expect(r.out).toContain("saved before the pool went quiet");
      expect(Date.now() - started).toBeLessThan(1000);
    } finally { s.stop(); }
  });
});

// ---------- rule zero ----------

describe("no config", () => {
  test("nothing syncs and no network call is made", async () => {
    const db = tempDb();
    const s = stub();
    try {
      await initDb(db);
      point(db);
      host(db, { type: "ingest", v: "1.1.0", posts: [post({ id: "a" })] });
      // Only the address is known to the host; there is no config.json.
      expect((await cli(db, ["sync"])).code).toBe(1);
      expect((await cli(db, ["sync"])).err).toContain("not connected");
      const quiet = await cli(db, ["sync", "--quiet"]);
      expect([quiet.out, quiet.err]).toEqual(["", ""]);
      expect(s.hits.length).toBe(0);
      expect(JSON.parse((await cli(db, ["status", "--json"])).out).sync.configured).toBe(false);
      // Captures still carry on and are left uploadable for later.
      expect(count(db, "SELECT COUNT(*) AS n FROM sightings WHERE dirty = 1")).toBe(1);
      expect((await cli(db, ["today"])).code).toBe(0);
    } finally { s.stop(); }
  });
});
