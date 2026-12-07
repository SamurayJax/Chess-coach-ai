"""Stdlib tests for the coaching record, training validation, results log and local server.

Run with: python -m unittest discover -s tests -v
Nothing here touches the real .chess-coach/ folder or dist/data.json.
"""

from __future__ import annotations

from contextlib import redirect_stderr, redirect_stdout
from datetime import date
import http.client
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest

ROOT = Path(__file__).resolve().parent.parent
SCRIPTS = ROOT / "scripts"
sys.path.insert(0, str(SCRIPTS))

import coach_lib  # noqa: E402


def load(name: str, file: str):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


record = load("coach_record", "coach-record.py")
server_mod = load("coach_server", "coach-server.py")

START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
PUZZLE_FEN = "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4"


def training_set(**changes) -> dict:
    data = {
        "version": 1, "username": "ornek_oyuncu", "createdAt": "2026-01-13", "title": "2. hafta · Üstünlüğü koru",
        "note": "Önce tekrarları çöz.", "level": {"rating": 1180, "source": "chess.com-api"},
        "items": [
            {"id": "p1", "type": "puzzle", "title": "Mat tehdidi", "theme": "mat", "fen": PUZZLE_FEN,
             "solution": ["h5f7"], "source": {"gameId": "123", "ply": 7}, "prompt": "Beyaz oynar"},
            {"id": "l1", "type": "lesson", "title": "İtalyan", "color": "white", "opening": "İtalyan Açılışı",
             "line": [{"move": "e2e4", "comment": "Merkez"}, {"move": "e7e5"}, {"move": "g1f3", "accept": ["b1c3"]}],
             "then": "engine", "continueMoves": 8},
            {"id": "s1", "type": "sparring", "title": "Analiz maçı", "color": "black", "opening": ["e2e4", "e7e5"],
             "rating": 1200, "mistakes": {"every": 6, "minLoss": 150, "maxLoss": 450}, "maxMoves": 60},
        ],
    }
    data.update(changes)
    return data


def event(kind: str, ident: str, item: str = "p1", at: str = "2026-01-10T12:00:00Z", mode: str = "puzzle", **fields):
    base = {"v": 1, "id": ident, "at": at, "type": kind, "itemId": item, "mode": mode}
    defaults = {
        "attempt": {"fen": PUZZLE_FEN, "played": "h5f7", "playedSan": "Vxf7#", "best": "h5f7", "bestSan": "Vxf7#",
                    "loss": 0, "correct": True, "try": 1},
        "result": {"solved": True, "tries": 1, "revealed": False, "seconds": 12.5, "review": False},
        "note": {"fen": PUZZLE_FEN, "text": "Şah çekişini atladım.", "reason": "mistake"},
        "game": {"color": "white", "rating": 1200, "outcome": "win", "moves": ["e2e4", "e7e5"], "startFen": None,
                 "planted": [{"ply": 4, "move": "f7f6", "loss": 300, "punished": True},
                             {"ply": 8, "move": "a7a6", "loss": 200, "punished": False}],
                 "userMistakes": [{"ply": 5, "played": "d2d4", "best": "g1f3", "loss": 120}]},
    }.get(kind, {})
    return {**base, **defaults, **fields}


