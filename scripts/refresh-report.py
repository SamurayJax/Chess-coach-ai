#!/usr/bin/env python3
"""Refresh a local GUI snapshot from Chess.com's public API and local Stockfish."""

from __future__ import annotations

import argparse
from collections import Counter
from contextlib import closing, contextmanager
from datetime import datetime, timezone
import io
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import sys
from tempfile import NamedTemporaryFile, TemporaryDirectory, TemporaryFile
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import chess
import chess.pgn
import httpx

from chess_coach import analysis, chesscom, coach, db, gameview, moves, reports


GAME_LIMIT = 30
GAME_LINK = re.compile(r"https://(?:www\.)?chess\.com/game/live/(\d+)$")
PLAYER = re.compile(r"[a-zA-Z0-9_-]{2,40}")
PHASES = {"opening": "açılış", "middlegame": "oyun ortası", "endgame": "oyun sonu"}
FOCUS = {
    "thrown_win": "Taş üstünlüğünü korumaya çalış. Hamleden önce rakibin en tehlikeli cevabını bul.",
    "blunder": "Hamleden önce rakibin şah çekişlerini, taş alışlarını ve doğrudan tehditlerini kontrol et.",
    "opening": "İlk on hamlede hafif taşlarını geliştirip şahını güvene almayı çalış.",
    "time": "Karar süreni ikiye böl. Basit hamlelerde saati koru, kritik tehditlerde düşün.",
    "gradual": "Oyun ortasından iki konumu aç ve her biri için bir hedef kare belirle.",
}
COACH_INSTRUCTION = (
    "Yalnızca verilen toplam istatistikleri kullan. Türkçe, yalın, en çok 3 kısa cümle yaz. "
    "Elveriyorsa önceki 15 ve son 15 maçı karşılaştır, ardından bir somut satranç alıştırması ver. "
    "Az örneklemden kalıcı gelişim veya nedensellik çıkarma. Eksik veri, hamle ve isim uydurma. "
    "Yalnızca düz metin yaz."
)


class QuietGameBuilder(chess.pgn.GameBuilder):
    def handle_error(self, error: Exception) -> None:
        self.game.errors.append(error)


def valid_game(game: dict, username: str) -> dict | None:
    if not (game.get("rated") is True and game.get("rules") == "chess"
            and game.get("time_class") == "rapid" and type(game.get("end_time")) is int
            and game["end_time"] > 0 and GAME_LINK.fullmatch(game.get("url") or "")):
        return None
    try:
        row = chesscom.game_row(game, username)
    except (AttributeError, KeyError, TypeError):
        return None
    if row is None or not isinstance(row["pgn"], str):
        return None
    parsed = chess.pgn.read_game(io.StringIO(row["pgn"]), Visitor=QuietGameBuilder)
    if (parsed is None or parsed.errors or not parsed.variations
            or parsed.headers.get("Result") not in {"1-0", "0-1", "1/2-1/2"}):
        return None
    try:
        if not parsed.board().is_valid():
            return None
    except ValueError:
        return None
    return row


def fetch_recent(client: chesscom.ChessComClient, username: str) -> list[dict]:
    archive_path = re.compile(
        r"https://api\.chess\.com/pub/player/" + re.escape(username.lower())
        + r"/games/\d{4}/(?:0[1-9]|1[0-2])"
    )
    archives = sorted({url for url in client.archives(username)
                       if isinstance(url, str) and archive_path.fullmatch(url)}, reverse=True)
    rows = {}
    for url in archives:
        for game in client.month(url):
            row = valid_game(game, username)
            if row:
                rows.setdefault(row["url"], row)
        if len(rows) >= GAME_LIMIT:
            break
    return sorted(rows.values(), key=lambda row: (row["end_time"], row["url"]), reverse=True)[:GAME_LIMIT]


@contextmanager
def claim_refresh(database: Path):
    database.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    lock_db = database.with_name(database.name + ".refresh-lock")
    for path in (lock_db, database):
        try:
            descriptor = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        except FileExistsError:
            continue
        os.close(descriptor)
    with closing(sqlite3.connect(lock_db, timeout=1)) as lock:
        try:
            lock.execute("BEGIN IMMEDIATE")
        except sqlite3.OperationalError as error:
            if "locked" not in str(error).lower():
                raise
            raise RuntimeError("Aynı maç önbelleği için bir rapor güncellemesi zaten çalışıyor.") from error
        try:
            yield
        finally:
            lock.rollback()


