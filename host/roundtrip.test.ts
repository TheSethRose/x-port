// Two machines and the real pool server, end to end: A captures, A syncs, B pulls.
// The server runs in this process, so every CLI and host call must be async: a blocking spawn
// would freeze the only thread the server can answer on.
import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { addUser, createHandler, openServerDb } from "./server.ts";
import { removeTemp, waitFor } from "./testkit.ts";

const BUN = process.execPath;
const SCRIPT = join(import.meta.dir, "xport.ts");
const NOW = Math.floor(Date.now() / 1000);
const MIDNIGHT = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return Math.floor(d.getTime() / 1000); })();
// Fixtures sit a little before now, so they land in today's local day.
const T = Math.max(NOW - 1800, MIDNIGHT + 60);
const DAY = 86400;

// ---------- fixtures ----------

// Each temp folder with the database inside it, so cleanup can wait for a detached sync child.
const temps: { dir: string; db: string }[] = [], stops: (() => void)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) { try { stop(); } catch { /* already stopped */ } }
  for (const t of temps.splice(0)) await removeTemp(t.dir, t.db);
});

function tempDb(): string {
  const d = mkdtempSync(join(tmpdir(), "xport-rt-"));
  const db = join(d, "xport.db");
  temps.push({ dir: d, db });
  return db;
}

function frame(obj: any): Uint8Array {
  const body = new TextEncoder().encode(JSON.stringify(obj));
  const out = new Uint8Array(4 + body.length);
  new DataView(out.buffer).setUint32(0, body.length, true);
  out.set(body, 4);
  return out;
}

// One native host message, through the real program, as Chrome would send it.
async function host(dbPath: string, msg: any) {
  const started = Date.now();
  const proc = Bun.spawn([BUN, SCRIPT, "host"], {
    env: { ...process.env, XPORT_DB: dbPath }, stdin: frame(msg), stdout: "pipe", stderr: "pipe",
  });
  const out = Buffer.from(await new Response(proc.stdout).arrayBuffer());
  const err = await new Response(proc.stderr).text();
  await proc.exited;
  const ms = Date.now() - started;
  if (out.length < 4) throw new Error(`short reply: ${out.toString()} ${err}`);
  return { reply: JSON.parse(out.subarray(4, 4 + out.readUInt32LE(0)).toString("utf8")), ms };
}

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

// A detached sync child may hold the write lock for a moment, so every connection waits for it
// instead of failing with SQLITE_BUSY.
function q<T>(dbPath: string, fn: (db: Database) => T): T {
  const db = new Database(dbPath, { readonly: true });
  try { db.exec("PRAGMA busy_timeout = 5000"); return fn(db); } finally { db.close(); }
}
// Writes from the test itself, such as pretending five minutes have passed.
function w<T>(dbPath: string, fn: (db: Database) => T): T {
  const db = new Database(dbPath);
  try { db.exec("PRAGMA busy_timeout = 5000"); return fn(db); } finally { db.close(); }
}

const count = (dbPath: string, sql: string, ...p: any[]) =>
  q(dbPath, (db) => Number((db.query(sql).get(...(p as any[])) as any)?.n ?? 0));
const rows = (dbPath: string, sql: string, ...p: any[]) =>
  q(dbPath, (db) => db.query(sql).all(...(p as any[])) as any[]);
const syncValue = (dbPath: string, key: string): string | null =>
  q(dbPath, (db) => (db.query("SELECT value FROM sync WHERE key = ?").get(key) as any)?.value ?? null);

// Everything a pull could have touched, in a stable order.
function snapshot(dbPath: string): string {
  return q(dbPath, (db) => JSON.stringify({
    posts: db.query(`SELECT id, author, text, text_cut, likes, views, replies, bookmarked, protected, quote_protected,
      first_seen, last_seen FROM posts ORDER BY id`).all(),
    sightings: db.query(`SELECT sid, post_id, mine, dirty, seen_at, surface, context, on_screen, reposted_by, likes, views
      FROM sightings ORDER BY sid`).all(),
    trends: db.query("SELECT tid, mine, dirty, seen_at, surface, rank, name FROM trends ORDER BY tid").all(),
    authors: db.query("SELECT handle, name, followers, protected, dirty FROM authors ORDER BY handle").all(),
    searches: db.query("SELECT term, users FROM pool_searches ORDER BY term").all(),
  }));
}

