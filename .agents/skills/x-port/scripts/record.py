#!/usr/bin/env python3
"""Report For You gates, record mature posts, estimate views, or compare rules with captured sightings."""

import argparse
from collections import Counter, defaultdict
from contextlib import closing, contextmanager, nullcontext
import datetime as dt
import fcntl
import json
import os
from pathlib import Path
import re
import sqlite3
import statistics as st
import tempfile
import time

from weights import PARAM_FILE, action_weights

SUPPORT = Path.home() / "Library/Application Support/X-Port"
KINDS = ("post", "reply", "quote")
COUNTS = ("likes", "replies", "reposts", "bookmarks", "views")
STOPS = ("no_like", "within_followers", "beyond_followers", "unknown_followers")
HOUR = 3600
# home-mixer/params/config.rs:41; age_filter.rs:23-29; phoenix_candidate_pipeline.rs:446
AGE_HOURS = 48
AGE_SOURCE = ("home-mixer/params/config.rs:41, home-mixer/filters/age_filter.rs:23-29, "
              "home-mixer/candidate_pipeline/phoenix_candidate_pipeline.rs:446")
# home-mixer/params/param.rs:718-723,736-747
COLD_HOURS, COLD_FOLLOWERS, COLD_IMPRESSIONS = 2, 50_000, 200
COLD_SOURCE = ("home-mixer/scorers/author_cold_start.rs:188-193,292-307, "
               "home-mixer/params/param.rs:718-723,736-747")
# vm-ranker/params.rs:199-216; xai-value-model/scoring.rs:304-324,366-386
DECAY, FLOOR = 0.5, 0.25
DECAY_SOURCE = "vm-ranker/params.rs:199-216, xai-value-model/scoring.rs:304-324,366-386"
REPLY_SOURCE = ("home-mixer/filters/oon_retweet_reply_filter.rs:15-28, "
                "home-mixer/params/param.rs:73-78")
BOOST_SOURCE = "xai-value-model/weights.rs:127-134, xai-value-model/inputs.rs:19-22"
QUOTE_SOURCE = ("home-mixer/filters/ancillary_vf_filter.rs:13-17, "
                "home-mixer/candidate_hydrators/vf_candidate_hydrator.rs:114-127,155-160")
LIKE_SOURCE = (
    "phoenix-rankall-strato/columns/favoriteEventProcessor.strato:117-153, "
    "phoenix-rankall-strato/columns/phoenix_rank_all/phoenixRankAllCandidateProcessor.strato:575-596, "
    "phoenix/xrex/data/retrieval_dataset.py:292-295,325-326"
)
# phoenix-rankall/src/config/mod.rs:198-203; phoenix-rankall/src/store/base.rs:452-467
INDEX_HOURS = 24
INDEX_SOURCE = ("phoenix-rankall/src/config/mod.rs:198-203, phoenix-rankall/src/store/base.rs:452-467, "
                "phoenix/xrex/data/retrieval_dataset.py:292-295,325-326")
# phoenix-rankall-strato/lib/eventProcessing.strato:28-39,42-69
LIKE_EVENT_HOURS = 49
LIKE_EVENT_SOURCE = "phoenix-rankall-strato/lib/eventProcessing.strato:28-39,42-69"
# A local choice, not from X's code. Below this, one action moves the rate too much.
MIN_LIFT_VIEWS = 200
LOW_VIEWS_REASON = f"Fewer than {MIN_LIFT_VIEWS} views. One action moves the rate too much."
# Local choices, not from X's code: posts needed before a range is shown, and how close
# in age a peer's reading must be to the reading being projected.
MIN_RANGE_POSTS = 10
AGE_BAND = 0.25


