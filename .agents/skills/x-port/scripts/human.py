#!/usr/bin/env python3
"""Check a draft against how people in the capture really write, and against the user's own verdicts.

The user's verdicts are the answer key. Each post they reject or accept is saved with
`label`. A judge's opinion of a new draft counts only when, on the same sheet, the judge
also scores the posts the user rejected above real posts by other people. A draft passes
when it scores like the real posts on that sheet and below every rejected post.

Real posts here are original posts by other authors: English, 280 characters or
fewer, full text captured, 1,000 or more views.

Usage:
  human.py profile                    how real posts are written, as shares
  human.py check < draft.txt          where the draft differs from real posts
  human.py examples [-n 12]           real posts to write from: short, recent, did well
  human.py label rejected < post.txt  save the user's verdict on a post (rejected or accepted)
  human.py sheet < drafts.txt         a blind sheet for a judge: saved verdicts, real posts, new drafts
  human.py score < reply.txt          check the judge against the verdicts, then score the drafts

`sheet` reads new drafts from stdin, separated by a line holding only `---`. With no
drafts it only tests the judge. `--exclude <handle>` leaves the user's own posts out. It
defaults to the handle saved in the tune ledger.
"""
import argparse, json, os, random, re, sqlite3, statistics as st, sys, time

SUPPORT = os.path.expanduser("~/Library/Application Support/X-Port")
DEFAULT_DB = os.environ.get("XPORT_DB", "").strip() or os.path.join(SUPPORT, "xport.db")
VERDICTS = os.path.join(SUPPORT, "verdicts.json")
SHEET_KEY = os.path.join(SUPPORT, "sheet-key.json")
RARE = 0.15        # a habit found in under 15% of real posts counts as unusual
RANK = 0.85        # a valid judge scores a rejected post above a real one in at least this share of pairs
PASS_SHARE = 0.8   # a draft passes when it scores no higher than this share of the real posts on the sheet
EMOJI = re.compile("[\U0001F300-\U0001FAFF☀-➿\U0001F1E6-\U0001F1FF]")
CASUAL = re.compile(r"\b(just|really|literally|genuinely|actually|honestly|kinda|pretty|so|very|lol|lmao|damn|shit|fuck\w*|insane|crazy|wild|wtf|bro|man|yeah|nah|gonna|wanna|tbh|imo)\b", re.I)


def sentences(text):
    body = re.sub(r"https?://\S+", "", text).strip()
    parts = [s.strip() for s in re.split(r"(?<=[.!?…])\s+|\n+", body) if s.strip()]
    return body, parts


def habits(text):
    """Wording habits of one post. Each is true or false."""
    body, sents = sentences(text)
    words = [len(s.split()) for s in sents] or [0]
    letters = [s for s in sents if re.search(r"[A-Za-z]", s)]
    return {
        "ends with no punctuation": bool(body) and body[-1] not in ".!?…\"”')",
        "every sentence ends with a period": len(letters) >= 2 and all(s.endswith(".") for s in letters),
        "every sentence starts with a capital": len(letters) >= 2 and all(re.match(r"[^A-Za-z]*[A-Z]", s) for s in letters),
        "starts lowercase": bool(re.match(r"[^A-Za-z]*[a-z]", body)),
        "one sentence only": len(sents) == 1,
        "four or more sentences": len(sents) >= 4,
        "last sentence is 4 words or fewer (2+ sentences)": len(sents) >= 2 and words[-1] <= 4,
        "all sentences within 4 words of each other (3+ sentences)": len(sents) >= 3 and max(words) - min(words) <= 4,
        'says "I", "me" or "my"': bool(re.search(r"\b(I|I'm|I’m|I've|I’ve|I'd|I’d|my|me|we|our)\b", body)),
        "has a contraction": bool(re.search(r"\w[’'](s|t|re|ve|ll|d|m)\b", body)),
        "has a casual or intensifier word": bool(CASUAL.search(body)),
        "has an exclamation mark": "!" in body,
        "has a comma": "," in body,
        "has an emoji": bool(EMOJI.search(body)),
        "has a list of three with 'and'": bool(re.search(r"\b[\w’' ]+, [\w’' ]+,? and [\w’' ]+", body)),
        "has a colon, semicolon or dash break": bool(re.search(r"[:;]\s|\s[—–-]\s|—", body)),
    }


def load(db, exclude, extra=""):
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True); con.row_factory = sqlite3.Row
    return con.execute(
        f"""select p.id, p.author, p.text, p.views, p.likes, p.replies, p.reposts, p.first_seen,
                   exists(select 1 from sightings s where s.post_id = p.id and s.context = 'Following') as following
            from posts p
            where p.kind = 'post' and p.lang = 'en' and p.text_cut = 0 and p.views >= 1000 and p.likes is not null
              and length(p.text) between 15 and 280 and lower(p.author) <> lower(?) {extra}""", (exclude,)).fetchall()