def scope_games(conn: sqlite3.Connection, rows: list[dict], username: str) -> None:
    db.insert_games(conn, username, rows)
    conn.execute("CREATE TEMP TABLE active_report_games (url TEXT PRIMARY KEY)")
    conn.executemany("INSERT INTO active_report_games VALUES (?)", [(row["url"],) for row in rows])
    # The upstream analysis queries and reports all read `games`. Shadow that table
    # only on this connection to keep them scoped to the chosen PubAPI window.
    conn.execute("""CREATE TEMP VIEW games AS
        SELECT g.* FROM main.games AS g JOIN active_report_games USING (url)""")
    cache_count = conn.execute("SELECT count(*) FROM games WHERE username=?", (username.lower(),)).fetchone()[0]
    if cache_count != len(rows):
        raise RuntimeError("Bu önbellekte başka bir kullanıcının maç kayıtları var. Bu profil için ayrı bir önbellek kullan.")


def evaluate_pending(conn: sqlite3.Connection, username: str, engine_path: str | None) -> None:
    if not analysis.status(conn, username)["games_pending"]:
        return
    engine = engine_path or os.environ.get("CHESS_COACH_STOCKFISH") or shutil.which("stockfish")
    if not engine:
        raise RuntimeError("Stockfish bulunamadı. Kurduktan sonra --stockfish ile çalıştırılabilir dosyayı seç.")
    factory = analysis.default_engine_factory(engine)
    while analysis.status(conn, username)["games_pending"]:
        progress = analysis.analyze_pending(conn, factory, username, limit=GAME_LIMIT, workers=1)
        if not progress["analyzed_now"]:
            raise RuntimeError("Stockfish tamamlanmamış maçları analiz edemedi.")


def get_games(conn: sqlite3.Connection, username: str, user_zone: ZoneInfo) -> tuple[list[dict], list[dict]]:
    entries = gameview.list_games(conn, username, n=GAME_LIMIT, time_class="rapid")["games"]
    games, featured = [], []
    for row in entries:
        review = gameview.get_game(conn, row["url"], include_pv=False, username=username)
        analyzed = review["moves"]
        if not analyzed or not review["meta"]["analyzed"]:
            raise RuntimeError("Kaydedilen analizde tamamlanmamış maç var.")
        final_board = chess.Board(analyzed[-1]["fen_before"])
        final_board.push_uci(analyzed[-1]["uci"])
        frame = [[
            move["fen_before"].split()[0], move["san"], move["uci"], move["class"],
            move["eval_before"]["cp"], move["eval_before"]["mate"],
        ] for move in analyzed]
        last = analyzed[-1]["eval_after"]
        frame.append([final_board.board_fen(), None, None, None, last["cp"], last["mate"]])
        game = {
            "id": row["game_id"], "link": row["url"], "opponent": row["opponent"] or "Rakip",
            "opponentRating": row["opponent_rating"], "rating": row["my_rating"],
            "color": row["color"], "result": row["result"], "opening": row["opening"] or "",
            "date": datetime.fromisoformat(row["end_time"]).astimezone(user_zone).date().isoformat(),
            "timeControl": row["time_control"], "frames": frame,
        }
        if analyzed[0]["fen_before"] != chess.STARTING_FEN:
            game["startFen"] = analyzed[0]["fen_before"]
        games.append(game)
        for move in analyzed:
            if (move["color"] != row["color"] or move["class"] not in {"blunder", "mistake"}
                    or not move["best_san"] or not move["best_uci"]):
                continue
            featured.append((move["wp_loss"], {
                "gameId": row["game_id"], "ply": move["ply"], "title": "Kritik hamleyi incele",
                "best": move["best_san"], "bestUci": move["best_uci"],
                "note": f"Maçta {move['san']} oynadın. Stockfish {move['best_san']} hamlesini önerdi. "
                        f"Oynadığın hamle, aracın konum puanında {move['wp_loss']:g} puanlık düşüşe karşılık geldi.",
            }))
    # Prefer variety so the initial three positions come from different games.
    top = {}
    for _, position in sorted(featured, key=lambda item: item[0], reverse=True):
        top.setdefault(position["gameId"], position)
    return games, list(top.values())[:3]


def window_summary(window: list[dict]) -> dict:
    outcomes = Counter(game["outcome"] for game in window)
    return {
        "games": len(window),
        "wins": outcomes["W"], "draws": outcomes["D"], "losses": outcomes["L"],
        "moves": sum(game["moves"] for game in window),
        "blunders": sum(game["blunders"] for game in window),
    }


def integer(value) -> int | None:
    return value if type(value) is int else None