def open_db():
    path = os.environ.get("XPORT_DB", "").strip() or SUPPORT / "xport.db"
    con = sqlite3.connect(Path(path).resolve().as_uri() + "?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    return closing(con)


def read_json(path, default):
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return default


def handle_for(args):
    handle = args.handle or read_json(SUPPORT / "voice-ledger.json", {}).get("handle") or ""
    handle = handle.strip().lstrip("@").lower()
    if not handle:
        raise ValueError("Set the handle in voice-ledger.json or pass --handle.")
    return handle


def local_time(timestamp):
    return dt.datetime.fromtimestamp(timestamp).astimezone().strftime("%Y-%m-%d %H:%M %Z")


def fact(message, source):
    print(f"{message} [{source}]")


def cmd_gates(args):
    at = (dt.datetime.strptime(args.at, "%Y-%m-%d %H:%M").timestamp()
          if args.at else time.time())
    with open_db() as con:
        recent = con.execute(
            "SELECT COUNT(*) FROM posts WHERE lower(author) = ? AND created_at >= ? AND created_at < ?",
            (handle_for(args), at - AGE_HOURS * HOUR, at),
        ).fetchone()[0]

    print("For You code defaults at xai-org/x-algorithm 52d4598.")
    fact("For You drops out-of-network reposts and defaults to dropping out-of-network replies.",
         REPLY_SOURCE)
    if args.kind == "reply":
        fact("Replies are ineligible for the new-post lift.", COLD_SOURCE)
        fact("Replies are ineligible for the mutual-follow reply weight boost.", BOOST_SOURCE)
    else:
        fact(f"The new-post lift requires a known author count of at most {COLD_FOLLOWERS:,} followers "
             f"and fewer than {COLD_IMPRESSIONS} known home impressions, among other checks.", COLD_SOURCE)
        fact("This kind can get the reply weight boost when the author and viewer follow each other.",
             BOOST_SOURCE)
        fact(f"The {COLD_HOURS}-hour new-post lift window ends at "
             f"{local_time(at + COLD_HOURS * HOUR)}.", COLD_SOURCE)
    fact(f"In one viewer request, the k-th candidate by an author in ranking order gets "
         f"{FLOOR:g} + (1 - {FLOOR:g}) × {DECAY:g}^(k - 1), with k starting at 1.",
         DECAY_SOURCE)
    fact("This decay applies to eligible candidates in that request and sets no minutes-based spacing rule.",
         f"{DECAY_SOURCE}, {AGE_SOURCE}")
    print(f"Your capture has {recent} posts you created in the prior {AGE_HOURS} hours.")
    fact(f"For You's candidate age limit is {AGE_HOURS} hours, at {local_time(at + AGE_HOURS * HOUR)}.",
         AGE_SOURCE)
    fact("A post needs a like event to enter Phoenix's main home retrieval index, "
         "so a post that has never had a like cannot reach viewers through that path.", LIKE_SOURCE)
    fact(f"The {INDEX_HOURS}-hour home retrieval index window ends at {local_time(at + INDEX_HOURS * HOUR)}.",
         INDEX_SOURCE)
    fact(f"The post-age window for like-triggered indexing closes at "
         f"{local_time(at + LIKE_EVENT_HOURS * HOUR)} ({LIKE_EVENT_HOURS} hours).", LIKE_EVENT_SOURCE)
    if args.kind == "quote":
        fact("If visibility filtering flags the quoted post for removal, For You drops the quote.",
             QUOTE_SOURCE)


@contextmanager
def ledger_lock(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path.parent, os.O_RDONLY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        os.close(fd)


def write_ledger(path, ledger):
    temp = tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False)
    tmp = Path(temp.name)
    try:
        with temp:
            json.dump(ledger, temp, indent=2, allow_nan=False)
            temp.write("\n")
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def stop_label(row):
    if row["likes"] == 0:
        return "no_like"
    if row["followers"] is None:
        return "unknown_followers"
    if row["views"] is not None:
        return "within_followers" if row["views"] <= row["followers"] else "beyond_followers"
    return None


def rate_of(counts, weights):
    views = counts["views"]
    actions = [counts[key] for key in COUNTS[:3]]
    if views and all(count is not None for count in actions):
        return 1000 * sum(weight * count for weight, count in zip(weights, actions)) / views
    return None


def make_record(row, weights, stop):
    counts = {key: row[key] for key in COUNTS}
    return {
        "post_id": row["id"], "kind": row["kind"], "created_at": row["created_at"],
        "last_seen": row["last_seen"], "age_at_last_sighting_hours": row["age"] / HOUR,
        "counts": counts, "weighted_per_1000_views": rate_of(counts, weights), "stop": stop,
    }


def set_lift(record, group):
    rate = record["weighted_per_1000_views"]
    peers = [value for key, value in group.items() if key != record["post_id"]]
    baseline = st.median(peers) if len(peers) >= 5 else None
    if rate is None:
        lift, reason = None, "Missing action counts or no usable views."
    elif record["counts"]["views"] < MIN_LIFT_VIEWS:
        lift, reason = None, LOW_VIEWS_REASON
    elif baseline is None:
        lift, reason = None, f"Fewer than 5 other mature posts of this kind with at least {MIN_LIFT_VIEWS} views."
    elif baseline == 0:
        lift, reason = None, "The compared posts have a median rate of zero."
    else:
        lift, reason = rate / baseline, None
    record.update(lift=lift, lift_reason=reason)


def set_views_vs_usual(record, group):
    views = record["counts"]["views"]
    peers = [value for key, value in group.items() if key != record["post_id"]]
    baseline = st.median(peers) if len(peers) >= 5 else None
    if views is None:
        ratio, reason = None, "Views were not captured."
    elif baseline is None:
        ratio, reason = None, "Fewer than 5 other mature posts of this kind with captured views."
    elif baseline == 0:
        ratio, reason = None, "The compared posts have a median of zero views."
    else:
        ratio, reason = views / baseline, None
    record.update(views_vs_usual=ratio, views_vs_usual_reason=reason)


def show_stops(records):
    totals = Counter(record["stop"] for record in records)
    print(" | ".join(f"{s}: {totals[s]}" for s in STOPS))


def cmd_run(args):
    weights = action_weights()
    handle = handle_for(args)
    path = SUPPORT / "results-ledger.json"
    lock = nullcontext() if args.dry_run else ledger_lock(path)
    with lock:
        ledger = read_json(path, {"records": {}, "last_run": None})
        saved = ledger["records"]
        with open_db() as con:
            rows = con.execute(
                """SELECT p.*, p.last_seen - p.created_at AS age,
                          (SELECT followers FROM authors WHERE lower(handle) = ?
                           ORDER BY updated_at DESC, handle LIMIT 1) AS followers
                   FROM posts p WHERE lower(p.author) = ? ORDER BY p.id""", (handle, handle)
            ).fetchall()

        mature, open_ids, unknown_age, missing_views = {}, [], 0, 0
        current, views_seen = defaultdict(dict), defaultdict(dict)
        for row in rows:
            if row["age"] is None or row["age"] < 0:
                unknown_age += 1
            elif row["age"] < args.min_age_hours * HOUR:
                open_ids.append(row["id"])
            else:
                stop = stop_label(row)
                record = make_record(row, weights, stop)
                rate = record["weighted_per_1000_views"]
                if rate is not None and row["views"] >= MIN_LIFT_VIEWS:
                    current[row["kind"]][row["id"]] = rate
                if row["views"] is not None:
                    views_seen[row["kind"]][row["id"]] = row["views"]
                if stop is None:
                    missing_views += 1
                    saved.pop(row["id"], None)
                else:
                    mature[row["id"]] = record

        updated = 0
        for post_id, record in mature.items():
            previous = saved.get(post_id)
            if previous and record["counts"] == previous["counts"]:
                # Unchanged counts keep their record. The rate and lift follow current weights and peers.
                record = {**previous, "weighted_per_1000_views": rate_of(previous["counts"], weights)}
            set_lift(record, current[record["kind"]])
            set_views_vs_usual(record, views_seen[record["kind"]])
            if not previous or record["counts"] != previous["counts"]:
                updated += 1
            saved[post_id] = record

        if not args.dry_run:
            ledger["last_run"] = int(time.time())
            write_ledger(path, ledger)

    records = [saved[post_id] for post_id in mature]
    print(f"Mature records: {len(records)} | added or updated: {updated}")
    show_stops(records)
    print("Observed weighted actions per 1,000 views are a measured proxy "
          f"using the snapshot weights [{PARAM_FILE}:466-472,485].")
    print(f"no_like means zero captured likes. Entry into the like-gated path requires a like event [{LIKE_SOURCE}].")
    print("The follower comparison is an inference. Views count impressions, so one person can add multiple views.")
    if any(record["stop"] == "unknown_followers" for record in records):
        print("To capture follower count, open the profile page with the extension on.")
    print(f"Open: {len(open_ids)}" + (f" | {', '.join(open_ids)}" if open_ids else ""))
    if unknown_age:
        print(f"Age unavailable: {unknown_age}")
    if missing_views:
        print(f"Mature posts without a usable stop label because views were missing: {missing_views}")
    ranked = sorted((record for record in records if record["lift"] is not None),
                    key=lambda record: (record["lift"], record["post_id"]))
    texts = {row["id"]: (row["text"] or "") for row in rows}
    if ranked:
        print(f"Median lift: {st.median(record['lift'] for record in ranked):.2f}×")
        for title, record in (("Highest", ranked[-1]), ("Lowest", ranked[0])):
            post_id = record["post_id"]
            print(f"{title} lift: {record['lift']:.2f}× | {post_id} | {texts[post_id][:60]!r}")
    else:
        print("Median lift: unavailable")
    low_views = sum(record["lift_reason"] == LOW_VIEWS_REASON for record in records)
    if low_views:
        print(f"Lift left blank below {MIN_LIFT_VIEWS} views: {low_views}")
    by_views = sorted((record for record in records if record["views_vs_usual"] is not None),
                      key=lambda record: (record["views_vs_usual"], record["post_id"]))
    if by_views:
        print("Lift counts actions per view. It says nothing about how many views a post got.")
        for title, record in (("Most", by_views[-1]), ("Fewest", by_views[0])):
            post_id = record["post_id"]
            print(f"{title} views against your usual: {record['views_vs_usual']:.2f}× | "
                  f"{post_id} | {texts[post_id][:60]!r}")
    if args.dry_run:
        print("Dry run. No ledger written.")


def cmd_rules(args):
    with open_db() as con:
        rows = con.execute(
            """SELECT s.context, COUNT(*) AS n, SUM(s.seen_at - p.created_at > ?) AS violations,
                      MAX(s.seen_at - p.created_at) AS oldest
               FROM sightings s JOIN posts p ON p.id = s.post_id
               WHERE s.surface = 'home' AND s.context IN ('For you', 'Following')
                 AND s.seen_at >= ? AND s.seen_at >= p.created_at
                 AND COALESCE(s.reposted_by, '') = ''
               GROUP BY s.context""", (AGE_HOURS * HOUR, time.time() - args.since),
        )
        by_tab = {row["context"]: row for row in rows}

    fact(f"For You age cut: candidates older than {AGE_HOURS} hours are filtered.", AGE_SOURCE)
    for tab in ("For you", "Following"):
        row = by_tab.get(tab)
        n, violations, oldest = (row["n"], row["violations"], row["oldest"]) if row else (0, 0, None)
        age = f"{oldest / HOUR:.2f}h" if oldest is not None else "unavailable"
        if tab == "Following":
            label, verdict = "Following (comparison)", ""
        else:
            label = "For You"
            verdict = " | contradicted" if violations else " | consistent"
        print(f"{label}: n={n} | violations={violations} | oldest={age}{verdict}")
    print("One captured feed. Marked reposts are excluded because the filter uses the repost's own ID. "
          "The capture timestamps display, which can happen after serving.")
    print("Repeat serving: untestable without request IDs and the server's seen and served lists "
          "[home-mixer/filters/previously_seen_posts_filter.rs:10-33, "
          "home-mixer/filters/previously_served_posts_filter.rs:13-32].")
    print(f"Out-of-network replies: untestable without follow status at each sighting [{REPLY_SOURCE}].")
    print(f"Zero-like out-of-network posts: untestable without follow status, retrieval source, "
          "and past like events. The gate applies to one retrieval path "
          f"[{LIKE_SOURCE}, home-mixer/sources/phoenix_source.rs:177-185].")


def spread(values):
    low, *_, high = st.quantiles(values, n=10, method="inclusive")
    return low, st.median(values), high


def show_usual(con, author, kind, skip_id=None):
    views = [row["views"] for row in con.execute(
        """SELECT views FROM posts WHERE lower(author) = ? AND kind = ? AND views IS NOT NULL
           AND last_seen - created_at >= ? AND id IS NOT ?""",
        (author, kind, AGE_HOURS * HOUR, skip_id))]
    if len(views) < MIN_RANGE_POSTS:
        print(f"Usual views: unavailable. {len(views)} mature {kind} records with views "
              f"for this account, need {MIN_RANGE_POSTS}.")
        return None
    low, middle, high = spread(views)
    print(f"Usual views for a {kind} from this account: median {middle:,.0f} | "
          f"8 in 10 land between {low:,.0f} and {high:,.0f} | n={len(views)} mature records.")
    if middle:
        print(f"Above 10× the median: {sum(v > 10 * middle for v in views)} of {len(views)}.")
    return middle


def growth_peers(readings, target_id, target_age):
    by_post = defaultdict(list)
    for row in readings:
        by_post[row["post_id"]].append((row["age"], row["views"]))
    mature, peers = AGE_HOURS * HOUR, []
    for post_id, points in by_post.items():
        near = [point for point in points
                if point[0] < mature and abs(point[0] - target_age) <= AGE_BAND * target_age]
        if post_id != target_id and near and points[-1][0] >= mature:
            early = min(near, key=lambda point: abs(point[0] - target_age))[1]
            peers.append((early, points[-1][1] / early))
    return peers


def cmd_estimate(args):
    with open_db() as con:
        if not args.id:
            show_usual(con, handle_for(args), args.kind or "post")
            print("A measured base rate, local to this capture. It does not read the draft.")
            return
        post = con.execute("SELECT * FROM posts WHERE id = ?", (args.id,)).fetchone()
        if post is None:
            raise ValueError(f"Post {args.id} is not in the capture.")
        readings = con.execute(
            """SELECT s.post_id, s.seen_at - p.created_at AS age, s.views
               FROM sightings s JOIN posts p ON p.id = s.post_id
               WHERE p.kind = ? AND s.views > 0 AND s.seen_at >= p.created_at
               ORDER BY s.post_id, s.seen_at""", (post["kind"],)).fetchall()
        own = [row for row in readings if row["post_id"] == args.id]
        print(f"{args.id} | {post['kind']} | {(post['text'] or '')[:60]!r}")
        if not own:
            print("No projection: no view count was captured for this post.")
            return
        age, views = own[-1]["age"], own[-1]["views"]
        print(f"Latest reading: {views:,} views at {age / HOUR:.1f} hours.")
        if age >= AGE_HOURS * HOUR:
            print(f"Already {AGE_HOURS} hours or older. Nothing to project.")
            return
        peers = growth_peers(readings, args.id, age)
        found = (f"{len(peers)} other {post['kind']} records, any author, read within "
                 f"{AGE_BAND:.0%} of that age and again at {AGE_HOURS} hours or older")
        if len(peers) < MIN_RANGE_POSTS:
            print(f"No projection: {found}. Need {MIN_RANGE_POSTS}.")
            return
        low, middle, high = spread([ratio for _, ratio in peers])
        print(f"Peers: {found}.")
        print(f"Peers grew by a median of {middle:.2f}× (8 in 10 between {low:.2f}× and {high:.2f}×).")
        print(f"Projected views at {AGE_HOURS} hours or older: about {views * middle:,.0f} "
              f"(8 in 10 range {views * low:,.0f} to {views * high:,.0f}).")
        starts = [early for early, _ in peers]
        print(f"Peers had {min(starts):,} to {max(starts):,} views at that age.")
        if not min(starts) <= views <= max(starts):
            print("This reading is outside that range, so the projection is rough.")
        usual = show_usual(con, post["author"].lower(), post["kind"], args.id)
        if usual:
            print(f"The projection is {views * middle / usual:.2f}× that median.")
        print("A projection from measured growth in this capture. It is not from X's code.")


def cmd_status(args):
    path = SUPPORT / "results-ledger.json"
    ledger = read_json(path, {"records": {}, "last_run": None})
    print(f"Ledger: {path}")
    show_stops(ledger["records"].values())
    last = ledger["last_run"]
    print(f"Last run: {local_time(last) if last is not None else 'none'}")


def since_seconds(value):
    match = re.fullmatch(r"([1-9][0-9]*)([hd])", value)
    if not match:
        raise argparse.ArgumentTypeError("Use a positive duration like 24h or 7d.")
    number, unit = match.groups()
    return int(number) * (24 if unit == "d" else 1) * HOUR


def min_age_hours(value):
    hours = int(value)
    if hours < AGE_HOURS:
        raise argparse.ArgumentTypeError(f"Use at least {AGE_HOURS} hours.")
    return hours


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)

    gates = commands.add_parser("gates", help="report the code gates for a planned post")
    gates.add_argument("--kind", choices=KINDS, default="post")
    gates.add_argument("--handle")
    gates.add_argument("--at", help='planned local time, "YYYY-MM-DD HH:MM"')

    run = commands.add_parser("run", help="record outcomes for mature captured posts")
    run.add_argument("--handle")
    run.add_argument("--dry-run", action="store_true")
    run.add_argument("--min-age-hours", type=min_age_hours, default=AGE_HOURS)

    rules = commands.add_parser("rules", help="compare code rules with captured sightings")
    rules.add_argument("--since", type=since_seconds, default="7d")

    estimate = commands.add_parser("estimate", help="show usual views, or project a posted post's views")
    target = estimate.add_mutually_exclusive_group()
    target.add_argument("--kind", choices=KINDS)
    target.add_argument("--id", help="a captured post with a view reading under 48 hours old")
    estimate.add_argument("--handle")

    commands.add_parser("status", help="show the results ledger summary")
    args = parser.parse_args()
    try:
        {"gates": cmd_gates, "run": cmd_run, "rules": cmd_rules, "status": cmd_status,
         "estimate": cmd_estimate}[args.command](args)
    except (ValueError, OSError, sqlite3.Error) as exc:
        parser.exit(1, f"record: {exc}\n")


if __name__ == "__main__":
    main()
