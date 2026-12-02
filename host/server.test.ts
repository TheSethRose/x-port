// Tests for the pool server. Everything runs in-process against an in-memory database, with a fake clock.
import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addUser, cmdAdmin, cmdServe, createHandler, MAX_BODY, openServerDb } from "./server";
import { removeTemp } from "./testkit.ts";

const T0 = 1_800_000_000; // the fake clock's start, unix seconds
const DAY = 86400;
const EPOCH_MS = 1288834974657n;

/** A post ID whose built-in creation time is `sec`. */
const sf = (sec: number, n = 0) => String(((BigInt(sec) * 1000n - EPOCH_MS) << 22n) + BigInt(n));
const uuid = () => crypto.randomUUID();

/** `opts` goes straight to createHandler, so a test can shrink the daily caps. */
function setup(opts: { caps?: Record<string, number> } = {}) {
  const db = openServerDb(":memory:");
  const clock = { sec: T0 };
  const handler = createHandler(db, { now: () => clock.sec * 1000, ...opts });
  const user = (name: string) => addUser(db, name, clock.sec);
  const call = async (token: string | null, method: string, path: string, body?: any, headers: Record<string, string> = {}) => {
    const h: Record<string, string> = { "x-xport-version": "1.1.0", ...headers };
    if (token !== null) h.authorization = `Bearer ${token}`;
    const init: any = { method, headers: h };
    if (body !== undefined) init.body = typeof body === "string" ? body : JSON.stringify(body);
    const res = await handler(new Request("http://pool.test" + path, init));
    return { status: res.status, res, json: (await res.json()) as any };
  };
  const push = (token: string, body: any) => call(token, "POST", "/v1/push", body);
  const pull = (token: string, query = "") => call(token, "GET", "/v1/pull" + query);
  const seq = () => Number((db.query("SELECT value FROM meta WHERE key = 'seq'").get() as any)?.value ?? 0);
  const post = (id: string) => db.query("SELECT * FROM posts WHERE id = ?").get(id) as any;
  return { db, clock, handler, user, call, push, pull, seq, post };
}

/** A valid sighting seen one minute before T0, of a post made an hour before T0. */
function sighting(over: any = {}, postOver: any = {}) {
  const created = postOver.created_at ?? T0 - 3600;
  return {
    sid: uuid(), seen_at: T0 - 60, surface: "home", context: "For you", on_screen: 1,
    replies: 1, reposts: 2, likes: 3, bookmarks: 4, views: 5, ...over,
    post: { id: sf(created), author: "alice", author_name: "Alice", verified: 1, text: "hello", text_cut: 0, lang: "en",
      created_at: created, kind: "post", thread_id: null, reply_to: null, quote_author: null, quote_text: null,
      links: "[]", media: "[]", ...postOver },
  };
}
const trend = (over: any = {}) => ({ tid: uuid(), seen_at: T0 - 60, surface: "explore", rank: 1, name: "Bun", category: "Tech", detail: "10K posts", ...over });

/** Every object key found anywhere in a value. */
function keysOf(v: any, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) for (const x of v) keysOf(x, out);
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { out.add(k); keysOf(x, out); }
  return out;
}

describe("auth and versions", () => {
  test("ping names the user", async () => {
    const s = setup(), bob = s.user("Bob");
    const r = await s.call(bob.token, "GET", "/v1/ping");
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ok: true, user: "Bob", min_version: "0.0.0" });
  });

  test("missing, wrong and malformed tokens get 401", async () => {
    const s = setup(), bob = s.user("Bob");
    const wrong = bob.token.slice(0, -1) + (bob.token.endsWith("A") ? "B" : "A");
    for (const token of [null, wrong, "", "short", bob.token + "x"]) {
      const r = await s.call(token, "GET", "/v1/ping");
      expect(r.status).toBe(401);
      expect(r.json).toEqual({ ok: false, error: "bad token", min_version: "0.0.0" });
    }
    const basic = await s.handler(new Request("http://pool.test/v1/ping", { headers: { authorization: `Basic ${bob.token}` } }));
    expect(basic.status).toBe(401);
    // With no users at all, an empty token must not match anything.
    expect((await setup().call("", "GET", "/v1/ping")).status).toBe(401);
  });

  test("a user who is not active gets 403 on every route", async () => {
    const s = setup(), bob = s.user("Bob");
    s.db.query("UPDATE users SET status = 'banned' WHERE id = ?").run(bob.id);
    for (const [method, path] of [["GET", "/v1/ping"], ["GET", "/v1/pull"], ["POST", "/v1/push"]]) {
      const r = await s.call(bob.token, method, path, method === "POST" ? { sightings: [sighting()] } : undefined);
      expect(r.status).toBe(403);
      expect(r.json.ok).toBe(false);
    }
    expect(s.db.query("SELECT COUNT(*) AS n FROM sightings").get()).toEqual({ n: 0 });
  });

  test("a client older than min_version gets 426", async () => {
    const s = setup(), bob = s.user("Bob");
    s.db.query("INSERT INTO meta(key, value) VALUES('min_version', '1.2.0')").run();
    for (const v of ["1.1.0", "1.1.99", "0.9.9", "junk"]) {
      const r = await s.call(bob.token, "GET", "/v1/ping", undefined, { "x-xport-version": v });
      expect(r.status).toBe(426);
      expect(r.json).toEqual({ ok: false, error: "client too old", min_version: "1.2.0" });
    }
    const none = await s.handler(new Request("http://pool.test/v1/ping", { headers: { authorization: `Bearer ${bob.token}` } }));
    expect(none.status).toBe(426);
    for (const v of ["1.2.0", "1.10.0", "2.0.0"]) {
      expect((await s.call(bob.token, "GET", "/v1/ping", undefined, { "x-xport-version": v })).status).toBe(200);
    }
    // A too-old client cannot write.
    expect((await s.call(bob.token, "POST", "/v1/push", { sightings: [sighting()] }, { "x-xport-version": "1.1.0" })).status).toBe(426);
    expect(s.seq()).toBe(0);
  });

  test("unknown paths and wrong methods", async () => {
    const s = setup(), bob = s.user("Bob");
    expect((await s.call(bob.token, "GET", "/v1/nope")).status).toBe(404);
    expect((await s.call(bob.token, "GET", "/v1/push")).status).toBe(405);
    expect((await s.call(bob.token, "POST", "/v1/pull", {})).status).toBe(405);
    // Nothing is revealed before the token is checked.
    expect((await s.call(null, "GET", "/v1/nope")).status).toBe(401);
  });
});