function post(over: any = {}) {
  return {
    id: "1001", author: "seth", author_name: "Seth", verified: 1, text: "hello world about ai agents",
    text_cut: 0, lang: "en", created_at: T - 7200, kind: "post", surface: "home", context: null,
    on_screen: 0, replies: 4, reposts: 2, likes: 100, bookmarks: 3, views: 5000,
    seen_at: T, ...over,
  };
}

// ---------- a stub server, for the background sync tests ----------

function stub(reply?: (hit: { path: string; body: any }) => any) {
  const hits: { path: string; body: any }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const text = await req.text().catch(() => "");
      const hit = { path: new URL(req.url).pathname, body: text ? JSON.parse(text) : null };
      hits.push(hit);
      if (reply) return Response.json(await reply(hit));
      if (hit.path === "/v1/push") {
        return Response.json({ ok: true, min_version: "1.1.0", rejected: [],
          accepted: { sightings: hit.body?.sightings?.length ?? 0, trends: hit.body?.trends?.length ?? 0,
            authors: hit.body?.authors?.length ?? 0 } });
      }
      if (hit.path === "/v1/pull") {
        return Response.json({ ok: true, min_version: "1.1.0", next: 0, more: false,
          posts: [], sightings: [], trends: [], authors: [], searches: [] });
      }
      return Response.json({ ok: true, user: "seth", min_version: "1.1.0" });
    },
  });
  stops.push(() => server.stop(true));
  return { url: `http://127.0.0.1:${server.port}`, hits, stop: () => server.stop(true) };
}

const configure = (dbPath: string, url: string) =>
  writeFileSync(join(dirname(dbPath), "config.json"), JSON.stringify({ server: url, token: "stub-token" }) + "\n", { mode: 0o600 });

// ---------- server and clients ----------

/** The real handler behind a real socket, on a temp database. */
function serve() {
  const dir = mkdtempSync(join(tmpdir(), "xport-rt-server-"));
  const dbPath = join(dir, "server.db");
  temps.push({ dir, db: dbPath });
  const db = openServerDb(dbPath);
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: createHandler(db) });
  const stop = () => {
    try { server.stop(true); } catch { /* already stopped */ }
    // Closing the database lets Windows delete the folder the test leaves behind.
    try { db.close(); } catch { /* already closed */ }
  };
  stops.push(stop);
  return {
    url: `http://127.0.0.1:${server.port}`,
    db,
    user: (name: string) => addUser(db, name).token,
    stop,
  };
}

type Client = { db: string; name: string; token: string };

// A machine with its own data folder and nothing configured yet.
const client = (name: string): Client => ({ db: tempDb(), name, token: "" });

// `xport connect`, with the token piped in, as the installer does it.
async function link(s: ReturnType<typeof serve>, c: Client) {
  c.token = s.user(c.name);
  const r = await cli(c.db, ["connect", s.url], c.token + "\n");
  if (r.code !== 0) throw new Error(`connect ${c.name} failed: ${r.err}`);
  return c;
}

async function sync(dbPath: string) {
  const r = await cli(dbPath, ["sync", "--json"]);
  if (r.code !== 0) throw new Error(`sync failed: ${r.err || r.out}`);
  return JSON.parse(r.out) as any;
}

// ---------- the pool ----------