def assemble(conn: sqlite3.Connection, username: str, stats: dict, zone: ZoneInfo) -> tuple[dict, dict]:
    games, featured = get_games(conn, username, zone)
    weakness = reports.weakness_report(conn, username, "rapid", GAME_LIMIT)
    clock = reports.time_pressure_report(conn, username, "rapid", GAME_LIMIT).get("blunders", {})
    player_moves = moves.my_moves(conn, username, "rapid", GAME_LIMIT)
    summary = coach.game_summaries(player_moves)
    per_id = {entry["url"]: entry for entry in summary}
    ordered = [per_id[game["link"]] for game in games]
    ranking = integer(stats.get("chess_rapid", {}).get("last", {}).get("rating"))
    puzzle = integer(stats.get("tactics", {}).get("highest", {}).get("rating"))
    snapshot = {
        "username": username, "rating": ranking if ranking is not None else games[0]["rating"],
        "puzzleBest": puzzle, "games": games, "record": weakness["record"],
        "winning": weakness["winning_positions"], "clock": clock,
        "byPhase": weakness["by_phase"], "featured": featured,
    }
    counts = Counter(coach.classify_non_win(entry) for entry in ordered if entry["outcome"] != "W")
    details = {
        "sample": window_summary(ordered),
        "recent": window_summary(ordered[:15]) if len(ordered) == GAME_LIMIT else None,
        "previous": window_summary(ordered[15:]) if len(ordered) == GAME_LIMIT else None,
        "nonWinCauses": dict(counts),
        "winningPositions": {
            key: snapshot["winning"][key]
            for key in ("games_reaching_winning_position", "of_which_not_won")
        },
        "blundersWithTime": integer(clock.get("with_plenty_of_time")),
    }
    if details["recent"] is not None:
        recent_urls = {game["link"] for game in games[:15]}
        details["byPhase"] = phase_comparison(player_moves, recent_urls)
    return snapshot, details


def phase_comparison(player_moves: list[dict], recent_urls: set[str]) -> dict:
    phase_totals = {phase: {key: {"moves": 0, "blunders": 0}
                           for key in ("recent", "previous")} for phase in PHASES}
    for move in player_moves:
        key = "recent" if move["url"] in recent_urls else "previous"
        phase = phase_totals[move["phase"]][key]
        phase["moves"] += 1
        phase["blunders"] += move["kind"] == "blunder"
    return phase_totals


def rate_per_100(window: dict) -> float:
    return 100 * window["blunders"] / window["moves"] if window["moves"] else 0


def rate(window: dict) -> str:
    return f"{rate_per_100(window):.1f}".replace(".", ",")


def largest_phase_increase(details: dict) -> str:
    largest = 0.0
    text = ""
    for phase, periods in details.get("byPhase", {}).items():
        recent, previous = periods["recent"], periods["previous"]
        if min(recent["moves"], previous["moves"]) < 30:
            continue
        delta = rate_per_100(recent) - rate_per_100(previous)
        if delta > largest and rate(recent) != rate(previous):
            largest = delta
            text = f" En belirgin artış {PHASES[phase]} bölümünde, 100 hamle başına {rate(previous)} → {rate(recent)}."
    return text


def baseline(details: dict) -> str:
    sample = details["sample"]
    recent, previous = details["recent"], details["previous"]
    prefix = f"{sample['games']} maçta {sample['wins']} galibiyet, {sample['draws']} beraberlik ve {sample['losses']} mağlubiyet var."
    if recent and previous:
        prefix = (f"Son 15 maçta {recent['wins']}, önceki 15 maçta {previous['wins']} galibiyet aldın. "
                  f"Büyük hata oranı önceki 15 maçta 100 hamle başına {rate(previous)}, son 15 maçta {rate(recent)}.")
    counts = details["nonWinCauses"]
    focus = max(counts, key=counts.get) if counts else None
    advice = FOCUS.get(focus, "Kazandığın iki maçtan birer kritik karar seçip neden işe yaradığını yaz.")
    return f"{prefix}{largest_phase_increase(details)} {advice}"


def external_coaching(command: list[str], timeout: float, details: dict) -> str | None:
    payload = json.dumps({"instruction": COACH_INSTRUCTION, "aggregates": details}, ensure_ascii=False)
    try:
        with TemporaryDirectory(prefix="chess-coach-command-") as folder, TemporaryFile() as output:
            result = subprocess.run(
                command, input=payload.encode(), stdout=output, stderr=subprocess.DEVNULL,
                cwd=folder, timeout=timeout, check=False, shell=False,
            )
            output.seek(0)
            response = output.read(4097)
        if result.returncode or not response or len(response) > 4096:
            return None
        text = " ".join(response.decode("utf-8").split())
        return text if text and len(text) <= 600 else None
    except (OSError, UnicodeError, subprocess.TimeoutExpired):
        return None


