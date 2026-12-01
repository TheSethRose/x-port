#!/usr/bin/env python3
"""Keep the voice guide honest: test its patterns on new posts, then refit.

A pattern is a writing choice (a question, a link, 3+ lines) paired with a reader
action (replies, likes, reposts, bookmarks, or the code-weighted total). It says the
choice goes with more or less of that action per view.

Each run does four things, in this order:
  1. Forward test. Every pattern already in the ledger is scored on posts first seen
     since the last run. The pattern was fixed before those posts existed, so this is
     a real prediction test. Result: confirmed, reversed, flat or too few.
  2. Refit. All posts to date are compared again. A pattern HOLDS when it shows on a
     random 70% of posts, the same way on the other 30%, and the same way in both the
     smaller-reach and larger-reach halves. New HOLDS patterns join the ledger.
  3. Status, by fixed rules:
       retired      2 reversed forward tests in a row
       active       2 or more confirmed forward tests
       provisional  HOLDS on the refit, fewer than 2 confirmed forward tests
       unproven     anything else (kept in the ledger, left out of the guide)
  4. Write the ledger and the table between the tune markers in references/voice.md.

Only original posts by other authors are used (English, 1,000 or more views). The
user's own posts never shape a pattern. They are read only to score posts this skill
handed over (see `log`), against the account's own median.

Rates are compared inside the page type a post was seen on (Following, For you, top
posts, other), so a viral page is not compared with a quiet one.

Usage:
  tune.py run --exclude <handle>     first run: names the user's handle, saved in the ledger
  tune.py run                        later runs
  tune.py run --until "2026-11-30 00:00"   replay: use only posts first seen up to then
  tune.py run --dry-run              print the report, write nothing
  tune.py log < post.txt             record a post that was handed to the user
  tune.py status                     print the ledger summary
  tune.py read [--hours 24]          list the best and worst recent posts, for the [read] notes

`--until` replays use each post's latest counts, not its counts at that time.
"""
import argparse, datetime as dt, difflib, json, math, os, re, sqlite3, statistics as st, sys, time
from collections import defaultdict

from weights import action_weights

HERE = os.path.dirname(os.path.realpath(__file__))
SUPPORT = os.path.expanduser("~/Library/Application Support/X-Port")
DEFAULT_DB = os.environ.get("XPORT_DB", "").strip() or os.path.join(SUPPORT, "xport.db")

MIN_VIEWS = 1000        # a post needs this many views for a rate to mean anything
MIN_GROUP = 6           # posts needed on each side of a comparison
MIN_GAP = 0.2           # standard deviations; smaller gaps count as flat
CONFIRMS_TO_ACTIVATE = 2
REVERSALS_TO_RETIRE = 2
MATURE_HOURS = 24       # a handed-over post is scored once it is this old
ACTIONS = ("weighted", "reply", "like", "repost", "bookmark")
ACTION_LABEL = {"weighted": "weighted total", "reply": "replies", "like": "likes", "repost": "reposts", "bookmark": "bookmarks"}
START, END = "<!-- tune:start (written by scripts/tune.py; do not edit by hand) -->", "<!-- tune:end -->"
EMOJI = re.compile("[\U0001F300-\U0001FAFF☀-➿\U0001F1E6-\U0001F1FF]")


def choices(text, cut, media, links):
    """The writing choices measured on each post. Add a choice here to put it on trial."""
    body = re.sub(r"https?://\S+", "", text).strip()
    lines = [l for l in body.split("\n") if l.strip()]
    first = lines[0] if lines else ""
    n = len(body)
    return {
        "a question": "?" in body,
        "3 or more lines": len(lines) >= 3,
        "one line only": (not cut) and len(lines) == 1,
        'says "you"': bool(re.search(r"\b(you|your|you're|you’re)\b", body, re.I)),
        'says "I", "me" or "my"': bool(re.search(r"\b(I|I'm|I’m|I've|I’ve|my|me)\b", body)),
        "media": media != "",
        "a link": bool(links) or "http" in text,
        "an @mention": "@" in body,
        "a number": bool(re.search(r"\d", body)),
        "an emoji": bool(EMOJI.search(body)),
        "a word in capitals": bool(re.search(r"\b[A-Z]{4,}\b", body)),
        "80 characters or fewer": (not cut) and n <= 80,
        "81 to 200 characters": (not cut) and 80 < n <= 200,
        "201 to 280 characters": (not cut) and 200 < n <= 280,
        "over 280 characters": cut or n > 280,
        "first line of 60 characters or fewer": len(first) <= 60,
        "first line over 120 characters": len(first) > 120,
    }