describe("push", () => {
  test("saves the rows and reports what was accepted", async () => {
    const s = setup(), bob = s.user("Bob");
    const sg = sighting();
    const r = await s.push(bob.token, {
      sightings: [sg], trends: [trend()],
      authors: [{ handle: "@alice", name: "Alice", verified: 1, followers: "1,200", following: 10, bio: "hi", updated_at: T0 - 5 }],
      health: [{ day: "2027-01-15", surface: "home", drawn: 9, saved: 8, skipped: 1, failed: 0 }],
    });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ok: true, accepted: { sightings: 1, trends: 1, authors: 1 }, rejected: [], min_version: "0.0.0" });
    const p = s.post(sg.post.id);
    expect(p).toMatchObject({ author: "alice", text: "hello", text_cut: 0, text_by: bob.id, likes: 3, views: 5,
      first_seen: T0 - 60, last_seen: T0 - 60, created_at: T0 - 3600 });
    expect(s.db.query("SELECT user_id, post_id, received_at FROM sightings").all()).toEqual([{ user_id: bob.id, post_id: sg.post.id, received_at: T0 }]);
    expect(s.db.query("SELECT handle, followers, updated_by FROM authors").all()).toEqual([{ handle: "alice", followers: 1200, updated_by: bob.id }]);
    expect(s.db.query("SELECT * FROM health").all()).toEqual([{ user_id: bob.id, day: "2027-01-15", surface: "home",
      drawn: 9, saved: 8, skipped: 1, failed: 0, client_version: "1.1.0" }]);
    expect(s.seq()).toBe(4);
    expect((s.db.query("SELECT last_push FROM users WHERE id = ?").get(bob.id) as any).last_push).toBe(T0);
  });

  test("the same push twice changes nothing and uses no seq", async () => {
    const s = setup(), bob = s.user("Bob");
    const body = { sightings: [sighting(), sighting({}, { created_at: T0 - 7200 })], trends: [trend()],
      authors: [{ handle: "alice", name: "Alice", verified: 0, followers: 1, following: 2, bio: null, updated_at: T0 - 5 }] };
    await s.push(bob.token, body);
    const dump = () => JSON.stringify(["posts", "sightings", "trends", "authors"].map((t) => s.db.query(`SELECT * FROM ${t} ORDER BY seq`).all()));
    const before = dump(), seqBefore = s.seq();
    s.clock.sec += 500;
    const again = await s.push(bob.token, body);
    expect(again.json.accepted).toEqual({ sightings: 2, trends: 1, authors: 1 });
    expect(again.json.rejected).toEqual([]);
    expect(dump()).toBe(before);
    expect(s.seq()).toBe(seqBefore);
    expect(s.db.query("SELECT COUNT(*) AS n FROM sightings").get()).toEqual({ n: 2 });
  });

  test("a changed sighting is updated in place and gets a new seq", async () => {
    const s = setup(), bob = s.user("Bob");
    const sg = sighting();
    await s.push(bob.token, { sightings: [sg] });
    const seqBefore = s.seq();
    s.clock.sec += 100;
    await s.push(bob.token, { sightings: [{ ...sg, likes: 99 }] });
    expect(s.db.query("SELECT likes, received_at FROM sightings").all()).toEqual([{ likes: 99, received_at: T0 + 100 }]);
    expect(s.post(sg.post.id).likes).toBe(99);
    expect(s.seq()).toBe(seqBefore + 2);
  });

  test("a user cannot overwrite another user's sid or tid", async () => {
    const s = setup(), bob = s.user("Bob"), eve = s.user("Eve");
    const sg = sighting(), tr = trend();
    await s.push(bob.token, { sightings: [sg], trends: [tr] });
    const seqBefore = s.seq();
    const r = await s.push(eve.token, { sightings: [{ ...sg, likes: 666, context: "Following" }], trends: [{ ...tr, name: "Hacked" }] });
    expect(r.json.accepted).toEqual({ sightings: 0, trends: 0, authors: 0 });
    expect(r.json.rejected).toEqual([{ id: sg.sid, reason: "sid is already in use" }, { id: tr.tid, reason: "tid is already in use" }]);
    expect(s.db.query("SELECT user_id, likes, context FROM sightings").all()).toEqual([{ user_id: bob.id, likes: 3, context: "For you" }]);
    expect(s.db.query("SELECT user_id, name FROM trends").all()).toEqual([{ user_id: bob.id, name: "Bun" }]);
    expect(s.post(sg.post.id).likes).toBe(3);
    expect(s.seq()).toBe(seqBefore);
    // Upper case is the same sid.
    const upper = await s.push(eve.token, { sightings: [{ ...sg, sid: sg.sid.toUpperCase() }] });
    expect(upper.json.rejected.length).toBe(1);
    // A user cannot point their own sid at a different post either.
    const moved = await s.push(bob.token, { sightings: [{ ...sg, post: { ...sg.post, id: "12345", created_at: null } }] });
    expect(moved.json.rejected).toEqual([{ id: sg.sid, reason: "sid belongs to another post" }]);
  });

  test("rows are stored under the caller, whatever the body claims", async () => {
    const s = setup(), bob = s.user("Bob"), eve = s.user("Eve");
    await s.push(eve.token, { user_id: bob.id, sightings: [{ ...sighting(), user_id: bob.id }], trends: [{ ...trend(), user_id: bob.id }] });
    expect(s.db.query("SELECT DISTINCT user_id FROM sightings").all()).toEqual([{ user_id: eve.id }]);
    expect(s.db.query("SELECT DISTINCT user_id FROM trends").all()).toEqual([{ user_id: eve.id }]);
  });

  test("post ID format", async () => {
    const s = setup(), bob = s.user("Bob");
    const badIds: any[] = ["abc", "", "12a", "-5", "1.5", "0123", " 123", "1".repeat(21), 12345, null, "123; DROP TABLE posts"];
    const r = await s.push(bob.token, { sightings: badIds.map((id) => sighting({}, { id, created_at: null })) });
    expect(r.json.accepted.sightings).toBe(0);
    expect(r.json.rejected.map((x: any) => x.reason)).toEqual(badIds.map(() => "bad post id"));
    expect(s.seq()).toBe(0);
    // Short IDs carry no time, so created_at is taken as sent, or left empty.
    const ok = await s.push(bob.token, { sightings: [sighting({}, { id: "9999999999999", created_at: null }), sighting({}, { id: "20", created_at: 1_200_000_000 })] });
    expect(ok.json.accepted.sightings).toBe(2);
    expect(s.post("9999999999999").created_at).toBeNull();
    expect(s.post("20").created_at).toBe(1_200_000_000);
    // 20 digits is allowed in form, but its built-in time is far in the future.
    const huge = await s.push(bob.token, { sightings: [sighting({}, { id: "9".repeat(20), created_at: null })] });
    expect(huge.json.rejected[0].reason).toBe("created_at is in the future");
  });

  test("created_at must match the time inside the ID", async () => {
    const s = setup(), bob = s.user("Bob");
    const made = T0 - 3600;
    const off = [made + 3, made - 4, made + 86400, 0];
    const r = await s.push(bob.token, { sightings: off.map((c, i) => sighting({}, { id: sf(made, i), created_at: c })) });
    expect(r.json.rejected.map((x: any) => x.reason)).toEqual(off.map(() => "created_at does not match the post id"));
    const near = await s.push(bob.token, { sightings: [made - 2, made, made + 2].map((c, i) => sighting({}, { id: sf(made, 10 + i), created_at: c })) });
    expect(near.json.accepted.sightings).toBe(3);
    // The smallest ID that carries a time: 10^13.
    const edge = await s.push(bob.token, { sightings: [sighting({}, { id: "10000000000000", created_at: 5 })] });
    expect(edge.json.rejected[0].reason).toBe("created_at does not match the post id");
  });

  test("a missing created_at is filled from the ID", async () => {
    const s = setup(), bob = s.user("Bob");
    const made = T0 - 3600, id = sf(made);
    const sg = sighting({}, { id });
    delete (sg.post as any).created_at;
    const r = await s.push(bob.token, { sightings: [sg, sighting({}, { id: sf(made - 50), created_at: null })] });
    expect(r.json.accepted.sightings).toBe(2);
    expect(s.post(id).created_at).toBe(made);
    expect(s.post(sf(made - 50)).created_at).toBe(made - 50);
    // An ID from the future is refused.
    const future = await s.push(bob.token, { sightings: [sighting({}, { id: sf(T0 + 3600), created_at: null })] });
    expect(future.json.rejected[0].reason).toBe("created_at is in the future");
  });

  test("size caps", async () => {
    const s = setup(), bob = s.user("Bob");
    const cases: [string, any][] = [
      ["text too long", sighting({}, { text: "x".repeat(30_001) })],
      ["quote_text too long", sighting({}, { quote_text: "x".repeat(30_001) })],
      ["author too long", sighting({}, { author: "x".repeat(301) })],
      ["lang too long", sighting({}, { lang: "x".repeat(301) })],
      ["context too long", sighting({ context: "x".repeat(301) })],
      ["surface too long", sighting({ surface: "x".repeat(301) })],
      ["links too long", sighting({}, { links: JSON.stringify(["x".repeat(10_001)]) })],
      ["text must be text", sighting({}, { text: 5 })],
      ["author must be text", sighting({}, { author: { a: 1 } })],
      ["text_cut must be 0 or 1", sighting({}, { text_cut: 2 })],
      ["bad sid", sighting({ sid: "not-a-uuid" })],
      ["bad sid", sighting({ sid: null })],
      ["post missing", { ...sighting(), post: null }],
      ["not an object", "a string"],
    ];
    const r = await s.push(bob.token, { sightings: cases.map(([, row], i) => (row?.post ? { ...row, post: { ...row.post, id: String(1000 + i), created_at: null } } : row)) });
    expect(r.json.rejected.map((x: any) => x.reason)).toEqual(cases.map(([reason]) => reason));
    expect(r.json.accepted.sightings).toBe(0);
    expect(s.seq()).toBe(0);
    // Exactly at the cap is fine.
    const at = await s.push(bob.token, { sightings: [sighting({ context: "x".repeat(300) }, { text: "x".repeat(30_000), quote_text: "y".repeat(30_000), author: "a".repeat(300) })] });
    expect(at.json.accepted.sightings).toBe(1);
    // Trends and authors follow the same caps.
    const others = await s.push(bob.token, {
      trends: [trend({ name: "x".repeat(301) }), trend({ name: null }), trend({ tid: "nope" }), trend({ rank: -1 })],
      authors: [{ handle: "x".repeat(301) }, { handle: "ok", bio: "x".repeat(301) }, { handle: "" }, { handle: "ok2", followers: 1e12 }] });
    expect(others.json.accepted).toEqual({ sightings: 0, trends: 0, authors: 0 });
    expect(others.json.rejected.length).toBe(8);
  });

  test("counts are whole numbers from 0 to 10^11", async () => {
    const s = setup(), bob = s.user("Bob");
    const bad = [-1, 1.5, 1e11 + 1, "abc", "1e400", true, [1], Number.MAX_SAFE_INTEGER];
    const r = await s.push(bob.token, { sightings: bad.map((likes, i) => sighting({ likes }, { id: String(100 + i), created_at: null })) });
    expect(r.json.accepted.sightings).toBe(0);
    expect(r.json.rejected.map((x: any) => x.reason)).toEqual(bad.map(() => "likes must be a whole number from 0 to 10^11"));
    for (const key of ["replies", "reposts", "bookmarks", "views", "seen_at"]) {
      const one = await s.push(bob.token, { sightings: [sighting({ [key]: -3 })] });
      expect(one.json.rejected[0].reason).toStartWith(key);
    }
    const ok = await s.push(bob.token, { sightings: [sighting({ likes: 1e11, views: 0, replies: "1,234", reposts: null, bookmarks: "" }, { id: "77", created_at: null })] });
    expect(ok.json.accepted.sightings).toBe(1);
    expect(s.post("77")).toMatchObject({ likes: 1e11, views: 0, replies: 1234, reposts: null, bookmarks: null });
  });

  test("a rejected row leaves nothing behind, and good rows beside it still save", async () => {
    const s = setup(), bob = s.user("Bob");
    const good = sighting(), bad = sighting({ likes: -1 }, { id: "555", created_at: null });
    const r = await s.push(bob.token, { sightings: [bad, good] });
    expect(r.json.accepted.sightings).toBe(1);
    expect(r.json.rejected).toEqual([{ id: bad.sid, reason: "likes must be a whole number from 0 to 10^11" }]);
    expect(s.post("555")).toBeNull();
    expect(s.post(good.post.id)).not.toBeNull();
  });

  test("per-request limits", async () => {
    const s = setup(), bob = s.user("Bob");
    const many = (n: number, make: (i: number) => any) => Array.from({ length: n }, (_, i) => make(i));
    const over = [
      { sightings: many(201, () => ({})) }, { trends: many(201, () => ({})) }, { authors: many(51, () => ({})) },
    ];
    for (const body of over) {
      const r = await s.push(bob.token, body);
      expect(r.status).toBe(400);
      expect(r.json.ok).toBe(false);
      expect(r.json.error).toContain("too many");
    }
    const full = await s.push(bob.token, {
      sightings: many(200, (i) => sighting({}, { id: String(1000 + i), created_at: null, text: "t" })),
      trends: many(200, (i) => trend({ name: `t${i}` })),
      authors: many(50, (i) => ({ handle: `h${i}`, updated_at: T0 })) });
    expect(full.json.accepted).toEqual({ sightings: 200, trends: 200, authors: 50 });
    expect(s.seq()).toBe(200 * 2 + 200 + 50);
  });

  test("bad bodies get 400", async () => {
    const s = setup(), bob = s.user("Bob");
    for (const body of ["{not json", "", "[]", "null", "5", '{"sightings": {}}', '{"trends": "x"}']) {
      const r = await s.push(bob.token, body);
      expect(r.status).toBe(400);
      expect(r.json.ok).toBe(false);
      expect(r.json.min_version).toBe("0.0.0");
    }
    expect((await s.push(bob.token, {})).json).toMatchObject({ ok: true, accepted: { sightings: 0, trends: 0, authors: 0 } });
  });

  test("a body over 1 MB gets 413, by its header or by its real size", async () => {
    const s = setup(), bob = s.user("Bob");
    const big = JSON.stringify({ sightings: [], pad: "x".repeat(MAX_BODY) });
    const declared = await s.push(bob.token, big);
    expect(declared.status).toBe(413);
    expect(declared.json).toEqual({ ok: false, error: "too large", min_version: "0.0.0" });

    // A stream with no length header, and one whose header lies.
    const stream = () => new ReadableStream({
      start(c) { for (let i = 0; i < 20; i++) c.enqueue(new TextEncoder().encode(" ".repeat(64 * 1024))); c.close(); } });
    for (const extra of [{}, { "content-length": "10" }] as Record<string, string>[]) {
      const req = new Request("http://pool.test/v1/push", { method: "POST", body: stream(),
        headers: { authorization: `Bearer ${bob.token}`, "x-xport-version": "1.1.0", ...extra } });
      expect((await s.handler(req)).status).toBe(413);
    }
    const lying = new Request("http://pool.test/v1/push", { method: "POST", body: "{}",
      headers: { authorization: `Bearer ${bob.token}`, "content-length": "nonsense" } });
    expect((await s.handler(lying)).status).toBe(413);

    // Just under the cap is read and parsed.
    const under = await s.push(bob.token, JSON.stringify({ sightings: [], pad: "x".repeat(MAX_BODY - 100) }));
    expect(under.status).toBe(200);
  });

  test("seen_at is clamped between created_at and the server clock", async () => {
    const s = setup(), bob = s.user("Bob");
    const made = T0 - 3600;
    const future = sighting({ seen_at: T0 + 9999 }, { id: sf(made, 1), created_at: made });
    const early = sighting({ seen_at: made - 500 }, { id: sf(made, 2), created_at: made });
    const missing = sighting({ seen_at: null }, { id: sf(made, 3), created_at: made });
    const fine = sighting({ seen_at: made + 10 }, { id: sf(made, 4), created_at: made });
    await s.push(bob.token, { sightings: [future, early, missing, fine], trends: [trend({ seen_at: T0 + 500 })] });
    const seen = (sid: string) => (s.db.query("SELECT seen_at FROM sightings WHERE sid = ?").get(sid) as any).seen_at;
    expect(seen(future.sid)).toBe(T0);
    expect(seen(early.sid)).toBe(made);
    expect(seen(missing.sid)).toBe(T0);
    expect(seen(fine.sid)).toBe(made + 10);
    expect(s.post(future.post.id)).toMatchObject({ first_seen: T0, last_seen: T0 });
    expect(s.post(early.post.id)).toMatchObject({ first_seen: made, last_seen: made });
    expect((s.db.query("SELECT seen_at FROM trends").get() as any).seen_at).toBe(T0);

    // A clamped time does not drift on a repeat push.
    const seqBefore = s.seq();
    s.clock.sec += 30;
    await s.push(bob.token, { sightings: [future, missing], trends: [] });
    expect(seen(future.sid)).toBe(T0);
    expect(s.seq()).toBe(seqBefore);
  });

  test("first_seen is the smallest seen_at and last_seen the largest", async () => {
    const s = setup(), bob = s.user("Bob"), amy = s.user("Amy");
    const a = sighting({ seen_at: T0 - 600 }), id = a.post.id;
    await s.push(bob.token, { sightings: [a] });
    await s.push(amy.token, { sightings: [sighting({ seen_at: T0 - 900 }), sighting({ seen_at: T0 - 100 }), sighting({ seen_at: T0 - 300 })] });
    expect(s.post(id)).toMatchObject({ first_seen: T0 - 900, last_seen: T0 - 100 });
  });

  test("post counts follow the sighting received last, not the one seen last", async () => {
    const s = setup(), bob = s.user("Bob"), amy = s.user("Amy");
    const first = sighting({ seen_at: T0 - 60, likes: 10, views: 100 }), id = first.post.id;
    await s.push(bob.token, { sightings: [first] });
    s.clock.sec += 300;
    // Amy saw it earlier but uploads later: her counts win.
    await s.push(amy.token, { sightings: [sighting({ seen_at: T0 - 1000, likes: 5, views: null })] });
    expect(s.post(id)).toMatchObject({ likes: 5, views: 100, counts_at: T0 + 300 });
    // Bob repeating his old upload changes nothing.
    s.clock.sec += 300;
    const seqBefore = s.seq();
    await s.push(bob.token, { sightings: [first] });
    expect(s.post(id).likes).toBe(5);
    expect(s.seq()).toBe(seqBefore);
  });

  test("a cut text never replaces a full one, and text_by names who set the text", async () => {
    const s = setup(), bob = s.user("Bob"), amy = s.user("Amy");
    const cut = sighting({}, { text: "hello wor…", text_cut: 1 }), id = cut.post.id;
    await s.push(bob.token, { sightings: [cut] });
    expect(s.post(id)).toMatchObject({ text: "hello wor…", text_cut: 1, text_by: bob.id });

    await s.push(amy.token, { sightings: [sighting({}, { text: "hello world, in full", text_cut: 0 })] });
    expect(s.post(id)).toMatchObject({ text: "hello world, in full", text_cut: 0, text_by: amy.id });

    for (const text_cut of [1, null]) {
      await s.push(bob.token, { sightings: [sighting({}, { text: "hello wor…", text_cut })] });
      expect(s.post(id)).toMatchObject({ text: "hello world, in full", text_cut: 0, text_by: amy.id });
    }
    // The same full text from someone else does not move text_by.
    await s.push(bob.token, { sightings: [sighting({}, { text: "hello world, in full", text_cut: 0 })] });
    expect(s.post(id).text_by).toBe(amy.id);
    // A missing text keeps what is known, and other missing fields do too.
    await s.push(bob.token, { sightings: [sighting({}, { text: null, text_cut: null, author: null, lang: null })] });
    expect(s.post(id)).toMatchObject({ text: "hello world, in full", text_by: amy.id, author: "alice", lang: "en" });
  });

  test("an older author update does not replace a newer one", async () => {
    const s = setup(), bob = s.user("Bob"), amy = s.user("Amy");
    await s.push(bob.token, { authors: [{ handle: "alice", name: "Alice", followers: 100, bio: "new", updated_at: T0 - 10 }] });
    await s.push(amy.token, { authors: [{ handle: "alice", name: "Old", followers: 50, updated_at: T0 - 5000 }] });
    expect(s.db.query("SELECT name, followers, updated_by FROM authors").all()).toEqual([{ name: "Alice", followers: 100, updated_by: bob.id }]);
    s.clock.sec += 60;
    await s.push(amy.token, { authors: [{ handle: "alice", followers: 101, updated_at: T0 + 30 }] });
    expect(s.db.query("SELECT name, followers, bio, updated_by FROM authors").all()).toEqual([{ name: "Alice", followers: 101, bio: "new", updated_by: amy.id }]);
  });

  test("health is replaced by user, day and surface", async () => {
    const s = setup(), bob = s.user("Bob"), amy = s.user("Amy");
    const row = (drawn: number) => ({ day: "2027-01-15", surface: "home", drawn, saved: 1, skipped: 0, failed: 0 });
    await s.push(bob.token, { health: [row(5)] });
    await s.push(bob.token, { health: [row(9), { ...row(1), day: "1999-01-01" }, { ...row(1), day: "nope" }, { ...row(1), surface: null }] });
    await s.push(amy.token, { health: [row(2)] });
    expect(s.db.query("SELECT user_id, day, drawn FROM health ORDER BY user_id").all()).toEqual([
      { user_id: bob.id, day: "2027-01-15", drawn: 9 }, { user_id: amy.id, day: "2027-01-15", drawn: 2 }]);
    expect(s.seq()).toBe(0);
  });
});