describe("pool round trip", () => {
  test("A's captures reach B with the upload rules applied", async () => {
    const s = serve();
    const a = client("A"), b = client("B");
    // A captures every kind of thing the filter treats differently.
    const captured = await host(a.db, { type: "ingest", v: "1.1.0",
      posts: [
        post({ id: "1001", text: "public post about bun sqlite", surface: "home", context: "For you" }),
        post({ id: "1002", text: "locked away", surface: "home", protected: 1 }),
        post({ id: "1003", text: "community only", surface: "community" }),
        post({ id: "1004", text: "saved for later", surface: "bookmarks", context: "saved", bookmarked: 1, reposted_by: "booster" }),
        post({ id: "1005", text: "found by searching", surface: "search", context: "bun sqlite" }),
        post({ id: "1006", text: "quoting someone", surface: "home", quote_author: "bo", quote_text: "quoted words",
          quote_protected: 1 }),
      ],
      trends: [{ name: "Bun", surface: "explore", rank: 2, seen_at: T }],
      authors: [{ handle: "ann", name: "Ann", followers: 900 }, { handle: "secret", name: "Secret", protected: 1 }],
    });
    expect(captured.reply.ok).toBe(true);
    // B captures its own post, and bookmarks it.
    await host(b.db, { type: "ingest", v: "1.1.0", posts: [post({ id: "2001", author: "bob", text: "mine, and bookmarked",
      bookmarked: 1, likes: 7 })] });

    await link(s, a);
    await link(s, b);
    await sync(a.db);
    await sync(b.db);

    // A keeps its own six rows, and its own pull does not add copies of them.
    expect(count(a.db, "SELECT COUNT(*) AS n FROM posts")).toBe(6);
    expect(count(a.db, "SELECT COUNT(*) AS n FROM sightings")).toBe(6);
    expect(count(a.db, "SELECT COUNT(*) AS n FROM sightings WHERE mine = 1")).toBe(6);
    expect(count(a.db, "SELECT COUNT(*) AS n FROM sightings WHERE mine = 0")).toBe(0);
    expect(count(a.db, "SELECT COUNT(*) AS n FROM posts WHERE id = '1004' AND bookmarked = 1")).toBe(1);

    // B has the public posts, its own, and nothing protected, from a community, or holding a
    // protected quote.
    expect(rows(b.db, "SELECT id FROM posts ORDER BY id").map((r) => r.id)).toEqual(["1001", "1004", "1005", "2001"]);
    const places = Object.fromEntries(rows(b.db, "SELECT post_id, mine, dirty, surface, context FROM sightings")
      .map((r) => [r.post_id, r]));
    expect(places["1001"]).toMatchObject({ mine: 0, dirty: 0, surface: "home", context: "For you" });
    // A bookmarks page is saved as "other" with no context, and a search keeps its surface but loses the words.
    expect(places["1004"]).toMatchObject({ mine: 0, dirty: 0, surface: "other", context: null });
    expect(places["1005"]).toMatchObject({ mine: 0, dirty: 0, surface: "search", context: null });
    // B's own capture stays its own, and stays uploaded.
    expect(places["2001"]).toMatchObject({ mine: 1, dirty: 0 });

    // Nothing B never sent comes back: no bookmarked flag, no booster, no protected quote.
    const kept = q(b.db, (db) => db.query("SELECT id, bookmarked, quote_author, quote_text, protected FROM posts").all() as any[]);
    expect(kept.find((p) => p.id === "1004").bookmarked).toBe(0);
    expect(kept.find((p) => p.id === "2001").bookmarked).toBe(1);
    expect(kept.some((p) => p.id === "1006")).toBe(false);
    expect(count(b.db, "SELECT COUNT(*) AS n FROM sightings WHERE reposted_by IS NOT NULL")).toBe(0);

    // Trends and authors come down as pool rows too.
    expect(rows(b.db, "SELECT name, mine, dirty FROM trends WHERE name = 'Bun'")).toEqual([{ name: "Bun", mine: 0, dirty: 0 }]);
    expect(rows(b.db, "SELECT handle, followers, protected, dirty FROM authors ORDER BY handle"))
      .toEqual([{ handle: "ann", followers: 900, protected: 0, dirty: 0 }]);
  });

  test("counts follow the newest upload, and a sync with nothing new changes no row", async () => {
    const s = serve();
    const a = client("A"), b = client("B");
    await host(a.db, { type: "ingest", v: "1.1.0", posts: [post({ id: "3001", likes: 100, views: 1000, seen_at: T - 600 })] });
    await link(s, a);
    await sync(a.db);

    // B read the same post a while later, and its numbers are the newer ones.
    await host(b.db, { type: "ingest", v: "1.1.0", posts: [post({ id: "3001", likes: 500, views: 9000, seen_at: T })] });
    await link(s, b);
    await sync(b.db);
    await sync(a.db);

    expect(q(a.db, (db) => db.query("SELECT likes, views, last_seen FROM posts WHERE id = '3001'").get() as any))
      .toEqual({ likes: 500, views: 9000, last_seen: T });

    // A third sync, with nothing new on either side, sends nothing and writes nothing.
    const before = snapshot(a.db), after = await sync(a.db);
    expect(after.push).toEqual({ requests: 0, sightings: 0, trends: 0, authors: 0, rejected: 0 });
    expect(after.pull).toMatchObject({ posts: 0, sightings: 0, trends: 0, authors: 0 });
    expect(snapshot(a.db)).toBe(before);
    expect(await sync(b.db)).toMatchObject({ push: { requests: 0, sightings: 0 }, pull: { posts: 0, sightings: 0 } });
  });

  test("a read command leaves the pull to a detached sync", async () => {
    const s = serve();
    const a = client("A"), b = client("B");
    await host(a.db, { type: "ingest", v: "1.1.0", posts: [post({ id: "3101", text: "vector search wins" })] });
    await host(b.db, { type: "ingest", v: "1.1.0", posts: [post({ id: "3102", author: "bob", text: "b's own note" })] });
    await link(s, a);
    await link(s, b);
    await sync(a.db);
    await sync(b.db);
    // A new post from A, pushed without B syncing.
    await host(a.db, { type: "ingest", v: "1.1.0", posts: [post({ id: "3103", text: "a fresh pooled post" })] });
    await sync(a.db);
    expect(count(b.db, "SELECT COUNT(*) AS n FROM posts WHERE id = '3103'")).toBe(0);

    // Five minutes later the read command still prints local data only, and then a detached sync pulls.
    w(b.db, (db) => { db.query("DELETE FROM sync WHERE key = 'last_pull'").run(); return null; });
    const started = Date.now();
    const today = await cli(b.db, ["today"]);
    expect(today.code).toBe(0);
    expect(today.out).not.toContain("a fresh pooled post");
    expect(Date.now() - started).toBeLessThan(1000);
    // The child is detached, so the command above has already returned: poll for what it leaves.
    const pulled = () => count(b.db, "SELECT COUNT(*) AS n FROM posts WHERE id = '3103'") === 1
      && count(b.db, "SELECT COUNT(*) AS n FROM sightings WHERE post_id = '3103' AND mine = 0 AND dirty = 0") === 1;
    expect(await waitFor(pulled)).toBe(true);
    expect(rows(b.db, "SELECT mine, dirty FROM sightings WHERE post_id = '3103'")).toEqual([{ mine: 0, dirty: 0 }]);
    // The next read shows it, because it was already local.
    expect((await cli(b.db, ["today"])).out).toContain("a fresh pooled post");
  });
});

