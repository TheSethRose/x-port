// X-Port host tests. Every test gets its own XPORT_DB in the OS temp dir.
import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeTemp } from "./testkit.ts";

const BUN = process.execPath;
const NOW = Math.floor(Date.now() / 1000);
const MIDNIGHT = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return Math.floor(d.getTime() / 1000); })();
// Anchor fixtures a little before now so they land in today's local day.
const T = Math.max(NOW - 1800, MIDNIGHT + 60);
const SCRIPT = join(import.meta.dir, "xport.ts");

function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), "xport-test-"));
  const db = join(dir, "xport.db");
  temps.push({ dir, db });
  return db;
}

// Nothing here starts a detached sync (no config.json exists), so this only retries a locked file.
const temps: { dir: string; db: string }[] = [];
afterEach(async () => {
  for (const t of temps.splice(0)) await removeTemp(t.dir, t.db);
});

function frame(obj: any): Uint8Array {
  const body = new TextEncoder().encode(JSON.stringify(obj));
  const out = new Uint8Array(4 + body.length);
  new DataView(out.buffer).setUint32(0, body.length, true);
  out.set(body, 4);
  return out;
}

function host(dbPath: string, msg: any) {
  const r = Bun.spawnSync([BUN, SCRIPT, "host"], {
    env: { ...process.env, XPORT_DB: dbPath },
    stdin: frame(msg),
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = Buffer.from(r.stdout as Uint8Array);
  if (out.length < 4) throw new Error(`short reply: ${out.toString()} ${r.stderr}`);
  const len = out.readUInt32LE(0);
  return { reply: JSON.parse(out.subarray(4, 4 + len).toString("utf8")), stdout: out, stderr: Buffer.from(r.stderr as Uint8Array).toString() };
}

function cli(dbPath: string, args: string[]) {
  const r = Bun.spawnSync([BUN, SCRIPT, ...args], {
    env: { ...process.env, XPORT_DB: dbPath },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: r.exitCode ?? -1,
    out: Buffer.from(r.stdout as Uint8Array).toString("utf8").trim(),
    err: Buffer.from(r.stderr as Uint8Array).toString("utf8").trim(),
  };
}

function read<T>(dbPath: string, fn: (db: Database) => T): T {
  const db = new Database(dbPath, { readonly: true });
  try { db.exec("PRAGMA busy_timeout = 5000"); return fn(db); } finally { db.close(); }
}

const count = (dbPath: string, sql: string, ...p: any[]) =>
  read(dbPath, (db) => Number((db.query(sql).get(...(p as any[])) as any)?.n ?? 0));

function post(over: any = {}) {
  return {
    id: "19abc", author: "seth", author_name: "Seth", verified: 1, text: "hello world about ai agents",
    text_cut: 0, lang: "en", created_at: T - 7200, kind: "post", surface: "home", context: null,
    on_screen: 0, replies: 4, reposts: 2, likes: 100, bookmarks: 3, views: 5000,
    seen_at: T, ...over,
  };
}

describe("schema", () => {
  test("status creates the database and every table", () => {
    const db = tempDb();
    const r = cli(db, ["status"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("posts=0");
    const tables = read(db, (d) => (d.query("SELECT name FROM sqlite_master WHERE type IN ('table','trigger')").all() as any[]).map((x) => x.name));
    for (const t of ["posts", "sightings", "trends", "authors", "health", "posts_fts", "posts_ai", "posts_au"]) {
      expect(tables).toContain(t);
    }
    expect(read(db, (d) => String((d.query("PRAGMA journal_mode").get() as any).journal_mode))).toBe("wal");
  });
});

describe("ingest", () => {
  test("re-ingesting the same post dedupes", () => {
    const db = tempDb();
    expect(host(db, { type: "ingest", posts: [post()] }).reply).toEqual({ ok: true, today: 1 });
    host(db, { type: "ingest", posts: [post()] });
    expect(count(db, "SELECT COUNT(*) AS n FROM posts")).toBe(1);
    expect(count(db, "SELECT COUNT(*) AS n FROM sightings")).toBe(1);
  });

  test("a new sighting only after 30 minutes with changed counts", () => {
    const db = tempDb();
    const t = T;
    host(db, { type: "ingest", posts: [post({ seen_at: t, likes: 10 })] });
    host(db, { type: "ingest", posts: [post({ seen_at: t + 600, likes: 12 })] });
    expect(count(db, "SELECT COUNT(*) AS n FROM sightings")).toBe(1);
    expect(count(db, "SELECT likes AS n FROM sightings")).toBe(12);

    // 30+ minutes later and changed -> a new row
    host(db, { type: "ingest", posts: [post({ seen_at: t + 2500, likes: 30 })] });
    expect(count(db, "SELECT COUNT(*) AS n FROM sightings")).toBe(2);

    // 30+ minutes later and unchanged -> the latest row is updated in place
    host(db, { type: "ingest", posts: [post({ seen_at: t + 5000, likes: 30 })] });
    expect(count(db, "SELECT COUNT(*) AS n FROM sightings")).toBe(2);
    expect(count(db, "SELECT MAX(seen_at) AS n FROM sightings")).toBe(t + 5000);

    // a new surface or context always adds a row
    host(db, { type: "ingest", posts: [post({ seen_at: t + 5100, surface: "search", context: "ai" })] });
    expect(count(db, "SELECT COUNT(*) AS n FROM sightings")).toBe(3);
  });

  test("cut text never replaces full text", () => {
    const db = tempDb();
    host(db, { type: "ingest", posts: [post({ text: "the full text", text_cut: 0 })] });
    host(db, { type: "ingest", posts: [post({ text: "the full", text_cut: 1 })] });
    expect(read(db, (d) => (d.query("SELECT text, text_cut FROM posts").get() as any))).toEqual({ text: "the full text", text_cut: 0 });
    host(db, { type: "ingest", posts: [post({ text: "the full text, edited", text_cut: 0 })] });
    expect(read(db, (d) => (d.query("SELECT text FROM posts").get() as any).text)).toBe("the full text, edited");
  });

  test("null counts never overwrite known ones", () => {
    const db = tempDb();
    host(db, { type: "ingest", posts: [post({ likes: 50, views: 900 })] });
    host(db, { type: "ingest", posts: [post({ likes: null, views: null, replies: null })] });
    expect(read(db, (d) => (d.query("SELECT likes, views, replies FROM posts").get() as any))).toEqual({ likes: 50, views: 900, replies: 4 });
    expect(count(db, "SELECT likes AS n FROM sightings")).toBe(50);
  });

  test("on_screen and bookmarked only ever go up", () => {
    const db = tempDb();
    host(db, { type: "ingest", posts: [post({ on_screen: 1, bookmarked: 1, seen_at: T })] });
    host(db, { type: "ingest", posts: [post({ on_screen: 0, bookmarked: 0, seen_at: T + 3600 })] });
    expect(read(db, (d) => (d.query("SELECT bookmarked FROM posts").get() as any).bookmarked)).toBe(1);
    expect(count(db, "SELECT on_screen AS n FROM sightings")).toBe(1);
  });
});

describe("dirty counter", () => {
  test("every change adds one to dirty", () => {
    const db = tempDb(), v = "1.1.0";
    host(db, { type: "ingest", v, posts: [post({ id: "a", likes: 10, seen_at: T })] });
    expect(count(db, "SELECT dirty AS n FROM sightings")).toBe(1);
    host(db, { type: "ingest", v, posts: [post({ id: "a", likes: 11, seen_at: T + 600 })] });
    expect(count(db, "SELECT dirty AS n FROM sightings")).toBe(2);
    host(db, { type: "ingest", v, posts: [post({ id: "a", likes: 12, seen_at: T + 900 })] });
    expect(count(db, "SELECT dirty AS n FROM sightings")).toBe(3);
    // An old extension changes the row but does not make it download any sooner.
    host(db, { type: "ingest", posts: [post({ id: "a", likes: 13, seen_at: T + 1200 })] });
    expect(count(db, "SELECT dirty AS n FROM sightings")).toBe(3);

    host(db, { type: "ingest", v, trends: [{ name: "AI agents", surface: "explore", rank: 1, seen_at: T }] });
    host(db, { type: "ingest", v, trends: [{ name: "AI agents", surface: "explore", rank: 2, seen_at: T + 600 }] });
    expect(count(db, "SELECT dirty AS n FROM trends")).toBe(2);

    host(db, { type: "ingest", v, authors: [{ handle: "ann", followers: 1 }] });
    host(db, { type: "ingest", v, authors: [{ handle: "ann", followers: 2 }] });
    expect(count(db, "SELECT dirty AS n FROM authors")).toBe(2);
  });

  test("text and quote fields remember which capture set them", () => {
    const db = tempDb();
    const row = () => read(db, (d) => d.query("SELECT text, text_v, quote_author, quote_text, quote_v FROM posts").get() as any);
    // An old extension, then a versioned one that carries no text of its own.
    host(db, { type: "ingest", posts: [post({ text: "old words", quote_author: "bo", quote_text: "quoted words" })] });
    expect(row()).toMatchObject({ text: "old words", text_v: 0, quote_v: 0 });
    host(db, { type: "ingest", v: "1.1.0", posts: [post({ text: null, quote_author: null, quote_text: null, seen_at: T + 60 })] });
    expect(row()).toMatchObject({ text: "old words", text_v: 0, quote_v: 0 });

    // A versioned capture with text marks what it set.
    host(db, { type: "ingest", v: "1.1.0", posts: [post({ text: "new words", quote_author: "bo", quote_text: "quoted words", seen_at: T + 120 })] });
    expect(row()).toMatchObject({ text: "new words", text_v: 1, quote_v: 1 });

    // An old capture that replaces the text takes the mark away again.
    host(db, { type: "ingest", posts: [post({ text: "older words", quote_author: "bo", quote_text: "quoted words", seen_at: T + 180 })] });
    expect(row()).toMatchObject({ text: "older words", text_v: 0 });

    // A cut text never replaces a full one, so it leaves the mark alone.
    host(db, { type: "ingest", v: "1.1.0", posts: [post({ text: "older", text_cut: 1, quote_author: "bo", quote_text: "quoted words", seen_at: T + 240 })] });
    expect(row()).toMatchObject({ text: "older words", text_v: 0 });
  });
});

describe("search", () => {
  test("full-text finds an ingested post and follows text updates", () => {
    const db = tempDb();
    host(db, { type: "ingest", posts: [post({ text: "hello world about ai agents" })] });
    expect(JSON.parse(cli(db, ["search", "hello", "--json"]).out).length).toBe(1);
    host(db, { type: "ingest", posts: [post({ text: "goodbye moon", seen_at: T + 3600 })] });
    expect(JSON.parse(cli(db, ["search", "moon", "--json"]).out).length).toBe(1);
    expect(JSON.parse(cli(db, ["search", "hello", "--json"]).out).length).toBe(0);
  });
});

describe("trends and authors", () => {
  test("one trend row per name and surface per 30 minutes", () => {
    const db = tempDb();
    const t = T;
    host(db, { type: "ingest", trends: [{ name: "AI agents", surface: "explore", rank: 3, seen_at: t }] });
    host(db, { type: "ingest", trends: [{ name: "AI agents", surface: "explore", rank: 2, seen_at: t + 600 }] });
    expect(count(db, "SELECT COUNT(*) AS n FROM trends")).toBe(1);
    expect(count(db, "SELECT rank AS n FROM trends")).toBe(2);
    host(db, { type: "ingest", trends: [{ name: "AI agents", surface: "explore", rank: 1, seen_at: t + 2400 }] });
    expect(count(db, "SELECT COUNT(*) AS n FROM trends")).toBe(2);
    host(db, { type: "ingest", trends: [{ name: "AI agents", surface: "sidebar", rank: 5, seen_at: t + 600 }] });
    expect(count(db, "SELECT COUNT(*) AS n FROM trends")).toBe(3);
  });

  test("health adds to today's row and authors merge", () => {
    const db = tempDb();
    host(db, { type: "ingest", health: [{ surface: "home", drawn: 10, saved: 3, skipped: 2, failed: 1 }] });
    host(db, { type: "ingest", health: [{ surface: "home", drawn: 5, saved: 1, skipped: 0, failed: 2 }] });
    expect(read(db, (d) => (d.query("SELECT drawn, saved, skipped, failed FROM health").get() as any)))
      .toEqual({ drawn: 15, saved: 4, skipped: 2, failed: 3 });
    host(db, { type: "ingest", authors: [{ handle: "seth", followers: 900, bio: "builds" }] });
    host(db, { type: "ingest", authors: [{ handle: "seth", followers: null, name: "Seth" }] });
    expect(read(db, (d) => (d.query("SELECT name, followers FROM authors").get() as any))).toEqual({ name: "Seth", followers: 900 });
  });
});

describe("native messaging", () => {
  test("framed request gets exactly one framed reply", () => {
    const db = tempDb();
    const { reply, stdout, stderr } = host(db, { type: "ingest", posts: [post()] });
    expect(reply.ok).toBe(true);
    expect(stdout.length).toBe(4 + stdout.readUInt32LE(0));
    expect(stderr).toBe("");
    const panel = host(db, { type: "query", name: "panel" }).reply;
    expect(panel.ok).toBe(true);
    expect(panel.today.posts).toBe(1);
    expect(Array.isArray(panel.top)).toBe(true);
    const bad = host(db, { type: "nope" }).reply;
    expect(bad.ok).toBe(false);
    expect(String(bad.error)).toContain("unknown message type");
  });

  test("each side panel page gets its own payload", () => {
    const db = tempDb();
    host(db, { type: "ingest", posts: [post()] });
    const overview = host(db, { type: "query", name: "overview" }).reply;
    expect(overview.ok).toBe(true);
    expect(overview.today.posts).toBe(1);
    expect(overview.hourly.length).toBe(24);
    expect(overview.hourly.reduce((a: number, b: number) => a + b, 0)).toBe(1);
    expect(overview.totals.posts).toBe(1);
    expect(Array.isArray(overview.surfaces)).toBe(true);

    const ranked = host(db, { type: "query", name: "posts", by: "likes", since: "7d" }).reply;
    expect(ranked.mode).toBe("rank");
    expect(ranked.by).toBe("likes");
    expect(ranked.rows.length).toBe(1);
    // Unknown sort and window values fall back instead of reaching SQL.
    const safe = host(db, { type: "query", name: "posts", by: "x; drop", since: "99y", limit: 9999 }).reply;
    expect(safe.by).toBe("speed");
    expect(safe.since).toBe("24h");

    const word = String(ranked.rows[0].text).match(/[a-z0-9_]{3,}/i)![0];
    const found = host(db, { type: "query", name: "posts", q: word }).reply;
    expect(found.mode).toBe("search");
    expect(found.rows.length).toBe(1);
    expect(host(db, { type: "query", name: "posts", q: "zzzznotthere" }).reply.rows.length).toBe(0);

    const trends = host(db, { type: "query", name: "trends", since: "7d" }).reply;
    expect(trends.ok).toBe(true);
    expect(Array.isArray(trends.trends)).toBe(true);
    expect(Array.isArray(trends.rising)).toBe(true);

    const capture = host(db, { type: "query", name: "capture" }).reply;
    expect(capture.totals.sightings).toBe(1);
    expect(capture.recent.length).toBe(1);
  });

  test("the posts page searches, filters and sorts in one query", () => {
    const db = tempDb();
    host(db, { type: "ingest", posts: [
      post({ id: "1", author: "ann", kind: "post", likes: 10, views: 2000, replies: 9, text: "agents ship fast" }),
      post({ id: "2", author: "ann", kind: "reply", likes: 50, views: 1000, replies: 1, text: "agents again", media: "photo" }),
      post({ id: "3", author: "bob", kind: "quote", likes: 30, views: 3000, replies: 5, text: "agents and links", links: "github.com" }),
      post({ id: "4", author: "bob", kind: "post", likes: 99, views: 9000, text: "old agents news", created_at: T - 10 * 86400, media: "video" }),
    ] });
    const ask = (over: any) => host(db, { type: "query", name: "posts", since: "7d", ...over }).reply;
    const ids = (r: any) => r.rows.map((x: any) => x.id).join(",");

    // The window follows the post's own date, and "all" lifts it.
    expect(ids(ask({ by: "likes" }))).toBe("2,3,1");
    expect(ids(ask({ by: "likes", since: "all" }))).toBe("4,2,3,1");
    // Search keeps the chosen sort and direction.
    expect(ids(ask({ q: "agents", by: "replies" }))).toBe("1,3,2");
    expect(ids(ask({ q: "agents", by: "likes", dir: "asc" }))).toBe("1,3,2");
    // "@handle" narrows to an author and combines with words and filters.
    expect(ids(ask({ q: "@ANN", by: "likes" }))).toBe("2,1");
    expect(ids(ask({ q: "@ann again" }))).toBe("2");
    expect(ids(ask({ q: "@ann", kind: "post" }))).toBe("1");
    expect(ids(ask({ kind: "quote" }))).toBe("3");
    expect(ids(ask({ format: "photo" }))).toBe("2");
    expect(ids(ask({ format: "video", since: "all" }))).toBe("4");
    expect(ids(ask({ format: "link" }))).toBe("3");
    expect(ids(ask({ format: "text" }))).toBe("1");
    expect(ids(ask({ surface: "home", by: "likes" }))).toBe("2,3,1");
    expect(ask({ surface: "search" }).total).toBe(0);
    // Unknown filter values are ignored instead of reaching SQL.
    expect(ask({ kind: "x'; drop", format: "nope", surface: "nowhere" }).total).toBe(3);

    // The summary covers every match, not only the rows returned.
    const cut = ask({ by: "likes", limit: 1 });
    expect(cut.rows.length).toBe(1);
    expect(cut.total).toBe(3);
    expect(cut.stats.median_likes).toBe(30);
    expect(cut.stats.median_views).toBe(2000);
    expect(cut.stats.rate).toBeCloseTo(90 / 6000, 6);
  });

  // Chrome keeps the pipe open until the host replies, so the host must not wait for end-of-input.
  test("replies and exits while stdin stays open", async () => {
    const proc = Bun.spawn([BUN, SCRIPT, "host"], {
      env: { ...process.env, XPORT_DB: tempDb() },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    proc.stdin.write(frame({ type: "query", name: "panel" }));
    proc.stdin.flush();
    const timer = setTimeout(() => proc.kill(), 5000);
    const out = Buffer.from(await new Response(proc.stdout).arrayBuffer());
    const code = await proc.exited;
    clearTimeout(timer);
    expect(code).toBe(0);
    expect(out.length).toBe(4 + out.readUInt32LE(0));
    expect(JSON.parse(out.subarray(4).toString("utf8")).ok).toBe(true);
  });
});

describe("prune and sql", () => {
  test("prune removes old posts, sightings and FTS rows", () => {
    const db = tempDb();
    const old = Math.floor(Date.now() / 1000) - 400 * 86400;
    host(db, { type: "ingest", posts: [post({ id: "old1", seen_at: old, created_at: old, text: "ancient post" }), post()] });
    expect(count(db, "SELECT COUNT(*) AS n FROM posts")).toBe(2);
    const r = cli(db, ["prune", "--older-than", "180d", "--yes"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("posts=1");
    expect(count(db, "SELECT COUNT(*) AS n FROM posts")).toBe(1);
    expect(count(db, "SELECT COUNT(*) AS n FROM sightings WHERE post_id = 'old1'")).toBe(0);
    expect(count(db, "SELECT COUNT(*) AS n FROM posts_fts WHERE posts_fts MATCH 'ancient'")).toBe(0);
  });

  test("sql is read-only", () => {
    const db = tempDb();
    host(db, { type: "ingest", posts: [post()] });
    const sel = cli(db, ["sql", "SELECT COUNT(*) AS n FROM posts"]);
    expect(sel.code).toBe(0);
    expect(sel.out).toContain("1");
    const del = cli(db, ["sql", "DELETE FROM posts"]);
    expect(del.code).not.toBe(0);
    expect(del.err).toContain("read-only");
    expect(count(db, "SELECT COUNT(*) AS n FROM posts")).toBe(1);
  });
});

describe("commands", () => {
  test("rate ranking ignores posts with too few views", () => {
    const db = tempDb();
    const t = Math.floor(Date.now() / 1000) - 3600;
    host(db, {
      type: "ingest",
      posts: [
        post({ id: "tiny", text: "one like on five views", likes: 1, views: 5, seen_at: t, created_at: t - 7200 }),
        post({ id: "real", text: "landed with a real audience", likes: 300, views: 6000, seen_at: t, created_at: t - 7200 }),
      ],
    });
    const rows = JSON.parse(cli(db, ["top", "--by", "rate", "--json"]).out);
    expect(rows[0].id).toBe("real");
    expect(rows.find((r: any) => r.id === "tiny").rate).toBeNull();
  });

  test("topics need several authors, prefer phrases and can follow one Home tab", () => {
    const db = tempDb();
    const t = Math.floor(Date.now() / 1000) - 3600;
    const p = (id: string, author: string, text: string, over: any = {}) =>
      post({ id, author, text, seen_at: t, created_at: t - 7200, ...over });
    host(db, {
      type: "ingest",
      posts: [
        p("1", "ana", "vector search is great work"),
        p("2", "ben", "tried vector search for real work", { context: "AI" }),
        p("3", "cy", "vector databases need real work", { context: "AI" }),
        // One author repeating a term is not a topic.
        p("4", "dee", "quantum llamas everywhere"),
        p("5", "dee", "quantum llamas again"),
        // A quoted post is someone else's words.
        p("6", "eve", "agreed", { quote_text: "zebra crossing rules" }),
        p("7", "fay", "same", { quote_text: "zebra crossing rules" }),
        p("8", "gus", "one agent"), p("9", "hal", "many agents"), p("10", "ivy", "an agent again"),
      ],
    });
    const rows = JSON.parse(cli(db, ["topics", "--json", "--limit", "50"]).out);
    const terms = rows.map((r: any) => r.term);
    expect(terms[0]).toBe("phrase:vector search");
    expect(rows[0]).toMatchObject({ posts: 2, authors: 2 });
    // "vector" is in 3 posts and "vector search" covers 2 of them, so the phrase stands for it.
    expect(terms).not.toContain("word:vector");
    expect(terms).not.toContain("word:work");
    expect(terms).not.toContain("phrase:real work");
    expect(terms.some((x: string) => x.includes("quantum") || x.includes("zebra"))).toBe(false);
    expect(rows.find((r: any) => r.term === "word:agent")).toMatchObject({ posts: 3, authors: 3 });
    expect(terms).not.toContain("word:agents");

    const ai = JSON.parse(cli(db, ["topics", "--json", "--context", "ai"]).out).map((r: any) => r.term);
    expect(ai).not.toContain("phrase:vector search");
    const top = JSON.parse(cli(db, ["top", "--json", "--context", "AI"]).out).map((r: any) => r.id).sort();
    expect(top).toEqual(["2", "3"]);
  });

  test("the posts page narrows top posts to one saved ranking", () => {
    const db = tempDb();
    const t = Math.floor(Date.now() / 1000) - 3600;
    const p = (id: string, surface: string, context: string | null) =>
      post({ id, author: "a" + id, text: "post " + id, surface, context, seen_at: t, created_at: t - 7200 });
    const likes = "24h · likes · USA", replies = "24h · replies · USA";
    host(db, { type: "ingest", posts: [
      p("1", "top_posts", likes), p("2", "top_posts", likes), p("3", "top_posts", replies),
      // Saved before rankings were recorded, and a Home post: neither is a ranking.
      p("4", "top_posts", null), p("5", "home", "For you"),
    ] });
    const ask = (over: any = {}) => host(db, { type: "query", name: "posts", since: "all", by: "new", ...over }).reply;
    const ids = (r: any) => r.rows.map((x: any) => x.id).sort();

    const top = ask({ surface: "top_posts" });
    expect(top.contexts).toEqual([likes, replies]);
    expect(top.context).toBe("");
    expect(ids(top)).toEqual(["1", "2", "3", "4"]);

    const one = ask({ surface: "top_posts", context: replies });
    expect(one.context).toBe(replies);
    expect(ids(one)).toEqual(["3"]);
    expect(one.total).toBe(1);

    // A ranking that was never saved is ignored, and other pages offer none.
    expect(ask({ surface: "top_posts", context: "7d · quotes · USA" }).total).toBe(4);
    const home = ask({ surface: "home", context: likes });
    expect(home.contexts).toEqual([]);
    expect(ids(home)).toEqual(["5"]);
  });

  test("the trends page narrows rising terms by kind and Home tab", () => {
    const db = tempDb();
    const t = Math.floor(Date.now() / 1000) - 3600;
    const p = (id: string, author: string, text: string, context: string) =>
      post({ id, author, text, context, seen_at: t, created_at: t - 7200 });
    host(db, { type: "ingest", posts: [
      p("1", "ana", "vector search wins", "Following"), p("2", "ben", "vector search again", "Following"),
      p("3", "cy", "#buildinpublic today", "AI"), p("4", "dee", "#buildinpublic tonight", "AI"),
      p("5", "eve", "#buildinpublic tomorrow", "Following"),
    ] });
    const ask = (over: any = {}) => host(db, { type: "query", name: "trends", ...over }).reply;
    const terms = (r: any) => r.rising.map((x: any) => x.term);

    const all = ask();
    // Home tabs come back most-seen first, for the panel's filter.
    expect(all.contexts).toEqual(["Following", "AI"]);
    expect(terms(all)).toContain("phrase:vector search");
    expect(terms(all)).toContain("hashtag:#buildinpublic");
    expect(all.rising[0]).toHaveProperty("kind");

    expect(terms(ask({ kind: "hashtag" }))).toEqual(["hashtag:#buildinpublic"]);
    expect(terms(ask({ kind: "phrase" }))).toEqual(["phrase:vector search"]);
    // The tab matches without regard to case and comes back in its saved spelling.
    const ai = ask({ context: "ai" });
    expect(ai.context).toBe("AI");
    expect(terms(ai)).toEqual(["hashtag:#buildinpublic"]);
    expect(ai.rising[0]).toMatchObject({ posts: 2, authors: 2 });
    // Unknown values are dropped instead of reaching SQL.
    const safe = ask({ kind: "x'; drop", context: "nowhere" });
    expect(safe.kind).toBe("");
    expect(safe.context).toBe("");
    expect(terms(safe)).toEqual(terms(all));
  });

  test("today and topics run on real rows", () => {
    const db = tempDb();
    const t = Math.floor(Date.now() / 1000) - 3600;
    host(db, {
      type: "ingest",
      posts: [
        post({ id: "a", text: "local llm agents are useful", likes: 200, seen_at: t, created_at: t - 7200 }),
        post({ id: "b", author: "ana", text: "local llm agents are cheap now", likes: 20, seen_at: t, created_at: t - 7200, surface: "search", context: "llm" }),
      ],
      trends: [{ name: "Local LLMs", surface: "explore", rank: 1, seen_at: t }],
    });
    const today = cli(db, ["today"]);
    expect(today.code).toBe(0);
    expect(today.out).toContain("fastest");
    expect(today.out).toContain("llm");
    const topics = cli(db, ["topics", "--limit", "5"]);
    expect(topics.code).toBe(0);
    expect(topics.out).toContain("phrase:local llm");
    expect(topics.out).toContain("authors=2");
    expect(cli(db, ["top", "--by", "speed"]).code).toBe(0);
    expect(cli(db, ["author", "seth"]).out).toContain("@seth");
    expect(cli(db, ["thread", "a"]).code).toBe(0);
    expect(cli(db, ["trends"]).out).toContain("Local LLMs");
    expect(cli(db, ["schema"]).out).toContain("posts:");
  });

  test("a trend carries the number of saved posts its search finds", () => {
    const db = tempDb();
    const t = Math.floor(Date.now() / 1000) - 3600;
    host(db, {
      type: "ingest",
      posts: [
        post({ id: "a", text: "local llm agents are useful", seen_at: t, created_at: t - 7200 }),
        post({ id: "b", author: "ana", text: "a local llm on a laptop", seen_at: t, created_at: t - 40 * 86400 }),
      ],
      trends: [
        { name: "Local LLM", surface: "explore", rank: 1, seen_at: t },
        { name: "Raiders", surface: "explore", rank: 2, seen_at: t },
        { name: "日本", surface: "explore", rank: 3, seen_at: t },
      ],
    });
    const trends = host(db, { type: "query", name: "trends" }).reply.trends;
    const posts = (name: string) => trends.find((x: any) => x.name === name).posts;
    expect(posts("Local LLM")).toBe(2);
    expect(posts("Raiders")).toBe(0);
    expect(posts("日本")).toBe(0);
    // Same number the Posts tab shows for that search over all time.
    expect(host(db, { type: "query", name: "posts", q: "Local LLM", since: "all" }).reply.total).toBe(2);
  });

  test("today's fastest posts use the post date, like the posts page", () => {
    const db = tempDb();
    const t = Math.floor(Date.now() / 1000) - 600;
    host(db, {
      type: "ingest",
      posts: [
        post({ id: "old", text: "written last week, saved today", likes: 9000, seen_at: t, created_at: t - 6 * 86400 }),
        post({ id: "new", author: "ana", text: "written this morning", likes: 50, seen_at: t, created_at: t - 7200 }),
      ],
    });
    const top = host(db, { type: "query", name: "overview" }).reply.top.map((r: any) => r.id);
    expect(top).toEqual(["new"]);
    const rows = host(db, { type: "query", name: "posts", by: "speed", since: "24h" }).reply.rows.map((r: any) => r.id);
    expect(rows.slice(0, 3)).toEqual(top);
  });
});

describe("projected views", () => {
  test("a young post is scaled by the growth of posts read at two ages", () => {
    const db = tempDb(), H = 3600;
    // A post created `age` hours ago, read when it was `at` hours old.
    const read = (id: string, age: number, at: number, views: number) =>
      post({ id, author: "ana", created_at: T - age * H, seen_at: T - (age - at) * H, views });
    const peers = ["p1", "p2", "p3"];
    host(db, { type: "ingest", posts: peers.map((id) => read(id, 60, 10, 1000)) });
    host(db, { type: "ingest", posts: peers.map((id) => read(id, 60, 50, 2000)) });
    host(db, { type: "ingest", posts: [read("young", 10, 10, 300), read("fresh", 1, 1, 9000)] });

    const rows = JSON.parse(cli(db, ["top", "--by", "projected", "--since", "30d", "--json"]).out);
    const byId = Object.fromEntries(rows.map((r: any) => [r.id, r]));
    // Peers doubled between 10 and 50 hours old, so a 10-hour reading is taken as half way.
    expect(byId.young.projected).toBeCloseTo(600);
    expect(byId.young.estimated).toBe(true);
    // A post already past 48 hours keeps its real count.
    expect(byId.p1.projected).toBe(2000);
    expect(byId.p1.estimated).toBe(false);
    // No post was read at 1 hour old and again later, so that bin keeps the built-in share.
    expect(byId.fresh.projected).toBeCloseTo(9000 / 0.2175);
    expect(byId.fresh.estimated).toBe(true);
    expect(rows.map((r: any) => r.id)).toEqual(["fresh", "p1", "p2", "p3", "young"]);

    const panel = host(db, { type: "query", name: "posts", by: "projected", since: "24h" }).reply;
    expect(panel.by).toBe("projected");
    expect(panel.rows.map((r: any) => r.id)).toEqual(["fresh", "young"]);
  });

  test("a reading under 2 hours old gets a rough estimate, and the post query returns its readings", () => {
    const db = tempDb(), H = 3600;
    const read = (id: string, age: number, at: number, views: number) =>
      post({ id, author: "ana", created_at: T - age * H, seen_at: T - (age - at) * H, views });
    const peers = ["p1", "p2", "p3"];
    host(db, { type: "ingest", posts: peers.map((id) => read(id, 60, 1, 100)) });
    host(db, { type: "ingest", posts: peers.map((id) => read(id, 60, 50, 2000)) });
    host(db, { type: "ingest", posts: [read("fresh", 1, 1, 50)] });

    const fresh = host(db, { type: "query", name: "post", id: "fresh" }).reply;
    // Peers grew 20 times between 1 and 50 hours old.
    expect(fresh.row.projected).toBeCloseTo(1000);
    expect(fresh.row.estimated).toBe(true);
    expect(fresh.row.rough).toBe(true);

    const peer = host(db, { type: "query", name: "post", id: "p1" }).reply;
    expect(peer.row.rough).toBe(false);
    expect(peer.row.views).toBe(2000);
    expect(peer.readings.map((r: any) => r.views)).toEqual([100, 2000]);

    expect(host(db, { type: "query", name: "post", id: "missing" }).reply).toMatchObject({ ok: true, row: null, readings: [] });
  });

  test("with no post read at two ages, the built-in curve still estimates a young post", () => {
    const db = tempDb(), H = 3600;
    host(db, { type: "ingest", posts: [
      post({ id: "old", created_at: T - 60 * H, views: 700 }),
      post({ id: "mid", created_at: T - 10 * H, views: 900 }),
    ] });
    const rows = JSON.parse(cli(db, ["top", "--by", "projected", "--since", "30d", "--json"]).out);
    expect(rows.map((r: any) => r.id)).toEqual(["mid", "old"]);
    // A 10-hour reading is 63.3% of the way there by the built-in curve.
    expect(rows[0].projected).toBeCloseTo(900 / 0.6328);
    expect(rows[0].estimated).toBe(true);
    // A post already past 48 hours keeps its real count.
    expect(rows[1].projected).toBe(700);
    expect(rows[1].estimated).toBe(false);
  });

  test("an empty database estimates from the built-in curve", () => {
    const db = tempDb(), H = 3600;
    host(db, { type: "ingest", posts: [post({ id: "five", created_at: T - 5 * H, seen_at: T, views: 1000 })] });
    const row = host(db, { type: "query", name: "post", id: "five" }).reply.row;
    // Five hours old sits in the 4 to 6 hour bin, which the built-in curve puts at 44.9%.
    expect(row.projected).toBeCloseTo(1000 / 0.4492);
    expect(row.estimated).toBe(true);
  });

  test("a bin with enough measured pairs uses its own share, not the built-in one", () => {
    const db = tempDb(), H = 3600;
    const read = (id: string, age: number, at: number, views: number) =>
      post({ id, author: "ana", created_at: T - age * H, seen_at: T - (age - at) * H, views });
    // Three posts read at 4 hours and again at 48: both readings land in the same bins as the post below.
    const peers = ["p1", "p2", "p3"];
    host(db, { type: "ingest", posts: peers.map((id) => read(id, 60, 4, 500)) });
    host(db, { type: "ingest", posts: peers.map((id) => read(id, 60, 48, 1000)) });
    host(db, { type: "ingest", posts: [read("five", 5, 5, 500)] });

    const row = host(db, { type: "query", name: "post", id: "five" }).reply.row;
    // The peers doubled, so this database measures half way at 4 hours old, not 44.9%.
    expect(row.projected).toBeCloseTo(1000);
    expect(row.estimated).toBe(true);
  });

  test("shares never increase from an older bin to a younger one", () => {
    const db = tempDb(), H = 3600;
    const read = (id: string, age: number, at: number, views: number) =>
      post({ id, author: "ana", created_at: T - age * H, seen_at: T - (age - at) * H, views });
    // Evidence claiming 80% at 4 hours old, further along than the 55.8% the 6 hour bin holds.
    const peers = ["p1", "p2", "p3"];
    host(db, { type: "ingest", posts: peers.map((id) => read(id, 60, 4, 800)) });
    host(db, { type: "ingest", posts: peers.map((id) => read(id, 60, 48, 1000)) });
    host(db, { type: "ingest", posts: [read("younger", 5, 5, 500), read("older", 7, 7, 500)] });

    const younger = host(db, { type: "query", name: "post", id: "younger" }).reply.row;
    const older = host(db, { type: "query", name: "post", id: "older" }).reply.row;
    // The younger bin is held down to the older bin's share, so equal views project to equal views.
    expect(younger.projected).toBeCloseTo(500 / 0.5576);
    expect(older.projected).toBeCloseTo(500 / 0.5576);
  });
});