describe("server-side upload rules", () => {
  test("surfaces community, bookmarks and likes are refused", async () => {
    const s = setup(), bob = s.user("Bob");
    const rows = ["community", "bookmarks", "likes", "Community", " LIKES "].map((surface, i) => sighting({ surface }, { id: String(2000 + i), created_at: null }));
    const r = await s.push(bob.token, { sightings: rows });
    expect(r.json.accepted.sightings).toBe(0);
    expect(r.json.rejected.map((x: any) => x.reason)).toEqual(rows.map(() => "surface"));
    expect(s.seq()).toBe(0);
  });

  test("a context is kept only on the surfaces and tabs the pool already trusts", async () => {
    const s = setup(), bob = s.user("Bob");
    // [surface, context sent, context saved]
    const kept: [string, string | null, string | null][] = [
      ["search", "Bun sqlite", "Bun sqlite"], ["top_posts", "Tech", "Tech"], ["explore", "Trending", "Trending"],
      ["home", "For You", "For You"], ["home", "following", "following"], ["home", "FOLLOWING", "FOLLOWING"],
      ["home", "Explore", null], ["home", null, null], ["profile", "Following", null], ["other", "For you", null],
      ["Home", "for you", "for you"], ["Search", "Hidden term", "Hidden term"],
    ];
    const rows = kept.map(([surface, context], i) => sighting({ surface, context }, { id: String(3000 + i), created_at: null }));
    const r = await s.push(bob.token, { sightings: rows });
    expect(r.json.accepted.sightings).toBe(kept.length);
    const stored = (sid: string) => (s.db.query("SELECT surface, context FROM sightings WHERE sid = ?").get(sid) as any);
    rows.forEach((row, i) => expect(stored(row.sid).context).toBe(kept[i][2]));
    // A surface is stored in lower case, so the pull nulls a search context even when it was sent mixed.
    expect(stored(rows[10].sid).surface).toBe("home");
    expect(stored(rows[11].sid).surface).toBe("search");
    const pulled = await s.pull(s.user("Amy").token);
    expect(pulled.json.sightings.find((x: any) => x.sid === rows[11].sid).context).toBeNull();
  });

  test("a post's author and created_at never change once they are set", async () => {
    const s = setup(), bob = s.user("Bob"), amy = s.user("Amy");
    const made = T0 - 3600, id = sf(made);
    await s.push(bob.token, { sightings: [sighting({}, { id, created_at: made, author: "alice" })] });
    s.clock.sec += 60;
    await s.push(amy.token, { sightings: [sighting({}, { id, created_at: made + 2, author: "mallory", author_name: "Mallory" })] });
    expect(s.post(id)).toMatchObject({ author: "alice", created_at: made });

    // An empty value is filled by the first upload that brings one.
    const short = "9999999999999";
    await s.push(bob.token, { sightings: [sighting({}, { id: short, created_at: null, author: null })] });
    expect(s.post(short)).toMatchObject({ author: null, created_at: null });
    await s.push(amy.token, { sightings: [sighting({}, { id: short, created_at: 1_200_000_000, author: "dave" })] });
    expect(s.post(short)).toMatchObject({ author: "dave", created_at: 1_200_000_000 });
  });
});