class TrainingValidation(unittest.TestCase):
    def test_example_record_still_valid(self):
        data = coach_lib.read_json(ROOT / "docs" / "ornek-kayit.json", "kayıt")
        self.assertEqual(record.validate(data, "ornek_oyuncu"), [])

    def test_valid_set(self):
        self.assertEqual(coach_lib.validate_training(training_set(), "ornek_oyuncu"), [])
        self.assertEqual(coach_lib.count_types(training_set()), {"puzzle": 1, "lesson": 1, "sparring": 1})

    def test_fen_syntax(self):
        self.assertIsNone(coach_lib.fen_problem(START))
        self.assertIsNone(coach_lib.fen_problem(PUZZLE_FEN))
        for bad in ("", START.replace(" w ", " x "), START.rsplit(" ", 1)[0],
                    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP w KQkq - 0 1",
                    "rnbq1bnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                    "rnbqkbnr/ppppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNX w KQkq - 0 1",
                    START.replace("KQkq", "KK"), START.replace(" - ", " e4 "), START[:-1] + "0", 42):
            self.assertIsNotNone(coach_lib.fen_problem(bad), bad)

    def test_rejections_name_item_and_field(self):
        cases = [
            ({"fen": "8/8/8/8/8/8/8/8 w - - 0 1"}, 0, "'p1': fen"),
            ({"solution": ["e2e9"]}, 0, "'p1': solution"),
            ({"id": "bad id"}, 0, "items 1. öğe: id"),
            ({"type": "quiz"}, 0, "type"),
            ({"title": ""}, 1, "'l1': title"),
            ({"color": "red"}, 1, "'l1': color"),
            ({"line": []}, 1, "'l1': line"),
            ({"line": [{"move": "e2e4", "accept": ["zz"]}]}, 1, "accept"),
            ({"then": "later"}, 1, "'l1': then"),
            ({"continueMoves": 41}, 1, "continueMoves"),
            ({"rating": 3000}, 2, "'s1': rating"),
            ({"maxMoves": 5}, 2, "maxMoves"),
            ({"opening": ["e2e4"] * 41}, 2, "opening"),
            ({"mistakes": {"every": 6, "minLoss": 500, "maxLoss": 100}}, 2, "minLoss"),
            ({"startFen": "nope"}, 2, "'s1': startFen"),
            ({"opponent": "robot"}, 2, "'s1': opponent"),
            ({"opponent": None}, 2, "'s1': opponent null"),
        ]
        for change, index, expected in cases:
            data = training_set()
            data["items"][index] = {**data["items"][index], **change}
            problems = coach_lib.validate_training(data, "ornek_oyuncu")
            self.assertTrue(any(expected in problem for problem in problems), (change, problems))

    def test_explicit_null_rejected_like_browser(self):
        # queue.mjs treats only a missing startFen/solution as absent; null marks the item broken there.
        data = training_set()
        for index, field in ((0, "solution"), (1, "startFen"), (2, "startFen")):
            data["items"][index] = {**data["items"][index], field: None}
        problems = coach_lib.validate_training(data, "ornek_oyuncu")
        for expected in ("'p1': solution null", "'l1': startFen null", "'s1': startFen null"):
            self.assertTrue(any(expected in problem for problem in problems), (expected, problems))
        self.assertTrue(any("'p1': fen zorunlu" in problem for problem in coach_lib.validate_training(
            training_set(items=[{**training_set()["items"][0], "fen": None}]))))
        absent = training_set()
        del absent["items"][0]["solution"]
        self.assertEqual(coach_lib.validate_training(absent, "ornek_oyuncu"), [])
        self.assertEqual(coach_lib.validate_training(training_set(items=[{**training_set()["items"][1], "theme": None}])), [])

    def test_opponent_models(self):
        # "human" is the default; "planted" keeps the deliberate-mistake drill driven by mistakes.
        for model in ("human", "planted"):
            data = training_set()
            data["items"][2] = {**data["items"][2], "opponent": model}
            self.assertEqual(coach_lib.validate_training(data, "ornek_oyuncu"), [], model)
        human = training_set()
        human["items"][2] = {k: v for k, v in human["items"][2].items() if k != "mistakes"}
        self.assertEqual(coach_lib.validate_training(human, "ornek_oyuncu"), [])
        # The field belongs to sparring items: on a lesson it is ignored like any other unknown field.
        lesson = training_set()
        lesson["items"][1] = {**lesson["items"][1], "opponent": "planted"}
        self.assertEqual(coach_lib.validate_training(lesson, "ornek_oyuncu"), [])

    def test_set_level_rejections(self):
        self.assertTrue(coach_lib.validate_training(training_set(version=2)))
        self.assertTrue(coach_lib.validate_training(training_set(), "baska_oyuncu"))
        self.assertTrue(coach_lib.validate_training(training_set(title=None)))
        self.assertTrue(coach_lib.validate_training(training_set(level={"rating": 1200, "source": "tahmin"})))
        self.assertTrue(coach_lib.validate_training(training_set(items=[{"id": "x", "type": "puzzle",
                                                                         "title": "t", "fen": START}] * 2)))
        self.assertTrue(coach_lib.validate_training(training_set(items=[training_set()["items"][0]] * 201)))
        self.assertTrue(coach_lib.validate_training([]))


class EventValidation(unittest.TestCase):
    def test_valid_events(self):
        for kind in ("attempt", "result", "note", "game"):
            clean = coach_lib.validate_event(event(kind, f"e-{kind}", extra="drop me"))
            self.assertNotIn("extra", clean)
            self.assertEqual(clean["type"], kind)
        self.assertTrue(coach_lib.validate_event(event("attempt", "e1", best=None, bestSan=None, loss=None)))
        self.assertTrue(coach_lib.validate_event(event("result", "e2", itemId="oto:12345:17")))
        for model in ("human", "planted"):
            clean = coach_lib.validate_event(event("game", f"g-{model}", mode="sparring", opponent=model))
            self.assertEqual(clean["opponent"], model)
        self.assertNotIn("opponent", coach_lib.validate_event(event("game", "g-old", mode="sparring")))

    def test_invalid_events(self):
        bad = [
            event("move", "x"), {**event("result", "x"), "v": 2}, event("result", "x y"), event("result", "x", at="dün"),
            event("result", "x", item="a" * 121), event("result", "x", mode="blitz"),
            event("attempt", "x", played="e2-e4"), event("attempt", "x", correct="yes"), event("attempt", "x", **{"try": 0}),
            event("attempt", "x", fen="bozuk"), event("result", "x", solved=None), event("note", "x", text="a" * 2001),
            event("note", "x", text="  "), event("note", "x", reason="other"), event("game", "x", outcome="maybe"),
            event("game", "x", moves=["e2e4", "nope"]), event("game", "x", planted=[{"ply": 1}]),
            event("game", "x", userMistakes=[{"ply": 1, "played": "e2e4", "best": "zz"}]), "metin", [],
            event("game", "x", opponent="robot"), event("game", "x", opponent=1),
        ]
        for item in bad:
            with self.assertRaises(coach_lib.EventError, msg=str(item)[:80]):
                coach_lib.validate_event(item)