def write_report(
    path: Path, snapshot: dict, details: dict, command: list[str], timeout: float, force_coach: bool = False,
) -> bool:
    try:
        old = json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, UnicodeError, json.JSONDecodeError):
        old = None
    if isinstance(old, dict) and str(old.get("username", "")).lower() == snapshot["username"].lower():
        for field, kind in (("plan", list), ("focus", dict), ("coach", dict)):
            if field not in snapshot and isinstance(old.get(field), kind):
                snapshot[field] = old[field]
    expected = "configured-command" if command else "local-baseline"
    if not force_coach and isinstance(old, dict):
        previous = old.get("coachUpdate")
        if (isinstance(previous, dict) and previous.get("provider") == expected
                and isinstance(previous.get("updatedAt"), str) and previous.get("text")
                and {key: value for key, value in old.items() if key != "coachUpdate"} == snapshot):
            return False
    external = external_coaching(command, timeout, details) if command else None
    provider, text = ("configured-command", external) if external else ("local-baseline", baseline(details))
    if command and not external:
        print("Koç komutu sonuç vermedi. Yerel istatistik özeti kullanıldı.", file=sys.stderr)
    if not force_coach and isinstance(old, dict):
        old_update = old.get("coachUpdate")
        if (isinstance(old_update, dict) and old_update.get("provider") == provider
                and old_update.get("text") == text
                and {key: value for key, value in old.items() if key != "coachUpdate"} == snapshot):
            return False
    snapshot["coachUpdate"] = {
        "updatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"), "text": text, "provider": provider,
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    pending = None
    try:
        with NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as handle:
            pending = Path(handle.name)
            json.dump(snapshot, handle, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        pending.replace(path)
    finally:
        if pending:
            pending.unlink(missing_ok=True)
    return True


def arguments():
    parser = argparse.ArgumentParser(description="Son 30 tamamlanmış puanlı rapid maçı yerelde günceller.")
    parser.add_argument("--username", required=True, help="Chess.com kullanıcı adı")
    parser.add_argument("--output", type=Path, default=Path("dist/data.json"))
    parser.add_argument("--database", type=Path, help="Varsayılan .chess-coach/<kullanıcı>.sqlite3")
    parser.add_argument("--stockfish", help="Stockfish çalıştırılabilir dosya yolu")
    parser.add_argument("--timezone", default="Europe/Istanbul")
    parser.add_argument("--coach-timeout", type=float, default=30.0, help="Koç komutu zaman sınırı (1–120 sn)")
    parser.add_argument("--force-coach", action="store_true", help="Maçlar değişmese de koç özetini yeniden oluştur")
    parser.add_argument("--coach-command", nargs=argparse.REMAINDER, default=[], metavar="KOMUT",
                        help="İsteğe bağlı koç komutu ve argümanları. Bu seçenek en sonda olmalı.")
    args = parser.parse_args()
    if not PLAYER.fullmatch(args.username):
        parser.error("--username geçerli bir Chess.com kullanıcı adı olmalı")
    if not 1 <= args.coach_timeout <= 120:
        parser.error("--coach-timeout 1–120 saniye arasında olmalı")
    try:
        args.zone = ZoneInfo(args.timezone)
    except ZoneInfoNotFoundError:
        parser.error("--timezone geçerli bir IANA saat dilimi olmalı")
    if args.database is None:
        args.database = Path(".chess-coach") / (args.username.lower() + ".sqlite3")
    if args.output.resolve() in {args.database.resolve(), args.database.with_name(args.database.name + ".refresh-lock").resolve()}:
        parser.error("--output ve --database ayrı dosyaları göstermeli")
    return args


def main() -> int:
    args = arguments()
    try:
        with claim_refresh(args.database):
            with httpx.Client(base_url=chesscom.BASE_URL, timeout=25,
                              headers={"User-Agent": chesscom.USER_AGENT}) as http:
                client = chesscom.ChessComClient(http)
                rows = fetch_recent(client, args.username)
                if not rows:
                    raise RuntimeError("Tamamlanmış puanlı standart rapid maçı bulunamadı.")
                response = http.get(f"/player/{args.username.lower()}/stats")
                response.raise_for_status()
                stats = response.json()
            with closing(db.connect(args.database)) as cache:
                scope_games(cache, rows, args.username)
                evaluate_pending(cache, args.username, args.stockfish)
                snapshot, details = assemble(cache, args.username, stats, args.zone)
            written = write_report(
                args.output, snapshot, details, args.coach_command, args.coach_timeout, args.force_coach,
            )
    except (RuntimeError, OSError, ValueError, sqlite3.Error, httpx.HTTPError, chess.engine.EngineError) as error:
        print(f"Rapor güncellenemedi. {error}", file=sys.stderr)
        return 1
    print(f"{len(rows)} maç. " + ("Rapor güncellendi." if written else "Rapor zaten güncel."))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