// ---------- searches ----------

describe("searches", () => {
  test("a term reaches the pool only after three people ran it", async () => {
    const s = serve();
    const a = client("A"), b = client("B"), c = client("C"), d = client("D");
    // Two people search for the same thing, written differently.
    await host(a.db, { type: "ingest", v: "1.1.0", posts: [
      post({ id: "4001", surface: "search", context: "Bun SQLite", text: "a searched post" })] });
    await host(b.db, { type: "ingest", v: "1.1.0", posts: [
      post({ id: "4002", surface: "search", context: "  bun sqlite  [latest]", text: "another searched post" })] });
    await link(s, a);
    await link(s, b);
    await sync(a.db);
    await sync(b.db);

    // C pulls with only two behind the term, so it is not in the pool yet.
    await link(s, c);
    await sync(c.db);
    expect(count(c.db, "SELECT COUNT(*) AS n FROM pool_searches")).toBe(0);
    const lonely = await cli(c.db, ["today"]);
    expect(lonely.code).toBe(0);
    expect(lonely.out).not.toContain("pool searches");

    // A third person searches for it, and it appears with the count.
    await host(d.db, { type: "ingest", v: "1.1.0", posts: [
      post({ id: "4003", surface: "search", context: "bun sqlite", text: "the third searched post" })] });
    await link(s, d);
    await sync(d.db);

    expect(rows(d.db, "SELECT term, users FROM pool_searches")).toEqual([{ term: "bun sqlite", users: 3 }]);
    const today = await cli(d.db, ["today"]);
    expect(today.code).toBe(0);
    expect(today.out).toContain("pool searches");
    expect(today.out).toContain("bun sqlite users=3");
    // This machine's own searches are still listed first, as they were.
    expect(today.out).toContain("searches");
    expect(JSON.parse((await cli(d.db, ["today", "--json"])).out).pool_searches)
      .toEqual([{ term: "bun sqlite", users: 3 }]);
  });
});