describe("daily caps", () => {
  test("a request that would pass a cap gets 429 with retry_after and saves nothing", async () => {
    const s = setup({ caps: { sightings: 2, trends: 1, authors: 1 } }), bob = s.user("Bob");
    const untilNextDay = DAY - (T0 % DAY);
    expect((await s.push(bob.token, { sightings: [sighting(), sighting({}, { id: "4002", created_at: null })] })).status).toBe(200);

    const seqBefore = s.seq();
    const over = await s.push(bob.token, { sightings: [sighting({}, { id: "4003", created_at: null })] });
    expect(over.status).toBe(429);
    expect(over.json.ok).toBe(false);
    expect(over.json.retry_after).toBe(untilNextDay);
    expect(over.res.headers.get("retry-after")).toBe(String(untilNextDay));
    expect(s.seq()).toBe(seqBefore);
    expect(s.db.query("SELECT COUNT(*) AS n FROM sightings").get()).toEqual({ n: 2 });

    // Each kind has its own cap.
    expect((await s.push(bob.token, { trends: [trend(), trend()] })).status).toBe(429);
    expect((await s.push(bob.token, { trends: [trend()] })).status).toBe(200);
    expect((await s.push(bob.token, { trends: [trend()] })).status).toBe(429);

    // One row over any cap fails the whole request, even the rows that would fit.
    const mixed = await s.push(bob.token, { sightings: [sighting({}, { id: "4004", created_at: null })],
      authors: [{ handle: "alice", updated_at: T0 }, { handle: "bob", updated_at: T0 }] });
    expect(mixed.status).toBe(429);
    expect(s.post("4004")).toBeNull();
    expect(s.db.query("SELECT COUNT(*) AS n FROM authors").get()).toEqual({ n: 0 });

    // The next UTC day starts the count again.
    s.clock.sec = T0 + untilNextDay;
    expect((await s.push(bob.token, { sightings: [sighting({}, { id: "4005", created_at: null })] })).status).toBe(200);
  });

  test("the count is kept in the database, so a restart keeps the cap", async () => {
    const dir = mkdtempSync(join(tmpdir(), "xps-"));
    try {
      const path = join(dir, "server.db");
      const pushOne = async (db: any, token: string, id: string) => {
        const handler = createHandler(db, { now: () => T0 * 1000, caps: { sightings: 1 } });
        const res = await handler(new Request("http://pool.test/v1/push", { method: "POST",
          headers: { authorization: `Bearer ${token}`, "x-xport-version": "1.1.0" },
          body: JSON.stringify({ sightings: [sighting({}, { id, created_at: null })] }) }));
        return res.status;
      };
      let db = openServerDb(path);
      const bob = addUser(db, "Bob", T0);
      expect(await pushOne(db, bob.token, "5001")).toBe(200);
      db.close();

      db = openServerDb(path);
      expect(await pushOne(db, bob.token, "5002")).toBe(429);
      expect(db.query("SELECT COUNT(*) AS n FROM sightings").get()).toEqual({ n: 1 });
      db.close();
    } finally {
      await removeTemp(dir, join(dir, "server.db"));
    }
  });
});