def page(seen):
    s = seen or ""
    if "home|Following" in s: return "following"
    if "top_posts" in s: return "top"
    if "home|For you" in s: return "foryou"
    return "other"


def load_posts(con, handle, until):
    like_weight, reply_weight, repost_weight = action_weights(fallback=True)
    rows = con.execute(
        """select p.*, (select group_concat(distinct s.surface||'|'||coalesce(s.context,''))
                        from sightings s where s.post_id = p.id) as seen
           from posts p
           where p.kind = 'post' and p.lang = 'en' and p.views >= ? and p.likes is not null
             and lower(p.author) <> lower(?) and p.first_seen <= ?""",
        (MIN_VIEWS, handle, until),
    ).fetchall()
    posts = []
    for r in rows:
        v = r["views"]
        like, reply, repost, bm = ((r[k] or 0) / v for k in ("likes", "replies", "reposts", "bookmarks"))
        posts.append({
            "first_seen": r["first_seen"], "page": page(r["seen"]), "views": v,
            "train": (int(r["id"]) // 1000) % 10 < 7,
            "c": choices(r["text"] or "", r["text_cut"] == 1, r["media"] or "", r["links"]),
            "like": like, "reply": reply, "repost": repost, "bookmark": bm,
            # Likes, replies and reposts weighted as the ranking code weights them (references/algorithm.md).
            # Shares and quotes are not captured. Bookmarks carry no weight.
            "weighted": like_weight * like + reply_weight * reply + repost_weight * repost,
        })
    for a in ACTIONS:
        by_page = defaultdict(list)
        for p in posts: by_page[p["page"]].append(math.log(p[a] * 1000 + 0.05))
        for p in posts:
            vals = by_page[p["page"]]
            p["z_" + a] = (math.log(p[a] * 1000 + 0.05) - st.mean(vals)) / (st.pstdev(vals) or 1)
    return posts


def gap(sub, choice, action):
    w = [p["z_" + action] for p in sub if p["c"].get(choice)]
    wo = [p["z_" + action] for p in sub if not p["c"].get(choice)]
    if len(w) < MIN_GROUP or len(wo) < MIN_GROUP: return None, len(w), len(wo)
    return st.mean(w) - st.mean(wo), len(w), len(wo)


def median_rate(sub, choice, action, flag):
    vals = [p[action] * 1000 for p in sub if bool(p["c"].get(choice)) == flag]
    return round(st.median(vals), 2) if vals else None


def refit(posts):
    """Verdict for every choice and action on all posts to date."""
    if len(posts) < 4 * MIN_GROUP: return {}
    mid = st.median(p["views"] for p in posts)
    parts = [[p for p in posts if p["train"]], [p for p in posts if not p["train"]],
             [p for p in posts if p["views"] < mid], [p for p in posts if p["views"] >= mid]]
    out = {}
    for c in posts[0]["c"]:
        for a in ACTIONS:
            t, h, s, b = (gap(part, c, a)[0] for part in parts)
            if None in (t, h, s, b): verdict, direction = "too few", None
            elif t * h > 0 and s * b > 0 and t * s > 0 and min(abs(t), abs(h)) >= MIN_GAP:
                verdict, direction = "HOLDS", ("up" if t > 0 else "down")
            elif t * h > 0: verdict, direction = "weak", ("up" if t > 0 else "down")
            else: verdict, direction = "fails", None
            out[f"{c} -> {a}"] = {"choice": c, "action": a, "verdict": verdict, "direction": direction,
                                  "with": median_rate(posts, c, a, True), "without": median_rate(posts, c, a, False),
                                  "n": sum(1 for p in posts if p["c"].get(c))}
    return out


def status_of(p):
    if p["reversals_in_a_row"] >= REVERSALS_TO_RETIRE: return "retired"
    if p["confirms"] >= CONFIRMS_TO_ACTIVATE: return "active"
    if p["verdict"] == "HOLDS" and p.get("fit_direction") == p["direction"]: return "provisional"
    return "unproven"


def score_handed_posts(con, ledger, now):
    handle = ledger["handle"]
    if not handle: return
    own = con.execute("select id, text, created_at, last_seen, views, likes from posts where lower(author) = lower(?) and kind = 'post'", (handle,)).fetchall()
    norm = lambda s: re.sub(r"\s+", " ", (s or "")).strip().lower()
    for h in ledger["posts"]:
        if h["status"] in ("hit", "miss", "not posted"): continue
        best, score = None, 0.0
        for r in own:
            if r["created_at"] < h["handed_at"] - 3600: continue
            ratio = difflib.SequenceMatcher(None, norm(h["text"]), norm(r["text"])).ratio()
            if ratio > score: best, score = r, ratio
        if not best or score < 0.8:
            if now - h["handed_at"] > 7 * 86400: h["status"] = "not posted"
            continue
        h["id"] = best["id"]
        age_h = (best["last_seen"] - best["created_at"]) / 3600
        others = [r for r in own if r["id"] != best["id"] and (r["last_seen"] - r["created_at"]) / 3600 >= MATURE_HOURS and r["views"]]
        if age_h < MATURE_HOURS or len(others) < 5:
            h["status"] = "pending"
            continue
        h.update(views=best["views"], likes=best["likes"],
                 median_views=st.median(r["views"] for r in others), median_likes=st.median(r["likes"] or 0 for r in others))
        h["status"] = "hit" if (best["views"] or 0) > h["median_views"] else "miss"


def guide_block(ledger, run):
    stamp = dt.datetime.fromtimestamp(run["until"]).strftime("%Y-%m-%d %H:%M")
    f = run["forward"]
    lines = [START, "",
             f"Last run: {stamp}. {run['posts_total']} posts by other authors, {run['posts_new']} of them new since the run before.",
             f"Forward tests this run: {f['confirmed']} confirmed, {f['reversed']} reversed, {f['flat']} flat, {f['too few']} with too few posts.", "",
             "Numbers are medians per 1,000 views: posts with the choice, then posts without it.", "",
             "| Choice | Reader action | With | Without | Direction | Status | Forward tests |", "|---|---|---|---|---|---|---|"]
    order = {"active": 0, "provisional": 1}
    shown = sorted((p for p in ledger["patterns"].values() if p["status"] in order),
                   key=lambda p: (order[p["status"]], ACTIONS.index(p["action"]), p["choice"]))
    for p in shown:
        passed = sum(1 for t in p["tests"] if t["result"] == "confirmed")
        failed = sum(1 for t in p["tests"] if t["result"] == "reversed")
        lines.append(f"| {p['choice']} | {ACTION_LABEL[p['action']]} | {p['with']} | {p['without']} | {p['direction']} | {p['status']} | {passed} passed, {failed} failed |")
    if not shown: lines.append("| none yet | | | | | | |")
    retired = sorted(f"{p['choice']} ({ACTION_LABEL[p['action']]}, {p['direction']})" for p in ledger["patterns"].values() if p["status"] == "retired")
    lines += ["", "Retired after 2 failed forward tests in a row: " + ("; ".join(retired) if retired else "none") + ".", "", END]
    return "\n".join(lines)


def cmd_run(args):
    now = int(time.time())
    until = int(dt.datetime.strptime(args.until, "%Y-%m-%d %H:%M").timestamp()) if args.until else now
    ledger = load_ledger(args.ledger)
    if args.exclude: ledger["handle"] = args.exclude.lstrip("@")
    if not ledger["handle"]: sys.exit("tune: name the user's handle once with --exclude <handle>")
    con = sqlite3.connect(f"file:{args.db}?mode=ro", uri=True); con.row_factory = sqlite3.Row
    posts = load_posts(con, ledger["handle"], until)
    since = ledger["scored_through"]
    new = [p for p in posts if since is not None and p["first_seen"] > since]
    stamp = dt.datetime.fromtimestamp(until).strftime("%Y-%m-%d %H:%M")
    changes, forward = [], {"confirmed": 0, "reversed": 0, "flat": 0, "too few": 0}

    # 1. forward test: patterns fixed before these posts existed
    for key, p in ledger["patterns"].items():
        if since is None: break
        before = p["status"]
        g, n_with, n_without = gap(new, p["choice"], p["action"])
        if g is None: result = "too few"
        elif abs(g) < MIN_GAP: result = "flat"
        else: result = "confirmed" if (g > 0) == (p["direction"] == "up") else "reversed"
        p["tests"].append({"at": stamp, "with": n_with, "without": n_without, "gap": None if g is None else round(g, 2), "result": result})
        if result == "confirmed": p["confirms"] += 1; p["reversals_in_a_row"] = 0
        elif result == "reversed": p["reversals_in_a_row"] += 1
        if before in ("active", "provisional"): forward[result] += 1
        p["_before"] = before

    # 2. refit on everything to date
    for key, fit in refit(posts).items():
        p = ledger["patterns"].get(key)
        if p is None:
            if fit["verdict"] != "HOLDS": continue
            p = ledger["patterns"][key] = {"choice": fit["choice"], "action": fit["action"], "direction": fit["direction"],
                                           "since": stamp, "confirms": 0, "reversals_in_a_row": 0, "tests": [], "_before": "new"}
        p.update(verdict=fit["verdict"], fit_direction=fit["direction"], n=fit["n"])
        p["with"], p["without"] = fit["with"], fit["without"]

    # 3. status by fixed rules
    for key, p in ledger["patterns"].items():
        p["status"] = status_of(p)
        before = p.pop("_before", p["status"])
        if p["status"] == "retired" and before != "retired": p["confirms"] = 0
        if before != p["status"]: changes.append((before, p["status"], p))

    score_handed_posts(con, ledger, now)
    tested = forward["confirmed"] + forward["reversed"] + forward["flat"]
    run = {"at": dt.datetime.fromtimestamp(now).strftime("%Y-%m-%d %H:%M"), "until": until, "posts_total": len(posts), "posts_new": len(new),
           "forward": forward, "hit_rate": round(forward["confirmed"] / tested, 2) if tested else None}
    ledger["runs"].append(run); ledger["scored_through"] = until

    # report
    print(f"run through {stamp}: {len(posts)} posts by other authors, {len(new)} new since the last run")
    if since is None: print("first run: nothing to forward-test yet")
    else:
        rate = "n/a" if run["hit_rate"] is None else f"{int(run['hit_rate'] * 100)}%"
        print(f"forward tests on guide patterns: {forward['confirmed']} confirmed, {forward['reversed']} reversed, {forward['flat']} flat, {forward['too few']} too few | confirmed {rate} of those tested")
    counts = defaultdict(int)
    for p in ledger["patterns"].values(): counts[p["status"]] += 1
    print("patterns:", ", ".join(f"{counts[s]} {s}" for s in ("active", "provisional", "retired", "unproven")))
    print("\nstatus changes:" if changes else "\nstatus changes: none")
    for before, after, p in sorted(changes, key=lambda c: (c[1], c[2]["action"], c[2]["choice"])):
        last = p["tests"][-1]["result"] if p["tests"] else "no test yet"
        print(f"  {before} -> {after}: {p['choice']} -> {ACTION_LABEL[p['action']]} {p['direction']} ({p['with']} / {p['without']}; last forward test: {last})")
    handed = ledger["posts"]
    if handed:
        tally = defaultdict(int)
        for h in handed: tally[h["status"]] += 1
        print("\nhanded-over posts:", ", ".join(f"{v} {k}" for k, v in sorted(tally.items())))
        for h in handed:
            if h["status"] in ("hit", "miss"):
                print(f"  {h['status']}: {h['views']} views against an account median of {int(h['median_views'])} | {h['text'][:60]!r}")

    if args.dry_run: print("\ndry run: nothing written"); return
    save_ledger(args.ledger, ledger)
    guide = open(args.guide).read()
    block = guide_block(ledger, run)
    if START in guide and END in guide:
        guide = guide[:guide.index(START)] + block + guide[guide.index(END) + len(END):]
    else:
        sys.exit(f"tune: markers not found in {args.guide}; ledger saved, guide not changed")
    open(args.guide, "w").write(guide)
    print(f"\nwrote {args.ledger}\nwrote the table in {args.guide}")


def cmd_log(args):
    text = sys.stdin.read().strip()
    if not text: sys.exit("tune log: pass the post text on stdin")
    ledger = load_ledger(args.ledger)
    ledger["posts"].append({"text": text, "handed_at": int(time.time()), "status": "pending"})
    save_ledger(args.ledger, ledger)
    print(f"logged ({len(text)} characters). {len(ledger['posts'])} handed-over posts on record.")


def cmd_status(args):
    ledger = load_ledger(args.ledger)
    print(f"handle: {ledger['handle'] or 'not set'} | runs: {len(ledger['runs'])} | handed-over posts: {len(ledger['posts'])}")
    for r in ledger["runs"][-7:]:
        rate = "n/a" if r["hit_rate"] is None else f"{int(r['hit_rate'] * 100)}%"
        print(f"  {r['at']}: {r['posts_total']} posts, {r['posts_new']} new, forward {r['forward']}, confirmed {rate} of those tested")
    for s in ("active", "provisional", "retired"):
        for p in ledger["patterns"].values():
            if p["status"] == s: print(f"  {s:11s} {p['choice']} -> {ACTION_LABEL[p['action']]} {p['direction']} ({p['with']} / {p['without']})")


def cmd_read(args):
    """Best and worst recent posts by weighted actions per view, Following tab first."""
    like_weight, reply_weight, repost_weight = action_weights(fallback=True)
    ledger = load_ledger(args.ledger)
    con = sqlite3.connect(f"file:{args.db}?mode=ro", uri=True); con.row_factory = sqlite3.Row
    cutoff = int(time.time()) - args.hours * 3600
    rows = con.execute(
        """select p.author, p.text, p.text_cut, p.views, p.likes, p.replies, p.reposts, p.bookmarks,
                  exists(select 1 from sightings s where s.post_id = p.id and s.context = 'Following') as following
           from posts p where p.kind = 'post' and p.lang = 'en' and p.views >= 3000 and p.likes is not null
             and lower(p.author) <> lower(?) and p.first_seen >= ?""", (ledger["handle"], cutoff)).fetchall()
    for label, flag in (("Following tab", 1), ("everywhere else", 0)):
        sub = sorted((r for r in rows if r["following"] == flag),
                     key=lambda r: -(like_weight * (r["likes"] or 0) + reply_weight * (r["replies"] or 0) + repost_weight * (r["reposts"] or 0)) / r["views"])
        if len(sub) < 2 * args.n: print(f"\n{label}: only {len(sub)} posts, skipped"); continue
        for title, part in ((f"best {args.n}", sub[:args.n]), (f"worst {args.n}", sub[-args.n:])):
            print(f"\n== {label}, {title} of {len(sub)} (weighted total | replies | likes | bookmarks, per 1,000 views)")
            for r in part:
                v = r["views"] / 1000
                w = (like_weight * (r["likes"] or 0) + reply_weight * (r["replies"] or 0) + repost_weight * (r["reposts"] or 0)) / v
                text = " / ".join(l.strip() for l in (r["text"] or "").split("\n") if l.strip())[:200]
                print(f"{w:6.1f} | {(r['replies'] or 0) / v:5.1f} | {(r['likes'] or 0) / v:5.1f} | {(r['bookmarks'] or 0) / v:5.1f} | @{r['author']}{' [cut]' if r['text_cut'] else ''}: {text}")


def load_ledger(path):
    if os.path.exists(path): return json.load(open(path))
    return {"handle": "", "scored_through": None, "runs": [], "patterns": {}, "posts": []}


def save_ledger(path, ledger):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    json.dump(ledger, open(tmp, "w"), indent=1)
    os.replace(tmp, path)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("command", choices=("run", "log", "status", "read"))
    ap.add_argument("--db", default=DEFAULT_DB)
    ap.add_argument("--ledger", default=os.path.join(SUPPORT, "voice-ledger.json"))
    ap.add_argument("--guide", default=os.path.join(HERE, "..", "references", "voice.md"))
    ap.add_argument("--exclude", default="", help="the user's handle; needed on the first run only")
    ap.add_argument("--until", default="", help='replay cutoff, local time, "YYYY-MM-DD HH:MM"')
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--hours", type=int, default=24, help="read: how far back to look")
    ap.add_argument("-n", type=int, default=10, help="read: how many best and worst posts to list")
    args = ap.parse_args()
    {"run": cmd_run, "log": cmd_log, "status": cmd_status, "read": cmd_read}[args.command](args)


if __name__ == "__main__":
    main()