// ---------- cleanup ----------

describe("pool cleanup", () => {
  test("pool rows older than 30 days go, and this machine's own rows stay", async () => {
    const s = serve();
    const a = client("A"), b = client("B");
    const old = NOW - 40 * DAY;
    // B captured one old post of its own, and one recent one.
    await host(b.db, { type: "ingest", v: "1.1.0", posts: [
      post({ id: "5001", text: "b's old find", seen_at: old, created_at: old - 3600 }),
      post({ id: "5002", text: "b's fresh find", seen_at: T - 600 }),
    ] });
    await link(s, b);
    // The first sync pushes those and stores a cursor past them.
    const first = await sync(b.db);
    expect(first.pull.pages).toBe(1);

    // A shares one old post and one recent one.
    await host(a.db, { type: "ingest", v: "1.1.0", posts: [
      post({ id: "6001", text: "a's old find", seen_at: old, created_at: old - 3600 }),
      post({ id: "6002", text: "a's fresh find", seen_at: T - 300 }),
    ] });
    await link(s, a);
    await sync(a.db);

    // A row last seen more than 30 days ago is never sent, so only A's fresh post arrives.
    const second = await sync(b.db);
    expect(second.pull.posts).toBe(1);
    expect(rows(b.db, "SELECT id FROM posts ORDER BY id").map((r) => r.id))
      .toEqual(["5001", "5002", "6002"]);

    // A pooled copy that went stale on this machine is dropped by the next finished pull.
    w(b.db, (db) => db.query("INSERT INTO posts(id, text, first_seen, last_seen) VALUES('6001', 'a stale copy', ?, ?)").run(old, old));
    w(b.db, (db) => db.query(`INSERT INTO sightings(post_id, sid, mine, dirty, seen_at, surface, on_screen)
      VALUES('6001', 'stale-sid', 0, 0, ?, 'home', 0)`).run(old));
    await sync(b.db);
    expect(count(b.db, "SELECT COUNT(*) AS n FROM sightings WHERE post_id = '6001'")).toBe(0);
    expect(count(b.db, "SELECT COUNT(*) AS n FROM posts WHERE id = '6001'")).toBe(0);
    // B's own old row and its sighting are still here.
    expect(rows(b.db, "SELECT id, text FROM posts WHERE id = '5001'")).toEqual([{ id: "5001", text: "b's old find" }]);
    expect(count(b.db, "SELECT COUNT(*) AS n FROM sightings WHERE post_id = '5001' AND mine = 1")).toBe(1);
    expect(count(b.db, "SELECT COUNT(*) AS n FROM sightings WHERE post_id = '5002' AND mine = 1")).toBe(1);
    // A never pulled B's old row, but its own old row is still its own.
    expect(count(a.db, "SELECT COUNT(*) AS n FROM posts WHERE id = '6001'")).toBe(1);
    expect(count(a.db, "SELECT COUNT(*) AS n FROM sightings WHERE post_id = '6001' AND mine = 1")).toBe(1);
  });
});

// ---------- server down ----------