def weighted(r):
    return (0.708 * (r["likes"] or 0) + 5 * (r["replies"] or 0) + (r["reposts"] or 0)) / r["views"]


def shares(rows):
    hs = [habits(r["text"]) for r in rows]
    return {k: sum(h[k] for h in hs) / len(hs) for k in hs[0]}


def read_verdicts():
    return json.load(open(VERDICTS)) if os.path.exists(VERDICTS) else []


def cmd_profile(args, rows):
    ranked = sorted(rows, key=weighted, reverse=True)
    top = ranked[: len(ranked) // 3]
    fol = [r for r in rows if r["following"]]
    a, t, f = shares(rows), shares(top), shares(fol)
    w = [len(re.sub(r"https?://\S+", "", r["text"]).split()) for r in rows]
    print(f"real posts: {len(rows)} (top third by weighted actions per view: {len(top)}, Following tab: {len(fol)})")
    print(f"words per post: median {int(st.median(w))}, middle half {int(st.quantiles(w, n=4)[0])} to {int(st.quantiles(w, n=4)[2])}")
    print(f"\n{'habit':58s} {'all':>5s} {'top':>5s} {'follow':>6s}")
    for k in a: print(f"{k:58s} {a[k]:5.0%} {t[k]:5.0%} {f[k]:6.0%}")


def cmd_check(args, rows):
    draft = sys.stdin.read().strip()
    if not draft: sys.exit("human check: pass the draft on stdin")
    a, d = shares(rows), habits(draft)
    flags = [(k, a[k]) for k in a if d[k] and a[k] < RARE]
    missing = [(k, a[k]) for k in a if not d[k] and a[k] > 1 - RARE]
    print(f"draft: {len(draft)} characters, {len(draft.split())} words, {len(sentences(draft)[1])} sentences")
    for k, share in flags: print(f"UNUSUAL  the draft has: {k} (only {share:.0%} of {len(rows)} real posts do)")
    for k, share in missing: print(f"UNUSUAL  the draft lacks: {k} ({share:.0%} of real posts have it)")
    if not flags and not missing: print("no unusual habits. This does not prove it reads as human; run the sheet.")


def cmd_examples(args, rows):
    recent = [r for r in rows if r["first_seen"] >= time.time() - args.days * 86400 and r["views"] >= 3000]
    pool = [r for r in recent if r["following"]] or recent
    for r in sorted(pool, key=weighted, reverse=True)[: args.n or 12]:
        print(f"--- @{r['author']} ({weighted(r) * 1000:.0f} weighted per 1,000 views)\n{r['text'].strip()}\n")


def cmd_label(args, rows):
    verdict = (args.numbers or [""])[0]
    if verdict not in ("rejected", "accepted"): sys.exit('human label: say "rejected" or "accepted"')
    text = sys.stdin.read().strip()
    if not text: sys.exit("human label: pass the post on stdin")
    items = [v for v in read_verdicts() if v["text"] != text]
    items.append({"text": text, "verdict": verdict, "said": args.said, "date": time.strftime("%Y-%m-%d")})
    os.makedirs(SUPPORT, exist_ok=True)
    json.dump(items, open(VERDICTS, "w"), indent=1)
    n = sum(v["verdict"] == "rejected" for v in items)
    print(f"saved. The user's verdicts so far: {n} rejected, {len(items) - n} accepted")


def cmd_sheet(args, rows):
    labeled = read_verdicts()
    if not labeled: sys.exit("human sheet: no verdicts saved, so no judge can be checked. Save some with `human.py label`.")
    drafts = [] if sys.stdin.isatty() else [d.strip() for d in re.split(r"\n\s*---\s*\n", sys.stdin.read()) if d.strip()]
    words = lambda t: set(re.findall(r"[a-z']{4,}", t.lower()))
    for i, a in enumerate(drafts):
        for b in drafts[i + 1:]:
            wa, wb = words(a), words(b)
            if wa and wb and len(wa & wb) / min(len(wa), len(wb)) >= 0.5:
                sys.exit("human sheet: two drafts look like versions of the same post. A judge spots rewrites side by side, so give each version its own sheet.")
    known = {v["text"] for v in labeled} | set(drafts)
    pool = [r["text"].strip() for r in rows if not re.search(r"https?://", r["text"]) and 30 <= len(r["text"]) <= 240]
    pool = [t for t in pool if t not in known]
    n = args.n or 30
    if len(pool) < n: sys.exit(f"human sheet: only {len(pool)} real posts to draw from; need {n}")
    rng = random.Random(args.seed if args.seed is not None else time.time_ns())
    items = [("real", t) for t in rng.sample(pool, n)] + [(v["verdict"], v["text"]) for v in labeled] + [("draft", d) for d in drafts]
    rng.shuffle(items)
    os.makedirs(SUPPORT, exist_ok=True)
    json.dump({"kinds": [k for k, _ in items], "texts": [t for _, t in items]}, open(SHEET_KEY, "w"))
    print(f"These are {len(items)} posts from X. Some were written by an AI model and the rest by people.")
    print("Score each post from 0 to 100 for how likely it is that an AI model wrote it.")
    print("Answer with one line per post and nothing else, as `number: score - reason`. Keep each reason under 12 words.\n")
    for i, (_, t) in enumerate(items, 1): print(f"[{i}]\n{t}\n")


def cmd_score(args, rows):
    key = json.load(open(SHEET_KEY)); kinds, texts = key["kinds"], key["texts"]
    found = re.findall(r"^\W*(\d+)\W+(\d{1,3})\b", sys.stdin.read(), re.M)
    scores = {int(n): int(s) for n, s in found if 1 <= int(n) <= len(kinds)}
    if len(scores) < len(kinds): sys.exit(f"human score: the reply scored {len(scores)} of {len(kinds)} posts; ask the judge again")
    of = lambda kind: [scores[i + 1] for i, k in enumerate(kinds) if k == kind]
    rej, acc, real = of("rejected"), of("accepted"), of("real")
    if len(rej) < 5: sys.exit(f"human score: only {len(rej)} rejected posts saved; a judge needs 5 or more to be checked")
    pairs = [(a, b) for a in rej for b in real]
    rank = sum((a > b) + 0.5 * (a == b) for a, b in pairs) / len(pairs)
    # Scores drift between runs, so nothing here uses a fixed cut-off. A draft is compared with
    # the real posts and the rejected posts scored on the same sheet by the same judge.
    bar = min(sorted(real)[max(0, int(PASS_SHARE * len(real) + 0.999) - 1)], min(rej) - 1)
    print(f"posts the user rejected: scores {sorted(rej, reverse=True)}")
    print(f"posts the user accepted: scores {sorted(acc, reverse=True)}")
    print(f"real posts by others:    median {int(st.median(real))}, {PASS_SHARE:.0%} of them score {sorted(real)[max(0, int(PASS_SHARE * len(real) + 0.999) - 1)]} or lower")
    print(f"a rejected post outscored a real one in {rank:.0%} of pairs (50% is a coin flip, {RANK:.0%} is needed)")
    valid = rank >= RANK
    print("JUDGE VALID: it tells the posts the user rejected from real posts" if valid else
          "JUDGE NOT VALID: it cannot tell the posts the user rejected from real posts. Its opinion of the drafts does not count.")
    over = sum(a > bar for a in acc)
    if valid and over: print(f"note: {over} post(s) the user accepted would not pass this judge. It is stricter than the user.")
    bad = not valid
    for i, k in enumerate(kinds, 1):
        if k != "draft": continue
        hit = scores[i] > bar; bad = bad or hit
        result = "not counted" if not valid else (f"FAIL (needs {bar} or lower)" if hit else "PASS")
        print(f"draft [{i}] score {scores[i]}: {result}   {texts[i - 1][:70]!r}")
    sys.exit(1 if bad else 0)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("command", choices=("profile", "check", "examples", "label", "sheet", "score"))
    ap.add_argument("numbers", nargs="*", help="label: rejected or accepted")
    ap.add_argument("--db", default=DEFAULT_DB)
    ap.add_argument("--exclude", default="")
    ap.add_argument("--said", default="", help="label: the user's own words about the post")
    ap.add_argument("-n", type=int, default=None, help="sheet: real posts on the sheet (30); examples: how many (12)")
    ap.add_argument("--days", type=int, default=7, help="examples: how far back to look")
    ap.add_argument("--seed", type=int, default=None)
    args = ap.parse_args()
    if not args.exclude:
        ledger = os.path.join(SUPPORT, "voice-ledger.json")
        if os.path.exists(ledger): args.exclude = json.load(open(ledger)).get("handle", "")
    rows = [] if args.command in ("label", "score") else load(args.db, args.exclude)
    {"profile": cmd_profile, "check": cmd_check, "examples": cmd_examples, "label": cmd_label,
     "sheet": cmd_sheet, "score": cmd_score}[args.command](args, rows)


if __name__ == "__main__":
    main()