describe("migration", () => {
  test("an older server.db gains the search term column and its terms, keeping every row", async () => {
    const dir = mkdtempSync(join(tmpdir(), "xps-"));
    try {
      const path = join(dir, "server.db");
      // The shape server.db had before the search term column and its index.
      const old = new Database(path, { create: true });
      try {
        old.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
            created_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'active', last_push INTEGER);
          CREATE TABLE sightings(user_id INTEGER NOT NULL, sid TEXT NOT NULL, post_id TEXT NOT NULL, seen_at INTEGER,
            surface TEXT, context TEXT, on_screen INTEGER, replies INTEGER, reposts INTEGER, likes INTEGER, bookmarks INTEGER,
            views INTEGER, received_at INTEGER NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY(user_id, sid)) WITHOUT ROWID;
          CREATE INDEX sightings_search ON sightings(seen_at) WHERE surface = 'search';`);
        const senders = ["A", "B", "C"].map((name) => addUser(old, name, T0));
        senders.forEach((u, i) => old.query(`INSERT INTO sightings(user_id, sid, post_id, seen_at, surface, context, on_screen,
            received_at, seq) VALUES(?, ?, ?, ?, 'search', ?, 1, ?, ?)`)
          .run(u.id, uuid(), String(700 + i), T0 - 10 - i, "Bun SQLite [latest]", T0, i + 1));
      } finally {
        old.close();
      }

      const db = openServerDb(path);
      try {
        expect(db.query("SELECT DISTINCT search_term FROM sightings").all()).toEqual([{ search_term: "bun sqlite" }]);
        expect((db.query("SELECT COUNT(*) AS n FROM sightings").get() as any).n).toBe(3);
        const plan = (db.query(`EXPLAIN QUERY PLAN SELECT search_term FROM sightings WHERE surface = 'search' AND seen_at >= ?1`)
          .all(T0) as any[]).map((x) => x.detail).join("; ");
        expect(plan).toContain("sightings_terms");
        const watcher = addUser(db, "D", T0);
        const r = await createHandler(db, { now: () => T0 * 1000 })(new Request("http://pool.test/v1/pull",
          { headers: { authorization: `Bearer ${watcher.token}`, "x-xport-version": "1.1.0" } }));
        expect(((await r.json()) as any).searches).toEqual([{ term: "bun sqlite", users: 3, last_seen: T0 - 10 }]);
      } finally {
        db.close();
      }
    } finally {
      await removeTemp(dir, join(dir, "server.db"));
    }
  });
});

describe("pull", () => {
  test("gives the pool without the caller's own sightings and trends", async () => {
    const s = setup(), bob = s.user("Bob"), amy = s.user("Amy");
    const mine = sighting(), theirs = sighting({ likes: 50 }, { created_at: T0 - 7200, text: "other" });
    await s.push(bob.token, { sightings: [mine], trends: [trend({ name: "Mine" })], authors: [{ handle: "alice", name: "Alice", updated_at: T0 - 1 }] });
    await s.push(amy.token, { sightings: [theirs], trends: [trend({ name: "Theirs" })] });

    const r = await s.pull(bob.token);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, more: false, next: s.seq(), min_version: "0.0.0", searches: [] });
    expect(r.json.posts.map((p: any) => p.id).sort()).toEqual([mine.post.id, theirs.post.id].sort());
    expect(r.json.sightings).toEqual([{ sid: theirs.sid, post_id: theirs.post.id, seen_at: T0 - 60, surface: "home", context: "For you",
      on_screen: 1, replies: 1, reposts: 2, likes: 50, bookmarks: 4, views: 5 }]);
    expect(r.json.trends.map((t: any) => t.name)).toEqual(["Theirs"]);
    expect(r.json.authors).toEqual([{ handle: "alice", name: "Alice", verified: null, followers: null, following: null, bio: null, updated_at: T0 - 1 }]);
    expect(Object.keys(r.json.posts[0]).sort()).toEqual(["id", "author", "author_name", "verified", "text", "text_cut", "lang", "created_at",
      "kind", "thread_id", "reply_to", "quote_author", "quote_text", "links", "media", "first_seen", "last_seen",
      "replies", "reposts", "likes", "bookmarks", "views"].sort());

    const forAmy = await s.pull(amy.token);
    expect(forAmy.json.sightings.map((x: any) => x.sid)).toEqual([mine.sid]);
    expect(forAmy.json.trends.map((t: any) => t.name)).toEqual(["Mine"]);
  });

  test("no reply holds a user id, a token or who sent a row", async () => {
    const s = setup(), bob = s.user("Bob"), amy = s.user("Amy");
    await s.push(amy.token, { sightings: [sighting({ surface: "search", context: "secret query" })], trends: [trend()],
      authors: [{ handle: "alice", name: "Alice", updated_at: T0 }] });
    const pushed = await s.push(bob.token, { sightings: [sighting()] });
    const pulled = await s.pull(bob.token);
    for (const reply of [pushed, pulled]) {
      const keys = keysOf(reply.json);
      for (const k of ["user_id", "text_by", "updated_by", "received_at", "counts_at", "token", "token_hash", "seq"]) expect(keys.has(k)).toBe(false);
      const text = JSON.stringify(reply.json);
      expect(text).not.toContain(amy.token);
      expect(text).not.toContain(bob.token);
      expect(text).not.toContain("secret query");
      expect(text).not.toContain("Amy");
    }
    expect(pulled.json.sightings.length).toBe(1);
  });

  test("a search sighting is sent with a null context, other contexts are kept", async () => {
    const s = setup(), bob = s.user("Bob"), amy = s.user("Amy");
    const search = sighting({ surface: "search", context: "bun sqlite" }), home = sighting({ context: "Following" }, { created_at: T0 - 99 });
    await s.push(amy.token, { sightings: [search, home] });
    expect((s.db.query("SELECT context FROM sightings WHERE sid = ?").get(search.sid) as any).context).toBe("bun sqlite");
    const r = await s.pull(bob.token);
    const by = Object.fromEntries(r.json.sightings.map((x: any) => [x.sid, x]));
    expect(by[search.sid]).toMatchObject({ surface: "search", context: null });
    expect(by[home.sid].context).toBe("Following");
  });

  test("pages across the four tables with next and more", async () => {
    const s = setup(), bob = s.user("Bob"), amy = s.user("Amy");
    // 6 posts + 6 sightings + 4 trends + 3 authors = 19 rows, plus 2 of Bob's own that never come back.
    await s.push(amy.token, {
      sightings: Array.from({ length: 6 }, (_, i) => sighting({}, { created_at: T0 - 5000 - i })),
      trends: Array.from({ length: 4 }, (_, i) => trend({ name: `t${i}` })),
      authors: Array.from({ length: 3 }, (_, i) => ({ handle: `h${i}`, updated_at: T0 })) });
    await s.push(bob.token, { sightings: [sighting({}, { created_at: T0 - 9000 })], trends: [trend({ name: "own" })] });
    const total = 6 + 6 + 4 + 3 + 1; // Bob's own post is pool data; his sighting and trend are not

    const whole = (await s.pull(bob.token)).json;
    const got: Record<string, any[]> = { posts: [], sightings: [], trends: [], authors: [] };
    let after = 0, pages = 0;
    for (;;) {
      const r = (await s.pull(bob.token, `?after=${after}&limit=4`)).json;
      const n = r.posts.length + r.sightings.length + r.trends.length + r.authors.length;
      expect(n).toBeLessThanOrEqual(4);
      expect(r.next).toBeGreaterThanOrEqual(after);
      expect("searches" in r).toBe(!r.more);
      for (const k of Object.keys(got)) got[k].push(...r[k]);
      after = r.next;
      pages++;
      if (!r.more) break;
      expect(n).toBe(4);
      expect(pages).toBeLessThan(20);
    }
    expect(pages).toBe(Math.ceil(total / 4));
    expect(after).toBe(s.seq());
    for (const k of Object.keys(got)) expect(got[k]).toEqual(whole[k]);
    expect(got.posts.length + got.sightings.length + got.trends.length + got.authors.length).toBe(total);
    expect(new Set(got.sightings.map((x) => x.sid)).size).toBe(6);

    // Nothing new: an empty page that keeps the place.
    const idle = (await s.pull(bob.token, `?after=${after}`)).json;
    expect(idle).toMatchObject({ next: after, more: false, posts: [], sightings: [], trends: [], authors: [] });
    // A later change comes through alone.
    await s.push(amy.token, { trends: [trend({ name: "later" })] });
    const later = (await s.pull(bob.token, `?after=${after}`)).json;
    expect(later.trends.map((t: any) => t.name)).toEqual(["later"]);
    expect(later.posts).toEqual([]);
  });

  test("limit and after are checked", async () => {
    const s = setup(), bob = s.user("Bob"), amy = s.user("Amy");
    for (const q of ["?limit=0", "?limit=-1", "?limit=abc", "?after=-1", "?after=1.5", "?after=1%3BDROP", "?limit=" + "9".repeat(30)]) {
      const r = await s.pull(bob.token, q);
      expect(r.status).toBe(400);
      expect(r.json.ok).toBe(false);
    }
    await s.push(amy.token, { trends: Array.from({ length: 5 }, (_, i) => trend({ name: `t${i}` })) });
    // A limit over 2000 is cut to 2000, not refused.
    expect((await s.pull(bob.token, "?limit=999999")).json.trends.length).toBe(5);
    expect((await s.pull(bob.token, "?limit=1")).json).toMatchObject({ more: true, next: 1 });
  });

  test("a full page is 2000 rows at most", async () => {
    const s = setup(), bob = s.user("Bob"), amy = s.user("Amy");
    for (let b = 0; b < 11; b++) {
      s.clock.sec += 2;
      await s.push(amy.token, { trends: Array.from({ length: 200 }, (_, i) => trend({ name: `t${b}-${i}`, seen_at: T0 })) });
    }
    const first = (await s.pull(bob.token, "?limit=5000")).json;
    expect(first.trends.length).toBe(2000);
    expect(first).toMatchObject({ more: true, next: 2000 });
    const rest = (await s.pull(bob.token, "?after=2000")).json;
    expect(rest.trends.length).toBe(200);
    expect(rest).toMatchObject({ more: false, next: 2200 });
  });

  test("rows last seen more than 30 days ago are never sent, on any page or after", async () => {
    const s = setup(), bob = s.user("Bob"), amy = s.user("Amy");
    const old = sighting({ seen_at: T0 - 60 }, { created_at: T0 - 3600 });
    await s.push(amy.token, { sightings: [old], trends: [trend({ name: "old" })], authors: [{ handle: "old", updated_at: T0 }] });
    const oldSeq = s.seq();

    s.clock.sec = T0 + 31 * DAY;
    const now = s.clock.sec;
    const fresh = sighting({ seen_at: now - 60 }, { created_at: now - 3600 });
    // Uploaded today, but seen 40 days ago: still too old for any pull.
    const backlog = sighting({ seen_at: now - 40 * DAY }, { id: "424242", created_at: null });
    await s.push(amy.token, { sightings: [fresh, backlog], trends: [trend({ name: "new", seen_at: now - 5 }), trend({ name: "stale", seen_at: now - 35 * DAY })],
      authors: [{ handle: "new", updated_at: now }] });

    // The same answer for a first pull and for every place a client may hold.
    for (const query of ["", "?after=0", `?after=${oldSeq}`, "?after=1"]) {
      const r = (await s.pull(bob.token, query)).json;
      expect(r.posts.map((p: any) => p.id)).toEqual([fresh.post.id]);
      expect(r.sightings.map((x: any) => x.sid)).toEqual([fresh.sid]);
      expect(r.trends.map((t: any) => t.name)).toEqual(["new"]);
      expect(r.authors.map((a: any) => a.handle)).toEqual(["new"]);
      expect(r).toMatchObject({ more: false, next: s.seq() });
    }

    // A page that skips rows still moves its place past them.
    let after = 0, seen: string[] = [], pages = 0;
    for (;;) {
      const r = (await s.pull(bob.token, `?after=${after}&limit=1`)).json;
      expect(r.next).toBeGreaterThan(after);
      seen = seen.concat(r.posts.map((p: any) => p.id), r.sightings.map((x: any) => x.sid), r.trends.map((t: any) => t.name));
      after = r.next;
      pages++;
      if (!r.more) break;
      expect(pages).toBeLessThan(20);
    }
    expect(seen).toEqual([fresh.post.id, fresh.sid, "new"]);
    expect(after).toBe(s.seq());

    // Exactly 30 days old is kept; one second more is not, and after=0 is not the only page that obeys it.
    const edge = setup(), eb = edge.user("Bob"), ea = edge.user("Amy");
    await edge.push(ea.token, { authors: [{ handle: "seed", updated_at: T0 }] });
    await edge.push(ea.token, { trends: [trend({ name: "in", seen_at: T0 - 30 * DAY }), trend({ name: "out", seen_at: T0 - 30 * DAY - 1 })] });
    expect((await edge.pull(eb.token)).json.trends.map((t: any) => t.name)).toEqual(["in"]);
    expect((await edge.pull(eb.token, "?after=1")).json.trends.map((t: any) => t.name)).toEqual(["in"]);
  });

  test("an old post comes back on a first pull once it is seen again", async () => {
    const s = setup(), bob = s.user("Bob"), amy = s.user("Amy");
    const old = sighting();
    await s.push(amy.token, { sightings: [old] });
    s.clock.sec = T0 + 45 * DAY;
    const again = sighting({ seen_at: s.clock.sec - 10 });
    await s.push(amy.token, { sightings: [again] });
    const r = (await s.pull(bob.token)).json;
    expect(r.posts.map((p: any) => p.id)).toEqual([old.post.id]);
    expect(r.sightings.map((x: any) => x.sid)).toEqual([again.sid]);
  });
});

describe("searches", () => {
  const search = (context: string, over: any = {}) => sighting({ surface: "search", context, ...over }, { id: String(Math.floor(Math.random() * 1e12) + 1), created_at: null });

  test("a term needs 3 distinct active users within 7 days, and is normalized", async () => {
    const s = setup();
    const [a, b, c, d] = ["A", "B", "C", "D"].map((n) => s.user(n));
    await s.push(a.token, { sightings: [search("AI Agents [latest]", { seen_at: T0 - 100 }), search("ai agents"), search("only two"), search("Old News")] });
    await s.push(b.token, { sightings: [search("  ai agents  ", { seen_at: T0 - 50 }), search("Only Two"), search("old news")] });
    await s.push(c.token, { sightings: [search("Ai Agents   [Latest]", { seen_at: T0 - 200 }), search("old news", { seen_at: T0 - 8 * DAY })] });
    // The same user many times is still one user.
    await s.push(a.token, { sightings: [search("only two"), search("ONLY TWO [latest]")] });
    // Not a search: never counts.
    await s.push(c.token, { sightings: [sighting({ surface: "home", context: "only two" }, { id: "31337", created_at: null })] });

    const r = (await s.pull(d.token)).json;
    expect(r.searches).toEqual([{ term: "ai agents", users: 3, last_seen: T0 - 50 }]);
    // The caller's own searches count too, and the list is the same for everyone.
    expect((await s.pull(a.token)).json.searches).toEqual(r.searches);

    // A banned user stops counting.
    s.db.query("UPDATE users SET status = 'banned' WHERE id = ?").run(c.id);
    expect((await s.pull(d.token)).json.searches).toEqual([]);
    s.db.query("UPDATE users SET status = 'active' WHERE id = ?").run(c.id);

    // A fourth user raises the count; a week later the term is gone.
    await s.push(d.token, { sightings: [search("AI agents")] });
    expect((await s.pull(d.token)).json.searches).toEqual([{ term: "ai agents", users: 4, last_seen: T0 - 50 }]);
    s.clock.sec = T0 + 7 * DAY + 1;
    expect((await s.pull(d.token)).json.searches).toEqual([]);
  });

  test("searches is left out while more pages remain", async () => {
    const s = setup(), bob = s.user("Bob"), amy = s.user("Amy");
    await s.push(amy.token, { trends: [trend({ name: "a" }), trend({ name: "b" })] });
    const page = (await s.pull(bob.token, "?limit=1")).json;
    expect(page.more).toBe(true);
    expect("searches" in page).toBe(false);
    expect((await s.pull(bob.token, `?after=${page.next}&limit=1`)).json.searches).toEqual([]);
  });

  test("terms are grouped in SQL by the stored term, and the list stops at 200", async () => {
    const s = setup();
    const users = ["A", "B", "C", "D"].map((n) => s.user(n));
    const post = (i: number) => String(900_000 + i);
    const row = (i: number) => sighting({ surface: "search", context: `Term ${i}`, seen_at: T0 - i }, { id: post(i), created_at: null });
    for (const u of users.slice(0, 3)) {
      await s.push(u.token, { sightings: Array.from({ length: 200 }, (_, i) => row(i)) });
      await s.push(u.token, { sightings: Array.from({ length: 5 }, (_, i) => row(200 + i)) });
    }
    // The normalized term is stored at push time, so grouping never reads a context.
    expect((s.db.query("SELECT search_term FROM sightings WHERE post_id = ?").get(post(7)) as any).search_term).toBe("term 7");
    expect((s.db.query("SELECT COUNT(*) AS n FROM sightings WHERE search_term IS NULL").get() as any).n).toBe(0);

    const r = (await s.pull(users[3].token)).json;
    expect(r.searches.length).toBe(200);
    expect(r.searches[0]).toEqual({ term: "term 0", users: 3, last_seen: T0 });
    expect(r.searches[199]).toEqual({ term: "term 199", users: 3, last_seen: T0 - 199 });
    // A term needs its 3 users; the oldest terms fall off the end of the list.
    expect(r.searches.map((x: any) => x.term)).not.toContain("term 200");

    // An index serves the `surface = 'search' AND seen_at >= ?` scan the grouping starts from.
    const plan = (s.db.query(`EXPLAIN QUERY PLAN SELECT search_term, user_id, seen_at FROM sightings
      WHERE surface = 'search' AND seen_at >= ?1 AND search_term IS NOT NULL GROUP BY search_term`).all() as any[])
      .map((x) => x.detail).join("; ");
    expect(plan).toContain("sightings_terms");
  });
});

describe("rate limit", () => {
  test("the 61st request in a minute gets 429 with retry_after", async () => {
    const s = setup(), bob = s.user("Bob"), amy = s.user("Amy");
    for (let i = 0; i < 60; i++) {
      if (i === 30) s.clock.sec += 20;
      expect((await s.call(bob.token, "GET", "/v1/ping")).status).toBe(200);
    }
    const r = await s.call(bob.token, "GET", "/v1/ping");
    expect(r.status).toBe(429);
    expect(r.json).toEqual({ ok: false, error: "rate limited", retry_after: 40, min_version: "0.0.0" });
    expect(r.res.headers.get("retry-after")).toBe("40");
    // A limited push writes nothing.
    expect((await s.push(bob.token, { sightings: [sighting()] })).status).toBe(429);
    expect(s.seq()).toBe(0);
    // It is per user, and bad tokens do not use anyone's budget.
    expect((await s.call(amy.token, "GET", "/v1/ping")).status).toBe(200);
    // The window slides: the first 30 requests age out, the later 30 still count.
    s.clock.sec += 40;
    for (let i = 0; i < 30; i++) expect((await s.call(bob.token, "GET", "/v1/ping")).status).toBe(200);
    const again = await s.call(bob.token, "GET", "/v1/ping");
    expect(again.status).toBe(429);
    expect(again.json.retry_after).toBe(20);
    s.clock.sec += 61;
    expect((await s.call(bob.token, "GET", "/v1/ping")).status).toBe(200);
  });
});

describe("gzip", () => {
  test("the reply is gzipped only when the client accepts it", async () => {
    const s = setup(), bob = s.user("Bob"), amy = s.user("Amy");
    await s.push(amy.token, { trends: [trend()] });
    const get = (headers: Record<string, string>) =>
      s.handler(new Request("http://pool.test/v1/pull", { headers: { authorization: `Bearer ${bob.token}`, "x-xport-version": "1.1.0", ...headers } }));

    const plain = await get({});
    expect(plain.headers.get("content-encoding")).toBeNull();
    const want = await plain.json();

    for (const accept of ["gzip", "br, gzip;q=0.8, deflate", "GZIP"]) {
      const zipped = await get({ "accept-encoding": accept });
      expect(zipped.headers.get("content-encoding")).toBe("gzip");
      expect(zipped.headers.get("content-type")).toContain("application/json");
      const bytes = new Uint8Array(await zipped.arrayBuffer());
      expect([bytes[0], bytes[1]]).toEqual([0x1f, 0x8b]);
      expect(JSON.parse(new TextDecoder().decode(Bun.gunzipSync(bytes)))).toEqual(want);
    }
    for (const accept of ["identity", "br", "gzip;q=0"]) {
      expect((await get({ "accept-encoding": accept })).headers.get("content-encoding")).toBeNull();
    }
    // Errors are gzipped the same way.
    const err = await s.handler(new Request("http://pool.test/v1/ping", { headers: { "accept-encoding": "gzip" } }));
    expect(err.status).toBe(401);
    expect(JSON.parse(new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(await err.arrayBuffer())))).error).toBe("bad token");
  });
});

describe("admin and serve", () => {
  const dirs: string[] = [];
  const stops: (() => void)[] = [];
  const tmp = () => { const d = mkdtempSync(join(tmpdir(), "xps-")); dirs.push(d); return d; };
  afterEach(async () => {
    for (const stop of stops.splice(0)) { try { stop(); } catch { /* already stopped */ } }
    for (const d of dirs.splice(0)) await removeTemp(d);
  });

  /** Runs a command and returns what it printed. */
  function run(fn: () => any): { out: string[]; value: any } {
    const out: string[] = [], real = console.log;
    console.log = (...a: any[]) => { out.push(a.join(" ")); };
    try { return { value: fn(), out }; } finally { console.log = real; }
  }
  /** The same for a command that awaits. */
  async function runAsync(fn: () => Promise<any>): Promise<{ out: string[]; value: any }> {
    const out: string[] = [], real = console.log;
    console.log = (...a: any[]) => { out.push(a.join(" ")); };
    try { return { value: await fn(), out }; } finally { console.log = real; }
  }

  test("add-user prints a token once and stores only its hash", async () => {
    const path = join(tmp(), "nested", "server.db");
    const { out } = run(() => cmdAdmin({ pos: ["add-user", "Bob", "Smith"], flags: { db: path } }));
    const token = out[out.length - 1];
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token, "base64url").length).toBe(32);

    const db = new Database(path);
    const users = db.query("SELECT * FROM users").all() as any[];
    expect(users.length).toBe(1);
    expect(users[0]).toMatchObject({ name: "Bob Smith", status: "active", token_hash: createHash("sha256").update(token).digest("hex") });
    expect(JSON.stringify(users)).not.toContain(token);
    db.close();
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);

    // The printed token works, and a second user gets a different one.
    const live = openServerDb(path);
    const res = await createHandler(live)(new Request("http://pool.test/v1/ping", { headers: { authorization: `Bearer ${token}`, "x-xport-version": "1.1.0" } }));
    expect(await res.json()).toMatchObject({ ok: true, user: "Bob Smith" });
    live.close();
    const second = run(() => cmdAdmin({ pos: ["add-user", "Amy"], flags: { db: path } })).out.pop();
    expect(second).not.toBe(token);

    expect(() => cmdAdmin({ pos: ["add-user"], flags: { db: path } })).toThrow();
    expect(() => cmdAdmin({ pos: ["add-user", "x".repeat(101)], flags: { db: path } })).toThrow();
    expect(() => cmdAdmin({ pos: [], flags: { db: path } })).toThrow(/usage/);
    expect(() => cmdAdmin({ pos: ["drop-all"], flags: { db: path } })).toThrow(/usage/);
  });

  test("users lists id, name, status, created, last push and sighting count", async () => {
    const path = join(tmp(), "server.db");
    const db = openServerDb(path);
    const bob = addUser(db, "Bob", T0), amy = addUser(db, "Amy", T0);
    const handler = createHandler(db, { now: () => T0 * 1000 });
    await handler(new Request("http://pool.test/v1/push", { method: "POST", body: JSON.stringify({ sightings: [sighting(), sighting()] }),
      headers: { authorization: `Bearer ${bob.token}`, "x-xport-version": "1.1.0" } }));
    db.close();
    run(() => cmdAdmin({ pos: ["ban", String(amy.id)], flags: { db: path } }));

    const { out } = run(() => cmdAdmin({ pos: ["users"], flags: { db: path } }));
    const rows = out.map((l) => l.split("\t"));
    expect(rows[0]).toEqual(["id", "name", "status", "created", "last push", "sightings"]);
    expect(rows[1]).toEqual([String(bob.id), "Bob", "active", "2027-01-15 08:00", "2027-01-15 08:00", "2"]);
    expect(rows[2]).toEqual([String(amy.id), "Amy", "banned", "2027-01-15 08:00", "-", "0"]);
    expect(out.join("\n")).not.toContain(bob.token);

    run(() => cmdAdmin({ pos: ["unban", String(amy.id)], flags: { db: path } }));
    expect(run(() => cmdAdmin({ pos: ["users"], flags: { db: path } })).out[2]).toContain("active");
    expect(() => cmdAdmin({ pos: ["ban", "999"], flags: { db: path } })).toThrow();
    expect(() => cmdAdmin({ pos: ["ban", "1 OR 1=1"], flags: { db: path } })).toThrow();
  });

  test("min-version sets the oldest client the server accepts", async () => {
    const path = join(tmp(), "server.db");
    run(() => cmdAdmin({ pos: ["min-version", "1.2.0"], flags: { db: path } }));
    const db = openServerDb(path);
    expect(db.query("SELECT value FROM meta WHERE key = 'min_version'").get()).toEqual({ value: "1.2.0" });
    const bob = addUser(db, "Bob");
    const ping = (v: string) => createHandler(db)(new Request("http://pool.test/v1/ping", { headers: { authorization: `Bearer ${bob.token}`, "x-xport-version": v } }));
    expect((await ping("1.1.0")).status).toBe(426);
    const ok = await ping("1.2.0");
    expect(await ok.json()).toEqual({ ok: true, user: "Bob", min_version: "1.2.0" });
    db.close();
    for (const v of ["", "1.2", "v1.2.0", "1.2.0-beta", "a.b.c"]) {
      expect(() => cmdAdmin({ pos: ["min-version", v], flags: { db: path } })).toThrow();
    }
    expect(() => cmdAdmin({ pos: ["min-version"], flags: { db: path } })).toThrow();
  });

  test("serve --port listens on 127.0.0.1 only", async () => {
    const path = join(tmp(), "server.db");
    const token = run(() => cmdAdmin({ pos: ["add-user", "Bob"], flags: { db: path } })).out.pop()!;
    const { value: server, out } = await runAsync(() => cmdServe({ pos: [], flags: { port: "0", db: path } }));
    stops.push(() => server.stop(true));
    expect(server.hostname).toBe("127.0.0.1");
    expect(out.join("\n")).not.toContain(token);
    const res = await fetch(`http://127.0.0.1:${server.port}/v1/ping`, { headers: { authorization: `Bearer ${token}`, "x-xport-version": "1.1.0" } });
    expect(await res.json()).toEqual({ ok: true, user: "Bob", min_version: "0.0.0" });
    // An oversized body is refused. Some systems deliver the 413, others only see the dropped connection.
    const big = await fetch(`http://127.0.0.1:${server.port}/v1/push`, { method: "POST", body: "x".repeat(MAX_BODY + 1),
      headers: { authorization: `Bearer ${token}`, "x-xport-version": "1.1.0" } }).then((r) => r.status, (e: any) => String(e?.code));
    expect([413, "ECONNRESET"]).toContain(big);

    await expect(cmdServe({ pos: [], flags: { port: "8787", socket: "/tmp/x.sock", db: path } })).rejects.toThrow();
    for (const port of ["abc", "70000", "-1", true]) await expect(cmdServe({ pos: [], flags: { port, db: path } })).rejects.toThrow();
  });

  test.skipIf(process.platform === "win32")("serve --socket makes an owner-only socket and refuses a second run", async () => {
    const dir = tmp(), sock = join(dir, "x.sock"), path = join(dir, "server.db");
    const token = run(() => cmdAdmin({ pos: ["add-user", "Bob"], flags: { db: path } })).out.pop()!;
    const { value: server } = await runAsync(() => cmdServe({ pos: [], flags: { socket: sock, db: path } }));
    stops.push(() => server.stop(true));
    const st = statSync(sock);
    expect(st.isSocket()).toBe(true);
    expect(st.mode & 0o777).toBe(0o600);
    const res = await fetch("http://localhost/v1/ping", { unix: sock, headers: { authorization: `Bearer ${token}`, "x-xport-version": "1.1.0" } } as any);
    expect(await res.json()).toMatchObject({ ok: true, user: "Bob" });

    // A live server answers on the socket, so a second run says where it is running and stops.
    await expect(cmdServe({ pos: [], flags: { socket: sock, db: join(dir, "other.db") } })).rejects.toThrow(`already running at ${sock}`);
    expect(statSync(sock).isSocket()).toBe(true);
    // The first server is untouched by the refused run.
    const still = await fetch("http://localhost/v1/ping", { unix: sock, headers: { authorization: `Bearer ${token}`, "x-xport-version": "1.1.0" } } as any);
    expect(await still.json()).toMatchObject({ ok: true, user: "Bob" });

    // A socket file nothing answers on is stale, and is replaced. Killing a listening process
    // leaves its file behind, which is what a crash does.
    stops.splice(0).forEach((stop) => stop());
    const squatter = Bun.spawn([process.execPath, "-e",
      `require("node:net").createServer(() => {}).listen(${JSON.stringify(sock)}); console.log("up");`],
      { stdout: "pipe", stderr: "ignore" });
    const reader = squatter.stdout.getReader(), decoder = new TextDecoder();
    let seen = "";
    while (!seen.includes("up")) {
      const { value, done } = await reader.read();
      if (done) break;
      seen += decoder.decode(value, { stream: true });
    }
    squatter.kill(9);
    await squatter.exited;
    expect(statSync(sock).isSocket()).toBe(true); // the file outlives the process that made it
    const { value: again, out } = await runAsync(() => cmdServe({ pos: [], flags: { socket: sock, db: path } }));
    stops.push(() => again.stop(true));
    expect(out.join("\n")).toContain("listening on socket");
    const third = await fetch("http://localhost/v1/ping", { unix: sock, headers: { authorization: `Bearer ${token}`, "x-xport-version": "1.1.0" } } as any);
    expect(await third.json()).toMatchObject({ ok: true, user: "Bob" });

    // A plain file in the way is never deleted.
    const file = join(dir, "notes.txt");
    await Bun.write(file, "keep me");
    await expect(cmdServe({ pos: [], flags: { socket: file, db: path } })).rejects.toThrow(/not a socket/);
    expect(await Bun.file(file).text()).toBe("keep me");
  });

  test.skipIf(process.platform === "win32")("a probe that cannot connect is no proof the socket is stale", async () => {
    const dir = tmp(), sock = join(dir, "x.sock"), path = join(dir, "server.db");
    /** Leaves a socket file behind, which is what a killed server does. */
    const staleSocket = async () => {
      const squatter = Bun.spawn([process.execPath, "-e",
        `require("node:net").createServer(() => {}).listen(${JSON.stringify(sock)}); console.log("up");`],
        { stdout: "pipe", stderr: "ignore" });
      const reader = squatter.stdout.getReader(), decoder = new TextDecoder();
      let seen = "";
      while (!seen.includes("up")) {
        const { value, done } = await reader.read();
        if (done) break;
        seen += decoder.decode(value, { stream: true });
      }
      squatter.kill(9);
      await squatter.exited;
      expect(statSync(sock).isSocket()).toBe(true);
    };
    await staleSocket();

    const real = Bun.connect;
    try {
      // Any failure other than a refused or missing socket could be a slow live server.
      (Bun as any).connect = (opts: any) => {
        opts.socket.connectError?.({}, { code: "EPERM" });
        return Promise.resolve();
      };
      await expect(cmdServe({ pos: [], flags: { socket: sock, db: path } })).rejects.toThrow(`already running at ${sock}`);
      expect(existsSync(sock)).toBe(true);

      // A probe that never settles is a timeout, and is treated the same way.
      (Bun as any).connect = () => new Promise(() => {});
      await expect(cmdServe({ pos: [], flags: { socket: sock, db: path } })).rejects.toThrow(`already running at ${sock}`);
      expect(existsSync(sock)).toBe(true);
    } finally {
      (Bun as any).connect = real;
    }

    // With a working probe the leftover file is stale, so it is replaced.
    const { value: server } = await runAsync(() => cmdServe({ pos: [], flags: { socket: sock, db: path } }));
    stops.push(() => server.stop(true));
    const res = await fetch("http://localhost/v1/ping", { unix: sock } as any);
    expect(res.status).toBe(401);
  });
});