describe("server down", () => {
  test("capture and every read command work as before while the pool is down", async () => {
    const s = serve();
    const configured = client("C"), plain = client("P");
    const messages = (id: string) => ({ type: "ingest", v: "1.1.0",
      posts: [
        post({ id, text: "local llm agents are useful", likes: 200, seen_at: T - 600 }),
        post({ id: id + "1", author: "ana", text: "local llm agents are cheap now", surface: "search", context: "llm" }),
      ],
      trends: [{ name: "Local LLMs", surface: "explore", rank: 1, seen_at: T }] });
    await host(configured.db, messages("7001"));
    await host(plain.db, messages("7001"));
    await link(s, configured);
    // The same read commands, with the same captures, on both machines.
    const cmds = [["today"], ["top"], ["search", "agents"], ["topics"], ["author", "seth"], ["thread", "7001"], ["trends"]];
    const plainOut = [];
    for (const cmd of cmds) plainOut.push(await cli(plain.db, cmd));

    s.stop();
    // Hold off the detached syncs, so only the read itself is being compared.
    w(configured.db, (db) => { db.query("INSERT OR REPLACE INTO sync(key, value) VALUES('next_try', ?)")
      .run(String(NOW + 3600)); return null; });
    for (const [i, cmd] of cmds.entries()) {
      const got = await cli(configured.db, cmd);
      expect([cmd[0], got.code, got.out]).toEqual([cmd[0], plainOut[i].code, plainOut[i].out]);
    }

    // A sync is the only place the failure shows, and it backs off.
    w(configured.db, (db) => db.query("DELETE FROM sync WHERE key = 'next_try'").run());
    const failed = await cli(configured.db, ["sync"]);
    expect(failed.code).toBe(1);
    expect(failed.err).toContain("cannot reach server");
    expect(Number(syncValue(configured.db, "next_try"))).toBeGreaterThan(NOW + 280);
    expect(syncValue(configured.db, "error")).toContain("cannot reach server");

    // A capture still lands, and waits for a server that comes back.
    const captured = await host(configured.db, { type: "ingest", v: "1.1.0", posts: [post({ id: "7500", text: "captured while the pool was down" })] });
    expect(captured.reply.ok).toBe(true);
    expect(count(configured.db, "SELECT COUNT(*) AS n FROM posts WHERE id = '7500'")).toBe(1);
    expect(count(configured.db, "SELECT COUNT(*) AS n FROM sightings WHERE dirty > 0")).toBeGreaterThan(0);
  });

  test("a server that never answers costs a read command no time", async () => {
    // Slower than any read command by a wide margin, so only never waiting can pass this.
    const s = stub(async () => { await Bun.sleep(8000); return { ok: true, min_version: "1.1.0", user: "seth" }; });
    const configured = tempDb(), plain = tempDb();
    const message = { type: "ingest", v: "1.1.0", posts: [post({ id: "7601", text: "captured before the pool went slow" })] };
    await host(configured, message);
    await host(plain, message);
    configure(configured, s.url);
    const started = Date.now();
    const slow = await cli(configured, ["today"]);
    const took = Date.now() - started;
    expect(slow.code).toBe(0);
    expect(took).toBeLessThan(1000);
    // The output is exactly what a machine with no config.json prints.
    expect(slow.out).toBe((await cli(plain, ["today"])).out);
  });
});

// ---------- background sync ----------

describe("background sync", () => {
  test("a host message starts a detached sync when a step is due", async () => {
    const s = stub(), db = tempDb();
    // A capture with no config.json, then the config appears.
    await host(db, { type: "ingest", v: "1.1.0", posts: [post({ id: "8001" })] });
    expect(s.hits.length).toBe(0);
    configure(db, s.url);
    const reply = await host(db, { type: "query", name: "panel" });
    expect(reply.reply.ok).toBe(true);
    // The child is detached, so it arrives after the host has gone.
    const pushed = () => count(db, "SELECT COUNT(*) AS n FROM sightings WHERE dirty > 0") === 0;
    expect(await waitFor(() => s.hits.length > 0 && pushed())).toBe(true);
    expect(s.hits[0].path).toBe("/v1/push");
    expect(s.hits[0].body.sightings.length).toBe(1);
    // It really was a sync: the row is no longer waiting to go.
    expect(pushed()).toBe(true);
  });

  test("with no config.json the host starts nothing", async () => {
    const s = stub(), db = tempDb();
    await host(db, { type: "ingest", v: "1.1.0", posts: [post({ id: "8101" })] });
    const reply = await host(db, { type: "query", name: "panel" });
    expect(reply.reply.ok).toBe(true);
    await Bun.sleep(700);
    expect(s.hits.length).toBe(0);
    expect(count(db, "SELECT COUNT(*) AS n FROM sightings WHERE dirty > 0")).toBe(1);
  });

  test("a slow server never holds the reply back", async () => {
    const s = stub(async () => { await Bun.sleep(3000); return { ok: true, min_version: "1.1.0", user: "seth" }; });
    const db = tempDb();
    await host(db, { type: "ingest", v: "1.1.0", posts: [post({ id: "8201" })] });
    configure(db, s.url);
    const reply = await host(db, { type: "query", name: "panel" });
    expect(reply.reply.ok).toBe(true);
    // The sync child waits 3 seconds for the server; the reply cannot.
    expect(reply.ms).toBeLessThan(1500);
  });
});