class ResultsLog(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / "sonuclar.jsonl"

    def tearDown(self):
        self.tmp.cleanup()

    def test_idempotent_append(self):
        events = [coach_lib.validate_event(event("result", "a")), coach_lib.validate_event(event("note", "b"))]
        self.assertEqual(coach_lib.append_events(self.path, events), 2)
        self.assertEqual(coach_lib.append_events(self.path, events), 0)
        self.assertEqual(coach_lib.append_events(self.path, events + [coach_lib.validate_event(event("result", "c"))]), 1)
        lines = self.path.read_text(encoding="utf-8").splitlines()
        self.assertEqual(len(lines), 3)
        self.assertTrue(all("receivedAt" in json.loads(line) for line in lines))

    def test_corrupt_lines_skipped(self):
        good = json.dumps(event("result", "ok1"))
        self.path.write_bytes(("﻿" + good + "\n{bozuk\n[1,2]\n" + json.dumps(event("move", "z")) + "\n\n"
                               + '{"v":1,"id":"yarım').encode("utf-8"))
        self.assertEqual([e["id"] for e in coach_lib.read_events(self.path)], ["ok1"])
        coach_lib.append_events(self.path, [coach_lib.validate_event(event("result", "ok2"))])
        self.assertEqual([e["id"] for e in coach_lib.read_events(self.path)], ["ok1", "ok2"])
        self.assertEqual(coach_lib.read_events(Path(self.tmp.name) / "yok.jsonl"), [])

    def test_huge_numbers_do_not_overflow(self):
        self.assertFalse(coach_lib.number(10 ** 400, 0, 100))
        self.assertTrue(coach_lib.number(10 ** 400, 0, float("inf")))
        self.assertFalse(coach_lib.number(float("nan"), 0, 100))
        self.assertFalse(coach_lib.number(True, 0, 100))
        huge = json.dumps(event("attempt", "a1", correct=False)).replace('"loss": 0', '"loss": ' + "9" * 400)
        self.path.write_text(huge + "\n" + json.dumps(event("result", "ok1")) + "\n", encoding="utf-8")
        self.assertEqual([e["id"] for e in coach_lib.read_events(self.path)], ["ok1"])
        self.assertEqual(coach_lib.append_events(self.path, [coach_lib.validate_event(event("result", "ok2"))]), 1)

    def test_summary_and_due(self):
        events = [coach_lib.validate_event(e) for e in [
            event("result", "r1", "p1", "2026-01-10T12:00:00Z", theme="mat"),
            event("result", "r2", "p1", "2026-01-13T12:00:00Z"),
            event("result", "r3", "p2", "2026-01-12T12:00:00Z", solved=False, tries=3),
            event("result", "r4", "p3", "2026-01-12T12:00:00Z", revealed=True),
            event("result", "r5", "l1", "2026-01-12T12:00:00Z", mode="lesson", tries=2),
            event("note", "n1", "p2", "2026-01-12T12:05:00Z", reason="review-failed", text="Eski not"),
            event("note", "n2", "p2", "2026-01-13T12:05:00Z", text="Yeni not"),
            event("game", "g1", "s1", "2026-01-13T13:00:00Z", mode="sparring"),
            event("attempt", "a1", "p2", "2026-01-12T11:59:00Z", correct=False),
            event("result", "r6", "s1", "2026-01-12T13:00:00Z", mode="sparring", solved=False),
            event("result", "r7", "eski", "2026-01-01T12:00:00Z"),
            event("result", "r8", "oto:g9:1", "2026-01-12T12:00:00Z", tries=2),
        ]]
        schedule = coach_lib.review_schedule(events)
        self.assertNotIn("s1", schedule)  # analysis matches never enter the review list
        self.assertEqual(schedule["eski"]["due"], date(2026, 1, 4))
        self.assertEqual(schedule["p1"]["due"], date(2026, 1, 20))  # 3 days, then 7 days
        self.assertEqual(schedule["p2"]["due"], date(2026, 1, 13))
        self.assertEqual(schedule["p3"]["due"], date(2026, 1, 13))  # revealed -> next day
        self.assertEqual(schedule["l1"]["due"], date(2026, 1, 13))  # second try -> next day
        on = date(2026, 1, 14)
        summary = coach_lib.results_summary(events, training_set(), on)
        # Only current set items and auto puzzles count; dropped items are listed apart.
        self.assertEqual([d["itemId"] for d in summary["due"]], ["l1", "oto:g9:1"])
        self.assertEqual([d["itemId"] for d in summary["dueRemoved"]], ["eski", "p2", "p3"])
        self.assertEqual(coach_lib.due_count(events, on, training_set()), 2)
        self.assertEqual(coach_lib.due_count(events, on, None), 1)  # no set: only auto puzzles, as in the browser
        # An auto puzzle whose game left the report can no longer be opened, so it is listed apart.
        self.assertEqual(coach_lib.due_count(events, on, training_set(), report_games={"g9"}), 2)
        gone = coach_lib.results_summary(events, training_set(), on, report_games={"g1"})
        self.assertEqual([d["itemId"] for d in gone["due"]], ["l1"])
        self.assertIn("oto:g9:1", [d["itemId"] for d in gone["dueRemoved"]])
        with self.assertRaises(coach_lib.EventError):  # a lone surrogate cannot be written to the log
            coach_lib.validate_event(event("result", "bad", theme="Ç\ud83c"))
        # Unreadable set: membership is unknown, so every non-sparring due item counts.
        self.assertEqual(coach_lib.due_count(events, on, None, set_valid=False), 5)
        self.assertEqual(coach_lib.results_summary(events, None, on, set_valid=False)["dueRemoved"], [])
        self.assertEqual(summary["totals"]["solved"], 6)
        self.assertEqual(summary["totals"]["failed"], 2)
        self.assertEqual(summary["byMode"]["sparring"], {"solved": 0, "failed": 1})  # still counted in stats
        self.assertEqual(summary["byMode"]["lesson"], {"solved": 1, "failed": 0})
        self.assertEqual(summary["byTheme"]["mat"], {"solved": 2, "failed": 0})  # from the event, then from the set
        self.assertEqual(summary["mostFailed"][0]["itemId"], "p2")
        self.assertEqual([n["text"] for n in summary["notes"]], ["Yeni not", "Eski not"])
        game = summary["games"][0]
        self.assertEqual((game["title"], game["punished"], game["missed"], len(game["userMistakes"])),
                         ("Analiz maçı", 1, 1, 1))
        self.assertIsNone(game["opponent"])  # older game events carry no opponent model
        later = coach_lib.results_summary(events, training_set(), on, since=date(2026, 1, 13))
        self.assertEqual(later["totals"]["results"], 1)
        self.assertEqual(len(later["due"]), 2)  # due ignores --since
        ladder = [coach_lib.validate_event(event("result", f"x{i}", "q", f"2026-02-{day:02d}T12:00:00Z"))
                  for i, day in enumerate((1, 4, 11, 25))]
        self.assertEqual(coach_lib.review_schedule(ladder)["q"]["due"], date(2026, 3, 27))  # 3, 7, 14, then 30
        zero = [coach_lib.validate_event(event("result", "z0", "q", tries=0))]
        self.assertEqual(coach_lib.review_schedule(zero)["q"]["due"], date(2026, 1, 11))  # browser: clean needs tries 1

    @unittest.skipUnless(hasattr(time, "tzset"), "time.tzset yok")
    def test_due_uses_local_calendar_days_across_dst(self):
        old = os.environ.get("TZ")
        os.environ["TZ"] = "America/New_York"
        time.tzset()
        try:
            # 03:30Z on 8 March is 22:30 on 7 March in New York; DST starts that night.
            ladder = [coach_lib.validate_event(event("result", "d1", "q", "2026-03-08T03:30:00Z"))]
            entry = coach_lib.review_schedule(ladder)["q"]
            self.assertEqual((entry["last"], entry["due"]), (date(2026, 3, 7), date(2026, 3, 10)))
            ladder.append(coach_lib.validate_event(event("result", "d2", "q", "2026-03-10T23:30:00-04:00")))
            self.assertEqual(coach_lib.review_schedule(ladder)["q"]["due"], date(2026, 3, 17))
            self.assertEqual(coach_lib.due_count(ladder, date(2026, 3, 16), None), 0)
        finally:
            if old is None:
                os.environ.pop("TZ", None)
            else:
                os.environ["TZ"] = old
            time.tzset()


def run_cli(*args) -> tuple[int, str, str]:
    out, err = io.StringIO(), io.StringIO()
    argv = sys.argv
    sys.argv = ["coach-record.py", *map(str, args)]
    try:
        with redirect_stdout(out), redirect_stderr(err):
            # main() reconfigures the real streams; StringIO has no reconfigure, so patch it in.
            for stream in (out, err):
                stream.reconfigure = lambda **kwargs: None
            code = record.main()
    finally:
        sys.argv = argv
    return code, out.getvalue(), err.getvalue()


class RecordCli(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        base = Path(self.tmp.name)
        self.config = base / "config.json"
        self.folder = base / "kayit"
        self.folder.mkdir()
        coach_lib.write_atomic(self.config, coach_lib.dump({"username": "ornek_oyuncu", "recordDir": str(self.folder)}))
        coach_lib.write_atomic(self.folder / "satranc-kaydi.json",
                               (ROOT / "docs" / "ornek-kayit.json").read_text(encoding="utf-8"))

    def tearDown(self):
        self.tmp.cleanup()

    def test_chat_presets(self):
        code, out, _ = run_cli("--config", self.config, "chat", "--preset", "claude")
        self.assertEqual(code, 0)
        self.assertIn("bir kez dene", out)
        self.assertEqual(json.loads(self.config.read_text(encoding="utf-8"))["chatCommand"],
                         ["claude", "-p", "--model", "opus"])
        run_cli("--config", self.config, "chat", "--preset", "codex")
        self.assertEqual(coach_lib.load_config(self.config)["chatCommand"], ["codex", "exec", "-"])
        run_cli("--config", self.config, "chat", "--timeout", "120", "--command", "python", "-X", "utf8", "x.py")
        config = coach_lib.load_config(self.config)
        self.assertEqual((config["chatCommand"], config["chatTimeout"]), (["python", "-X", "utf8", "x.py"], 120))
        run_cli("--config", self.config, "chat", "--off")
        self.assertNotIn("chatCommand", coach_lib.load_config(self.config))
        self.assertEqual(run_cli("--config", self.config, "chat")[0], 1)
        self.assertEqual(run_cli("--config", self.config, "chat", "--off", "--preset", "claude")[0], 1)

    def write_config(self, **extra):
        coach_lib.write_atomic(self.config, coach_lib.dump(
            {"username": "ornek_oyuncu", "recordDir": str(self.folder), **extra}))

    def test_config_chat_validation(self):
        for bad in ({"chatCommand": []}, {"chatCommand": "claude -p"}, {"chatCommand": ["claude", ""]},
                    {"chatTimeout": "90"}, {"chatTimeout": 0}, {"chatTimeout": -5}, {"chatTimeout": True}):
            self.write_config(**bad)
            with self.assertRaises(coach_lib.RecordError, msg=str(bad)):
                coach_lib.load_config(self.config)
        # Any positive timeout is accepted; the server clamps it to 5–300 as documented.
        for value, used in ((0.5, 5.0), (5000, 300.0), (10 ** 400, 300.0), (120, 120.0)):
            self.write_config(chatTimeout=value)
            self.assertEqual(coach_lib.chat_timeout(coach_lib.load_config(self.config)), used)

    def test_chat_command_repairs_bad_settings(self):
        self.write_config(chatCommand="claude -p", chatTimeout="90")
        self.assertEqual(run_cli("--config", self.config, "status")[0], 1)
        code, out, err = run_cli("--config", self.config, "chat", "--off")
        self.assertEqual(code, 0, err)
        self.assertIn("Geçersiz ayar kaldırıldı", err)
        config = coach_lib.load_config(self.config)
        self.assertNotIn("chatCommand", config)
        self.assertNotIn("chatTimeout", config)
        self.write_config(chatCommand=["claude", ""], chatTimeout=0)
        code, _, err = run_cli("--config", self.config, "chat", "--preset", "claude")
        self.assertEqual(code, 0, err)
        self.assertEqual(coach_lib.load_config(self.config), {"username": "ornek_oyuncu", "recordDir": str(self.folder),
                                                              "chatCommand": ["claude", "-p", "--model", "opus"]})
        self.write_config(chatCommand="x")
        self.assertEqual(run_cli("--config", self.config, "chat", "--timeout", "60")[0], 0)
        self.assertEqual(coach_lib.load_config(self.config).get("chatTimeout"), 60)
        self.write_config(username="x y")
        self.assertEqual(run_cli("--config", self.config, "chat", "--off")[0], 1)

    def test_training_results_status_apply(self):
        code, out, _ = run_cli("--config", self.config, "training")
        self.assertIn("Antrenman seti yok", out)
        coach_lib.write_atomic(self.folder / "antrenman.json", coach_lib.dump(training_set()))
        code, out, _ = run_cli("--config", self.config, "training", "check")
        self.assertEqual(code, 0)
        self.assertIn("3 öğe", out)
        self.assertIn("bulmaca: 1", out)
        bad = self.folder / "bozuk.json"
        coach_lib.write_atomic(bad, coach_lib.dump(training_set(items=[{"id": "p9", "type": "puzzle", "title": "x"}])))
        code, _, err = run_cli("--config", self.config, "training", "--file", bad)
        self.assertEqual(code, 1)
        self.assertIn("'p9': fen zorunlu", err)
        coach_lib.append_events(self.folder / "sonuclar.jsonl", [coach_lib.validate_event(e) for e in [
            event("result", "r1", "p1", "2026-01-10T12:00:00Z", solved=False),
            event("note", "n1", "p1", "2026-01-10T12:01:00Z"),
            event("game", "g1", "s1", "2026-01-10T13:00:00Z", mode="sparring")]])
        code, out, _ = run_cli("--config", self.config, "results", "--today", "2026-01-12")
        self.assertEqual(code, 0)
        for expected in ("Bugün tekrar edilecek: 1", "Mat tehdidi (p1)", "Şah çekişini atladım.", "1 cezalandırıldı"):
            self.assertIn(expected, out)
        code, out, _ = run_cli("--config", self.config, "results", "--json", "--since", "2026-01-11", "--today", "2026-01-12")
        report = json.loads(out)
        self.assertEqual((report["totals"]["events"], len(report["due"])), (0, 1))
        coach_lib.append_events(self.folder / "sonuclar.jsonl", [coach_lib.validate_event(e) for e in [
            event("result", "r2", "s1", "2026-01-10T13:05:00Z", mode="sparring", solved=False),
            event("result", "r3", "eski-bulmaca", "2026-01-01T12:00:00Z")]])
        code, out, _ = run_cli("--config", self.config, "results", "--today", "2026-01-12")
        self.assertIn("Bugün tekrar edilecek: 1\n", out)
        self.assertIn("Setten çıkmış ama vadesi gelmiş (sayıya girmez, sete geri eklenebilir): 1", out)
        self.assertIn("- eski-bulmaca · vade 2026-01-04", out)
        self.assertNotIn("Analiz maçı (s1) · vade", out)
        self.assertEqual(record.practice_state(coach_lib.load_config(self.config), date(2026, 1, 12))["due"], 1)

        self.assertEqual(run_cli("--config", self.config, "results", "--since", "dün")[0], 1)
        code, out, _ = run_cli("--config", self.config, "status")
        self.assertIn("Antrenman seti: 2. hafta · Üstünlüğü koru · 3 öğe", out)
        self.assertIn("Sonuçlar: 5 olay · bugün tekrar edilecek 1 öğe", out)  # p1 only
        data = Path(self.tmp.name) / "data.json"
        code, out, _ = run_cli("--config", self.config, "apply", "--data", data)
        self.assertEqual(code, 0)
        summary = (self.folder / "satranc-ozeti.md").read_text(encoding="utf-8")
        self.assertIn("## Antrenman", summary)
        self.assertIn("Şah çekişini atladım.", summary)
        self.assertIn("**Bugün tekrar** 1 öğe", summary)
        coach_lib.write_atomic(self.folder / "antrenman.json", "{bozuk")
        code, out, _ = run_cli("--config", self.config, "status")
        self.assertEqual(code, 0)
        self.assertIn("Antrenman seti: geçersiz", out)


ECHO = r'''
import json, sys, time
data = sys.stdin.buffer.read().decode("utf-8")
if "UYU" in data:
    time.sleep(60)
head, _, payload = data.rpartition("\n\n")
request = json.loads(payload)
if request["message"] == "boş":
    sys.exit(0)
if request["message"] == "hata":
    sys.stderr.write("giriş gerekli")
    sys.exit(3)
sys.stdout.buffer.write(json.dumps({"skill": head, "request": request}, ensure_ascii=False).encode("utf-8"))
'''


class ServerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        base = Path(self.tmp.name)
        self.dist = base / "dist"
        self.dist.mkdir()
        (self.dist / "index.html").write_text("<!doctype html><title>t</title>", encoding="utf-8")
        (self.dist / "app.mjs").write_text("export const a = 1;", encoding="utf-8")
        (self.dist / "data.json").write_text("{}", encoding="utf-8")
        (self.dist / "engine").mkdir()
        (self.dist / "engine" / "sf.wasm").write_bytes(b"\0asm")
        (base / "gizli.txt").write_text("gizli", encoding="utf-8")
        skill = base / ".agents" / "skills" / "chess-sohbet"
        skill.mkdir(parents=True)
        (skill / "SKILL.md").write_text("---\nname: chess-sohbet\ndescription: x\n---\n\nSKILL-METNI\n", encoding="utf-8")
        (base / "echo.py").write_text(ECHO, encoding="utf-8")
        self.folder = base / "kayit"
        self.config = base / "config.json"
        self.write_config(chatCommand=[sys.executable, str(base / "echo.py")], chatTimeout=5)
        self.server = server_mod.create_server(0, self.config, self.dist, base)
        self.server.app.quiet = True
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.tmp.cleanup()

    def write_config(self, **extra):
        coach_lib.write_atomic(self.config, coach_lib.dump(
            {"username": "ornek_oyuncu", "recordDir": str(self.folder), **extra}))

    def request(self, method, path, body=None, headers=None, raw=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        sent = {"Host": f"127.0.0.1:{self.port}"}
        if body is not None or raw is not None:
            sent["Content-Type"] = "application/json"
        sent.update(headers or {})
        data = raw if raw is not None else (json.dumps(body).encode("utf-8") if body is not None else None)
        connection.putrequest(method, path, skip_host=True, skip_accept_encoding=True)
        for key, value in sent.items():
            if value is not None:
                connection.putheader(key, value)
        if data is not None:
            connection.putheader("Content-Length", str(len(data)))
        connection.endheaders(data)
        response = connection.getresponse()
        content = response.read()
        connection.close()
        return response, content

    def json(self, *args, **kwargs):
        response, content = self.request(*args, **kwargs)
        self.assertIn("application/json", response.getheader("Content-Type", ""), content[:200])
        return response.status, json.loads(content.decode("utf-8")), response

    def test_static_files(self):
        response, content = self.request("GET", "/")
        self.assertEqual(response.status, 200)
        self.assertIn(b"<title>", content)
        response, _ = self.request("GET", "/app.mjs")
        self.assertEqual(response.getheader("Content-Type"), "text/javascript")
        response, _ = self.request("GET", "/engine/sf.wasm")
        self.assertEqual(response.getheader("Content-Type"), "application/wasm")
        response, _ = self.request("GET", "/data.json")
        self.assertEqual(response.getheader("Cache-Control"), "no-store")
        for path in ("/../gizli.txt", "/%2e%2e/gizli.txt", "/engine/", "/..%2fgizli.txt", "/.agents/x"):
            response, content = self.request("GET", path)
            self.assertEqual(response.status, 404, path)
            self.assertNotIn(b"gizli", content)
        self.assertIsNone(self.request("GET", "/")[0].getheader("Access-Control-Allow-Origin"))

    def test_state_without_training(self):
        status, state, response = self.json("GET", "/api/state")
        self.assertEqual(status, 200)
        self.assertEqual(response.getheader("Cache-Control"), "no-store")
        self.assertEqual((state["ok"], state["username"], state["training"], state["events"]),
                         (True, "ornek_oyuncu", None, []))
        self.assertEqual(state["chat"], {"enabled": True, "label": Path(sys.executable).name.split(".")[0]
                                         if sys.platform == "win32" else Path(sys.executable).name})

    def test_state_with_training(self):
        self.folder.mkdir()
        coach_lib.write_atomic(self.folder / "antrenman.json", "﻿" + json.dumps(training_set()))
        _, state, _ = self.json("GET", "/api/state")
        self.assertEqual(state["training"]["title"], "2. hafta · Üstünlüğü koru")
        coach_lib.write_atomic(self.folder / "antrenman.json", json.dumps(training_set(username="baska_oyuncu")))
        _, state, _ = self.json("GET", "/api/state")
        self.assertIsNone(state["training"])
        self.assertIn("kullanıcı adı", state["trainingError"])

    def test_no_setup(self):
        self.config.unlink()
        status, state, _ = self.json("GET", "/api/state")
        self.assertEqual((status, state["ok"], state["username"], state["chat"]["enabled"]), (200, False, None, False))
        self.assertIn("Kurulum", state["setupError"])
        status, answer, _ = self.json("POST", "/api/events", event("result", "a"))
        self.assertEqual((status, answer["ok"]), (503, False))
        self.assertIn("Kurulum", answer["error"])
        status, answer, _ = self.json("POST", "/api/chat", {"message": "merhaba"})
        self.assertEqual(status, 503)
        self.assertEqual(self.request("GET", "/")[0].status, 200)

    def test_events(self):
        status, answer, _ = self.json("POST", "/api/events", [event("result", "a"), event("note", "b")])
        self.assertEqual((status, answer["saved"]), (200, 2))
        status, answer, _ = self.json("POST", "/api/events", event("result", "a"))
        self.assertEqual((status, answer["saved"], answer["skipped"]), (200, 0, 1))
        status, answer, _ = self.json("POST", "/api/events", [event("result", "c"), event("move", "d")])
        self.assertEqual(status, 400)
        self.assertIn("2. olay", answer["error"])
        _, state, _ = self.json("GET", "/api/state")
        self.assertEqual([e["id"] for e in state["events"]], ["a", "b"])
        self.assertTrue(all("receivedAt" in e for e in state["events"]))
        self.assertEqual(self.json("POST", "/api/events", [])[0], 400)
        self.assertEqual(self.json("POST", "/api/events", [event("result", f"x{i}") for i in range(201)])[0], 400)
        self.assertEqual(self.json("POST", "/api/events", raw=b"{bozuk")[0], 400)
        self.assertEqual(self.json("POST", "/api/events", raw=b"\xff\xfe")[0], 400)
        self.assertEqual(self.json("POST", "/api/events", event("result", "e"),
                                   headers={"Content-Type": "text/plain"})[0], 415)
        self.assertEqual(self.json("POST", "/api/events", raw=b" " * (300 * 1024))[0], 413)
        self.assertEqual(self.json("GET", "/api/events")[0], 405)
        self.assertEqual(self.json("POST", "/api/state", {})[0], 405)
        self.assertEqual(self.json("GET", "/api/yok")[0], 404)
        self.assertEqual(self.json("DELETE", "/api/events")[0], 405)

    def test_unreadable_log_and_record_dir(self):
        self.folder.mkdir()
        (self.folder / "sonuclar.jsonl").mkdir()  # stands in for a locked or unreadable file
        status, state, _ = self.json("GET", "/api/state")
        self.assertEqual((status, state["ok"], state["events"]), (200, True, []))
        self.assertIn("sonuclar.jsonl okunamadı", state["eventsError"])
        status, answer, _ = self.json("POST", "/api/events", event("result", "a"))
        self.assertEqual((status, answer["ok"]), (503, False))
        self.assertIn("yazılamadı", answer["error"])
        target = Path(self.tmp.name) / "dosya.txt"
        target.write_text("x", encoding="utf-8")
        self.write_config(recordDir=str(target))
        status, state, _ = self.json("GET", "/api/state")
        self.assertEqual((status, state["ok"], state["training"]), (200, True, None))
        self.assertIn("eventsError", state)
        self.assertEqual(self.json("POST", "/api/events", event("result", "a"))[0], 503)

    def test_huge_numbers(self):
        self.folder.mkdir()
        line = json.dumps(event("attempt", "a1", correct=False)).replace('"loss": 0', '"loss": ' + "9" * 400)
        (self.folder / "sonuclar.jsonl").write_text(line + "\n", encoding="utf-8")
        status, state, _ = self.json("GET", "/api/state")
        self.assertEqual((status, state["events"]), (200, []))
        self.assertEqual(self.json("POST", "/api/events", event("result", "a"))[0], 200)
        self.write_config(chatCommand=["x"], chatTimeout=10 ** 400)
        status, state, _ = self.json("GET", "/api/state")
        self.assertEqual((status, state["chat"]["enabled"]), (200, True))
        self.assertNotIn("setupError", state)

    def test_host_and_origin(self):
        self.assertEqual(self.json("GET", "/api/state", headers={"Host": f"evil.example:{self.port}"})[0], 403)
        self.assertEqual(self.json("GET", "/", headers={"Host": "evil.example"})[0], 403)
        self.assertEqual(self.json("GET", "/api/state", headers={"Host": f"localhost:{self.port}"})[0], 200)
        bad = {"Origin": "http://evil.example"}
        self.assertEqual(self.json("POST", "/api/events", event("result", "o"), headers=bad)[0], 403)
        self.assertEqual(self.json("POST", "/api/events", event("result", "o"), headers={"Origin": "null"})[0], 403)
        own = {"Origin": f"http://localhost:{self.port}"}
        self.assertEqual(self.json("POST", "/api/events", event("result", "o"), headers=own)[0], 200)

    def test_chat(self):
        request = {"message": "Neden?", "context": {"fen": PUZZLE_FEN, "mode": "puzzle"},
                   "history": [{"role": "user", "text": f"m{i}"} for i in range(15)]}
        status, answer, _ = self.json("POST", "/api/chat", request)
        self.assertEqual(status, 200, answer)
        echoed = json.loads(answer["text"])
        self.assertEqual(echoed["skill"].strip(), "SKILL-METNI")
        self.assertEqual(echoed["request"]["message"], "Neden?")
        self.assertEqual(len(echoed["request"]["history"]), 12)
        self.assertEqual(echoed["request"]["history"][-1]["text"], "m14")
        status, answer, _ = self.json("POST", "/api/chat", {"message": "hata"})
        self.assertEqual(status, 502)
        self.assertIn("giriş gerekli", answer["error"])
        self.assertEqual(self.json("POST", "/api/chat", {"message": "boş"})[0], 502)
        self.assertEqual(self.json("POST", "/api/chat", {"message": ""})[0], 400)
        self.assertEqual(self.json("POST", "/api/chat", {"message": "a" * 2001})[0], 400)
        self.assertEqual(self.json("POST", "/api/chat", {"message": "a", "context": {"x": "y" * 30000}})[0], 400)
        self.assertEqual(self.json("POST", "/api/chat", {"message": "a", "history": [{"role": "x", "text": "y"}]})[0], 400)
        self.write_config(chatCommand=["olmayan-komut-xyz"])
        status, answer, _ = self.json("POST", "/api/chat", {"message": "merhaba"})
        self.assertEqual(status, 502)
        self.assertIn("bulunamadı", answer["error"])

    def test_chat_disabled(self):
        self.write_config()
        _, state, _ = self.json("GET", "/api/state")
        self.assertEqual(state["chat"], {"enabled": False, "label": None})
        status, answer, _ = self.json("POST", "/api/chat", {"message": "merhaba"})
        self.assertEqual((status, answer["ok"]), (503, False))

    def test_chat_timeout_and_busy(self):
        results = []
        slow = threading.Thread(target=lambda: results.append(self.json("POST", "/api/chat", {"message": "UYU"})))
        started = time.monotonic()
        slow.start()
        time.sleep(1)
        status, answer, _ = self.json("POST", "/api/chat", {"message": "merhaba"})
        self.assertEqual(status, 429)
        self.assertIn("bekleniyor", answer["error"])
        slow.join(30)
        status, answer, _ = results[0]
        self.assertEqual(status, 502)
        self.assertIn("cevap vermedi", answer["error"])
        self.assertLess(time.monotonic() - started, 20)


if __name__ == "__main__":
    unittest.main()
