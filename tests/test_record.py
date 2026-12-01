import contextlib
import io
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / ".agents/skills/x-port/scripts"))
import record
import weights

NOW = 2_000_000_000
HANDLE = "fixture_orbit"
AGE = 48 * 3600


class RecordTests(unittest.TestCase):
    def setUp(self):
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        self.support = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        self.db = self.support / "capture #1.db"
        self.results = self.support / "results-ledger.json"
        (self.support / "voice-ledger.json").write_text(json.dumps({"handle": HANDLE}))
        stack.enter_context(patch.object(record, "SUPPORT", self.support))
        stack.enter_context(patch.object(record.time, "time", return_value=NOW))
        stack.enter_context(patch.dict(os.environ, {"XPORT_DB": str(self.db)}))
        with self.connect() as con:
            con.executescript("""
                CREATE TABLE posts(id TEXT PRIMARY KEY, author TEXT, text TEXT, kind TEXT,
                    created_at INTEGER, last_seen INTEGER, likes INTEGER, replies INTEGER,
                    reposts INTEGER, bookmarks INTEGER, views INTEGER);
                CREATE TABLE sightings(post_id TEXT, seen_at INTEGER, surface TEXT, context TEXT,
                    reposted_by TEXT, views INTEGER);
                CREATE TABLE authors(handle TEXT PRIMARY KEY, followers INTEGER, updated_at INTEGER);
            """)

    def connect(self):
        return contextlib.closing(sqlite3.connect(self.db, isolation_level=None))

    def post(self, post_id, *, likes=1, replies=0, reposts=0, views=100,
             kind="post", age=AGE, author=HANDLE):
        with self.connect() as con:
            con.execute("INSERT INTO posts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)",
                        (post_id, author, "Fixture post " + post_id, kind, NOW - age, NOW, likes, replies, reposts, views))

    def sighting(self, post_id, tab="For you", *, reposter=None, at=NOW, views=None):
        with self.connect() as con:
            con.execute("INSERT INTO sightings VALUES (?, ?, 'home', ?, ?, ?)",
                        (post_id, at, tab, reposter, views))

    def read_twice(self, post_id, early, late, *, age=60 * 3600, **post):
        """A post read at 10 hours old and again at 50 hours old."""
        self.post(post_id, age=age, **post)
        self.sighting(post_id, at=NOW - age + 10 * 3600, views=early)
        self.sighting(post_id, at=NOW - age + 50 * 3600, views=late)

    def set_followers(self, number):
        with self.connect() as con:
            con.execute("INSERT INTO authors VALUES (?, ?, ?)", (HANDLE.upper(), number, NOW))

    def run_cli(self, *args):
        output = io.StringIO()
        with patch.object(sys, "argv", ["record.py", *args]), contextlib.redirect_stdout(output):
            record.main()
        return output.getvalue()

    def saved(self):
        return json.loads(self.results.read_text())["records"]

    def test_records_stop_labels_and_open_post(self):
        self.set_followers(100)
        self.post("zero", likes=0)
        self.post("within", replies=2, reposts=3, views=100)
        self.post("beyond", views=101)
        self.post("young", age=AGE - 1)
        self.post("another", author="fixture_comet")
        report = self.run_cli("run")
        self.assertIn("Open: 1 | young", report)
        self.assertIn("measured proxy", report)
        self.assertIn("inference", report)
        rows = self.saved()
        self.assertEqual({key: value["stop"] for key, value in rows.items()}, {
            "zero": "no_like", "within": "within_followers", "beyond": "beyond_followers",
        })
        self.assertEqual(rows["within"]["age_at_last_sighting_hours"], 48)
        self.assertAlmostEqual(rows["within"]["weighted_per_1000_views"], 137.08)
        self.assertIsNone(rows["within"]["lift"])
        self.assertEqual(rows["within"]["lift_reason"], record.LOW_VIEWS_REASON)

    def test_unknown_followers_and_dry_run(self):
        self.post("unknown")
        before = self.db.read_bytes()
        dry = self.run_cli("run", "--handle", "@" + HANDLE.upper(), "--dry-run")
        self.assertIn("unknown_followers: 1", dry)
        self.assertIn("open the profile page", dry)
        self.assertFalse(self.results.exists())
        self.run_cli("run")
        self.assertEqual(self.db.read_bytes(), before)
        self.assertEqual(self.saved()["unknown"]["stop"], "unknown_followers")
        self.assertIn("unknown_followers: 1", self.run_cli("status"))

    def test_median_excludes_self_other_kinds_and_open_posts(self):
        for i in range(1, 7):
            self.post(f"post-{i}", likes=i, views=200)
        self.post("reply", likes=99, kind="reply")
        self.post("young", likes=99, age=AGE - 1)
        report = self.run_cli("run")
        rows = self.saved()
        self.assertAlmostEqual(rows["post-6"]["lift"], 2)
        self.assertAlmostEqual(rows["post-1"]["lift"], 0.25)
        self.assertAlmostEqual(rows["post-3"]["lift"], 0.75)
        self.assertIsNone(rows["reply"]["lift"])
        self.assertIn("Highest lift: 2.00× | post-6", report)
        self.assertIn("Lowest lift: 0.25× | post-1", report)

    def test_records_follow_the_capture_counts(self):
        self.post("existing")
        self.run_cli("run")
        initial = self.results.read_bytes()
        self.run_cli("run")
        self.assertEqual(self.results.read_bytes(), initial)
        with self.connect() as con:
            con.execute("UPDATE posts SET last_seen = ?", (NOW + 1,))
        self.run_cli("run")
        self.assertEqual(self.results.read_bytes(), initial)
        with self.connect() as con:
            con.execute("UPDATE posts SET likes = 3")
        self.run_cli("run")
        rows = self.saved()
        self.assertEqual(list(rows), ["existing"])
        self.assertEqual(rows["existing"]["counts"]["likes"], 3)
        self.assertEqual(rows["existing"]["last_seen"], NOW + 1)
        with self.connect() as con:
            con.execute("UPDATE posts SET likes = 4")
        self.run_cli("run")
        self.assertEqual(self.saved()["existing"]["counts"]["likes"], 4)
        self.set_followers(100)
        with self.connect() as con:
            con.execute("UPDATE posts SET views = NULL")
        self.run_cli("run")
        self.assertEqual(self.saved(), {})

    def test_lift_follows_new_peers(self):
        for i in range(1, 6):
            self.post(f"post-{i}", likes=i, views=200)
        self.run_cli("run")
        self.assertIsNone(self.saved()["post-1"]["lift"])
        self.assertIn("Fewer than 5", self.saved()["post-1"]["lift_reason"])
        self.post("post-6", likes=6, views=200)
        self.run_cli("run")
        self.assertAlmostEqual(self.saved()["post-1"]["lift"], 0.25)

    def test_lift_is_blank_below_the_minimum_views(self):
        for i in range(1, 7):
            self.post(f"post-{i}", likes=i, views=record.MIN_LIFT_VIEWS)
        self.post("small", likes=50, views=record.MIN_LIFT_VIEWS - 1)
        report = self.run_cli("run")
        rows = self.saved()
        self.assertIsNone(rows["small"]["lift"])
        self.assertEqual(rows["small"]["lift_reason"], record.LOW_VIEWS_REASON)
        self.assertIsNotNone(rows["small"]["weighted_per_1000_views"])
        self.assertAlmostEqual(rows["post-6"]["lift"], 2)
        self.assertIn("Lift left blank below 200 views: 1", report)
        lift_lines = [line for line in report.splitlines() if " lift: " in line]
        self.assertFalse(any("| small |" in line for line in lift_lines))

    def test_views_against_usual_sits_next_to_lift(self):
        for i in range(1, 7):
            self.post(f"post-{i}", likes=7 - i, views=200 * i)
        self.post("reply", kind="reply", views=9000)
        report = self.run_cli("run")
        rows = self.saved()
        self.assertAlmostEqual(rows["post-6"]["views_vs_usual"], 2)
        self.assertAlmostEqual(rows["post-1"]["views_vs_usual"], 0.25)
        self.assertLess(rows["post-6"]["lift"], rows["post-1"]["lift"])
        self.assertIsNone(rows["reply"]["views_vs_usual"])
        self.assertIn("Fewer than 5", rows["reply"]["views_vs_usual_reason"])
        self.assertIn("Most views against your usual: 2.00× | post-6", report)
        self.assertIn("Fewest views against your usual: 0.25× | post-1", report)

    def test_estimate_gives_the_usual_range_for_a_kind(self):
        for i in range(1, 10):
            self.post(f"post-{i}", views=100 * i)
        self.post("young", views=90_000, age=AGE - 1)
        self.post("another", views=90_000, author="fixture_comet")
        self.assertIn("Usual views: unavailable. 9 mature post records", self.run_cli("estimate"))
        self.post("post-10", views=1000)
        report = self.run_cli("estimate", "--kind", "post")
        self.assertIn("median 550 | 8 in 10 land between 190 and 910 | n=10", report)
        self.assertIn("Above 10× the median: 0 of 10.", report)
        self.assertIn("does not read the draft", report)
        self.assertIn("Usual views: unavailable. 0 mature reply", self.run_cli("estimate", "--kind", "reply"))

    def test_estimate_projects_from_posts_read_early_and_late(self):
        for i in range(1, 10):
            self.read_twice(f"peer-{i}", 1000, 1000 + 100 * i, author="fixture_comet")
        self.read_twice("reply", 1000, 9000, kind="reply", author="fixture_comet")
        self.post("target", age=10 * 3600)
        self.sighting("target", views=500)
        report = self.run_cli("estimate", "--id", "target")
        self.assertIn("Latest reading: 500 views at 10.0 hours.", report)
        self.assertIn("No projection: 9 other post records", report)
        self.read_twice("peer-10", 1000, 2000, author="fixture_comet")
        report = self.run_cli("estimate", "--id", "target")
        self.assertIn("Peers grew by a median of 1.55× (8 in 10 between 1.19× and 1.91×).", report)
        self.assertIn("about 775 (8 in 10 range 595 to 955)", report)
        self.assertIn("Peers had 1,000 to 1,000 views at that age.", report)
        self.assertIn("outside that range", report)
        self.assertIn("It is not from X's code.", report)
        self.assertIn("Nothing to project.", self.run_cli("estimate", "--id", "peer-1"))
        self.post("unread")
        self.assertIn("no view count was captured", self.run_cli("estimate", "--id", "unread"))

    def test_gate_numbers_match_the_settings_snapshot(self):
        files = json.loads(weights.SNAPSHOT.read_text())["files"]
        home, ranker = files["home-mixer/params/param.rs"], files["vm-ranker/params.rs"]
        numbers = (
            (home, "ColdStartMaxPostAgeSecs", record.COLD_HOURS * 3600),
            (home, "ColdStartFollowerCap", record.COLD_FOLLOWERS),
            (home, "ColdStartImpressionThreshold", record.COLD_IMPRESSIONS),
            (ranker, "AuthorDiversityDecay", record.DECAY),
            (ranker, "AuthorDiversityFloor", record.FLOOR),
        )
        fix = "Re-open the cited source lines, then update record.py and algorithm.md."
        for params, name, used in numbers:
            with self.subTest(name):
                self.assertEqual(float(params[name]), used, f"{name} changed in weights.json. {fix}")
        # The gate wording relies on these two switches staying at their defaults.
        for params, name, used in ((home, "EnablePhoenixOonReplies", "false"),
                                   (ranker, "EnableAuthorDiversity", "true")):
            with self.subTest(name):
                self.assertEqual(params[name], used, f"{name} changed in weights.json. {fix}")

    def test_age_cut_and_following_comparison(self):
        self.post("boundary")
        self.sighting("boundary")
        self.post("old", age=AGE + 3600)
        self.sighting("old", "Following")
        self.sighting("old", reposter="fixture_meteor")
        report = self.run_cli("rules")
        self.assertIn("For You: n=1 | violations=0 | oldest=48.00h | consistent", report)
        self.assertIn("Following (comparison): n=1 | violations=1 | oldest=49.00h", report)
        self.sighting("old")
        report = self.run_cli("rules", "--since", "7d")
        self.assertIn("For You: n=2 | violations=1 | oldest=49.00h | contradicted", report)

    def test_missing_weight_stops_recording(self):
        self.post("ready")
        snapshot = self.support / "weights.json"
        params = {**weights.DEFAULTS, "FavoriteWeight": "0.6"}
        del params["ReplyWeight"]
        snapshot.write_text(json.dumps({"files": {weights.PARAM_FILE: params}}))
        error = io.StringIO()
        with patch.object(weights, "SNAPSHOT", snapshot), contextlib.redirect_stderr(error):
            self.assertEqual(weights.action_weights(fallback=True), (0.6, 5.0, 1.0))
            with self.assertRaises(SystemExit) as exc:
                self.run_cli("run")
        self.assertEqual(exc.exception.code, 1)
        self.assertIn("Missing or invalid ReplyWeight", error.getvalue())
        self.assertFalse(self.results.exists())

    def test_gates_count_local_posts_and_show_kind_specific_facts(self):
        self.post("recent", age=60)
        self.post("old", age=AGE + 1)
        report = self.run_cli("gates", "--kind", "quote")
        self.assertIn("Your capture has 1 posts", report)
        self.assertIn("For You drops the quote", report)
        self.assertIn("2-hour new-post lift", report)
        report = self.run_cli("gates", "--kind", "reply")
        self.assertIn("Replies are ineligible for the new-post lift", report)
        self.assertNotIn("2-hour new-post lift window", report)


if __name__ == "__main__":
    unittest.main()
