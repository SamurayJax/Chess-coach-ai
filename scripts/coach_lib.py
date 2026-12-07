"""Shared, stdlib-only helpers for coach-record.py and coach-server.py.

Validation of the training set (antrenman.json), the results log (sonuclar.jsonl)
and the review summary live here so the server and the record script agree.
"""

from __future__ import annotations

from collections import Counter
from datetime import date, datetime, timedelta, timezone
import json
import math
import os
from pathlib import Path
import re
from tempfile import NamedTemporaryFile

ROOT = Path(__file__).resolve().parent.parent
CONFIG = ROOT / ".chess-coach" / "config.json"
TRAINING_NAME = "antrenman.json"
RESULTS_NAME = "sonuclar.jsonl"
PLAYER = re.compile(r"[a-zA-Z0-9_-]{2,40}")
ITEM_ID = re.compile(r"[a-zA-Z0-9_.:-]{1,80}")
EVENT_REF = re.compile(r"[a-zA-Z0-9_.:-]{1,120}")
UCI = re.compile(r"[a-h][1-8][a-h][1-8][qrbn]?")
MODES = ("puzzle", "lesson", "sparring")
# Sparring opponent models: human-like (default) or deliberate planted mistakes.
OPPONENTS = ("human", "planted")
COLORS = ("white", "black")
LEVEL_SOURCES = ("chess.com-api", "kullanici", "karma")
INTERVALS = (3, 7, 14, 30)
CHAT_PRESETS = {"claude": ["claude", "-p", "--model", "opus"], "codex": ["codex", "exec", "-"]}


class RecordError(Exception):
    pass


def today() -> str:
    return date.today().isoformat()


def is_date(value) -> bool:
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        return False
    try:
        date.fromisoformat(value)
    except ValueError:
        return False
    return True


def text(value, limit: int = 2000) -> bool:
    return isinstance(value, str) and 0 < len(value.strip()) <= limit


def integer(value, low: int, high: int) -> bool:
    return type(value) is int and low <= value <= high


def number(value, low: float, high: float) -> bool:
    # math.isfinite overflows on huge ints; int/float comparisons are exact, so ints skip it.
    return (type(value) is int or (type(value) is float and math.isfinite(value))) and low <= value <= high


def one_of(value, choices) -> bool:
    return isinstance(value, str) and value in choices


def texts(value, limit: int) -> bool:
    return value is None or (isinstance(value, list) and all(text(item, limit) for item in value))


def is_uci(value) -> bool:
    return isinstance(value, str) and UCI.fullmatch(value) is not None


def write_atomic(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    pending = None
    try:
        with NamedTemporaryFile(mode="w", encoding="utf-8", newline="\n", dir=path.parent, delete=False) as handle:
            pending = Path(handle.name)
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        pending.replace(path)
    finally:
        if pending:
            pending.unlink(missing_ok=True)


def dump(value) -> str:
    return json.dumps(value, ensure_ascii=False, indent=2) + "\n"


def read_json(path: Path, label: str):
    try:
        # utf-8-sig also reads files that a Windows editor saved with a byte order mark.
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        raise RecordError(f"{label} bulunamadı: {path}") from None
    except (ValueError, RecursionError) as error:
        raise RecordError(f"{label} geçerli UTF-8 JSON değil: {path} ({error})") from None


def chat_problems(config: dict) -> dict[str, str]:
    """Invalid chat fields mapped to their Turkish problem text."""
    problems = {}
    command = config.get("chatCommand")
    if command is not None and (not isinstance(command, list) or not 0 < len(command) <= 50
                                or not all(text(part, 1000) for part in command)):
        problems["chatCommand"] = "chatCommand boş olmayan metinlerden oluşan bir liste olmalı"
    timeout = config.get("chatTimeout")
    if timeout is not None and not (number(timeout, 0, math.inf) and timeout > 0):
        problems["chatTimeout"] = "chatTimeout saniye cinsinden pozitif bir sayı olmalı (sunucu 5–300 arasına çeker)"
    return problems


def check_chat(config: dict) -> list[str]:
    return list(chat_problems(config).values())


def chat_timeout(config: dict) -> float:
    return float(min(max(config.get("chatTimeout") or 90, 5), 300))


def load_config(path: Path, chat: bool = True) -> dict:
    """With chat=False the chat fields are not checked, so `chat` can repair them."""
    config = read_json(path, "Kurulum dosyası")
    if (not isinstance(config, dict) or not isinstance(config.get("username"), str)
            or not PLAYER.fullmatch(config["username"]) or not text(config.get("recordDir"), 500)):
        raise RecordError(f"Kurulum dosyasında kullanıcı adı veya kayıt klasörü geçersiz: {path}")
    problems = check_chat(config) if chat else []
    if problems:
        raise RecordError(f"Kurulum dosyası geçersiz: {path}\n- " + "\n- ".join(problems))
    return config


def record_dir(config: dict, root: Path = ROOT) -> Path:
    try:
        folder = Path(config["recordDir"]).expanduser()
        folder = folder if folder.is_absolute() else root / folder
        folder.exists()
    except (RuntimeError, ValueError, OSError) as error:
        raise RecordError(f"Kayıt klasörü kullanılamıyor: {config['recordDir']} ({error})") from None
    return folder


# --- FEN and the training set -------------------------------------------------

def fen_problem(value) -> str | None:
    """Syntax only; move legality is checked by the browser when it loads the set."""
    if not isinstance(value, str) or len(value) > 100:
        return "altı bölümlü tam FEN olmalı"
    parts = value.split(" ")
    if len(parts) != 6:
        return "altı bölümlü tam FEN olmalı"
    placement, side, castling, passant, half, full = parts
    ranks = placement.split("/")
    if len(ranks) != 8:
        return "taş dizilişinde sekiz sıra olmalı"
    for rank in ranks:
        size = 0
        for char in rank:
            if char in "12345678":
                size += int(char)
            elif char in "pnbrqkPNBRQK":
                size += 1
            else:
                return f"taş dizilişinde geçersiz karakter: {char}"
        if size != 8:
            return "taş dizilişinde her sıra sekiz kare olmalı"
    if placement.count("K") != 1 or placement.count("k") != 1:
        return "iki tarafta da tek bir şah olmalı"
    if side not in ("w", "b"):
        return "sıra w ya da b olmalı"
    if not re.fullmatch(r"-|K?Q?k?q?", castling) or not castling:
        return "rok hakkı - ya da KQkq alt kümesi olmalı"
    if not re.fullmatch(r"-|[a-h][36]", passant):
        return "geçerken alma karesi - ya da a3–h6 olmalı"
    if not re.fullmatch(r"\d{1,4}", half) or not re.fullmatch(r"\d{1,4}", full) or int(full) < 1:
        return "hamle sayaçları geçersiz"
    return None


def check_uci_list(value, where: str, field: str, low: int, high: int, problems: list[str]) -> None:
    if not isinstance(value, list) or not low <= len(value) <= high:
        problems.append(f"{where}: {field} {low}–{high} hamlelik bir liste olmalı")
    elif not all(is_uci(move) for move in value):
        problems.append(f"{where}: {field} UCI biçiminde hamleler içermeli (ör. e2e4, e7e8q)")


def check_optional_text(item: dict, field: str, limit: int, where: str, problems: list[str]) -> None:
    if item.get(field) is not None and not text(item[field], limit):
        problems.append(f"{where}: {field} en çok {limit} karakterlik boş olmayan bir metin olmalı")


def absent_or_null(item: dict, field: str, where: str, problems: list[str]) -> bool:
    """The browser treats only a missing startFen/solution as absent; an explicit null breaks the item."""
    if field in item and item[field] is None:
        problems.append(f"{where}: {field} null olamaz, kullanılmayacaksa alanı hiç yazma")
    return item.get(field) is None


def check_fen_field(item: dict, field: str, where: str, problems: list[str], required: bool) -> None:
    if required and item.get(field) is None:
        problems.append(f"{where}: {field} zorunlu")
        return
    if absent_or_null(item, field, where, problems):
        return
    problem = fen_problem(item[field])
    if problem:
        problems.append(f"{where}: {field} {problem}")


def check_item(item, index: int, problems: list[str]) -> str | None:
    if not isinstance(item, dict):
        problems.append(f"items {index}. öğe bir nesne olmalı")
        return None
    item_id = item.get("id")
    if not isinstance(item_id, str) or not ITEM_ID.fullmatch(item_id):
        problems.append(f"items {index}. öğe: id [a-zA-Z0-9_.:-] karakterlerinden 1–80 uzunlukta olmalı")
        item_id = None
    where = f"'{item_id}'" if item_id else f"items {index}. öğe"
    kind = item.get("type")
    if not one_of(kind, MODES):
        problems.append(f"{where}: type puzzle, lesson ya da sparring olmalı")
        return item_id
    if not text(item.get("title"), 120):
        problems.append(f"{where}: title en çok 120 karakterlik zorunlu bir metin olmalı")
    check_optional_text(item, "theme", 80, where, problems)
    check_optional_text(item, "explanation", 2000, where, problems)
    if kind == "puzzle":
        check_fen_field(item, "fen", where, problems, required=True)
        check_optional_text(item, "prompt", 300, where, problems)
        if not absent_or_null(item, "solution", where, problems):
            check_uci_list(item["solution"], where, "solution", 1, 20, problems)
        source = item.get("source")
        if source is not None and (not isinstance(source, dict)
                                   or not (text(source.get("gameId"), 120) or integer(source.get("gameId"), 0, 2**53))
                                   or not integer(source.get("ply"), 0, 2000)):
            problems.append(f"{where}: source {{gameId, ply}} biçiminde olmalı")
        return item_id
    if not one_of(item.get("color"), COLORS):
        problems.append(f"{where}: color white ya da black olmalı")
    check_fen_field(item, "startFen", where, problems, required=False)
    if kind == "lesson":
        check_optional_text(item, "opening", 120, where, problems)
        line = item.get("line")
        if not isinstance(line, list) or not 1 <= len(line) <= 60:
            problems.append(f"{where}: line 1–60 adımlık bir liste olmalı")
        else:
            for step_no, step in enumerate(line, 1):
                if not isinstance(step, dict) or not is_uci(step.get("move")):
                    problems.append(f"{where}: line {step_no}. adımda move UCI biçiminde olmalı")
                    continue
                if step.get("comment") is not None and not text(step["comment"], 1000):
                    problems.append(f"{where}: line {step_no}. adımda comment en çok 1000 karakter olmalı")
                if step.get("accept") is not None:
                    check_uci_list(step["accept"], where, f"line {step_no}. adımda accept", 0, 10, problems)
        if item.get("then") is not None and not one_of(item["then"], ("stop", "engine")):
            problems.append(f"{where}: then stop ya da engine olmalı")
        if item.get("continueMoves") is not None and not integer(item["continueMoves"], 1, 40):
            problems.append(f"{where}: continueMoves 1–40 arası tam sayı olmalı")
        return item_id
    if item.get("opening") is not None:
        check_uci_list(item["opening"], where, "opening", 0, 40, problems)
    if not absent_or_null(item, "opponent", where, problems) and not one_of(item["opponent"], OPPONENTS):
        problems.append(f"{where}: opponent human ya da planted olmalı")
    if item.get("rating") is not None and not integer(item["rating"], 400, 2800):
        problems.append(f"{where}: rating 400–2800 arası tam sayı olmalı")
    if item.get("maxMoves") is not None and not integer(item["maxMoves"], 10, 200):
        problems.append(f"{where}: maxMoves 10–200 arası tam sayı olmalı")
    mistakes = item.get("mistakes")
    if mistakes is not None:
        if (not isinstance(mistakes, dict) or not integer(mistakes.get("every"), 1, 50)
                or not integer(mistakes.get("minLoss"), 0, 3000) or not integer(mistakes.get("maxLoss"), 0, 3000)):
            problems.append(f"{where}: mistakes {{every 1–50, minLoss, maxLoss 0–3000}} biçiminde olmalı")
        elif mistakes["minLoss"] > mistakes["maxLoss"]:
            problems.append(f"{where}: mistakes.minLoss maxLoss değerinden büyük olamaz")
    return item_id


def validate_training(data, username: str | None = None) -> list[str]:
    if not isinstance(data, dict) or type(data.get("version")) is not int or data["version"] != 1:
        return ["Antrenman seti bir nesne olmalı ve version 1 olmalı"]
    problems: list[str] = []
    if not isinstance(data.get("username"), str) or not PLAYER.fullmatch(data["username"]):
        problems.append("username geçerli bir Chess.com kullanıcı adı olmalı")
    elif username and data["username"].lower() != username.lower():
        problems.append("Setteki kullanıcı adı kurulum dosyasındakiyle aynı olmalı")
    if data.get("createdAt") is not None and not is_date(data["createdAt"]):
        problems.append("createdAt YYYY-MM-DD olmalı")
    if not text(data.get("title"), 120):
        problems.append("title en çok 120 karakterlik zorunlu bir metin olmalı")
    if data.get("note") is not None and not text(data["note"], 2000):
        problems.append("note en çok 2000 karakterlik boş olmayan bir metin olmalı")
    level = data.get("level")
    if level is not None and (not isinstance(level, dict) or not integer(level.get("rating"), 100, 3500)
                              or not one_of(level.get("source"), LEVEL_SOURCES)):
        problems.append("level {rating 100–3500, source chess.com-api|kullanici|karma} biçiminde olmalı")
    items = data.get("items")
    if not isinstance(items, list) or len(items) > 200:
        problems.append("items en çok 200 öğelik bir liste olmalı")
        return problems
    seen: set[str] = set()
    for index, item in enumerate(items, 1):
        item_id = check_item(item, index, problems)
        if item_id in seen:
            problems.append(f"'{item_id}': id sette birden fazla kez geçiyor")
        if item_id:
            seen.add(item_id)
    return problems


def load_training(folder: Path, username: str | None, path: Path | None = None) -> dict | None:
    """Return the validated set, None when the file does not exist, or raise RecordError."""
    path = path or folder / TRAINING_NAME
    if not path.exists():
        return None
    data = read_json(path, "Antrenman seti")
    problems = validate_training(data, username)
    if problems:
        raise RecordError("Antrenman seti geçersiz:\n- " + "\n- ".join(problems))
    return data


def count_types(training: dict) -> dict:
    counts = Counter(item["type"] for item in training["items"])
    return {kind: counts.get(kind, 0) for kind in MODES}


# --- Results log --------------------------------------------------------------

class EventError(ValueError):
    pass


def _need(condition: bool, where: str, message: str) -> None:
    if not condition:
        raise EventError(f"{where}: {message}")


def _nullable(event: dict, field: str, check) -> bool:
    return event.get(field) is None or check(event[field])


def _short(value, limit: int) -> bool:
    return isinstance(value, str) and 0 < len(value) <= limit


def validate_event(event, where: str = "olay") -> dict:
    """Return a cleaned copy holding only the contract fields, or raise EventError in Turkish."""
    _need(isinstance(event, dict), where, "bir JSON nesnesi olmalı")
    kind = event.get("type")
    _need(one_of(kind, ("attempt", "result", "note", "game")), where,
          "type attempt, result, note ya da game olmalı")
    _need(event.get("v") == 1 and type(event.get("v")) is int, where, "v her zaman 1 olmalı")
    _need(isinstance(event.get("id"), str) and EVENT_REF.fullmatch(event["id"]) is not None, where,
          "id [a-zA-Z0-9_.:-] karakterlerinden 1–120 uzunlukta olmalı")
    where = f"{where} ({event['id']})"
    _need(event_time(event.get("at")) is not None, where, "at ISO 8601 zamanı olmalı")
    _need(isinstance(event.get("itemId"), str) and EVENT_REF.fullmatch(event["itemId"]) is not None, where,
          "itemId [a-zA-Z0-9_.:-] karakterlerinden 1–120 uzunlukta olmalı")
    _need(one_of(event.get("mode"), MODES), where, "mode puzzle, lesson ya da sparring olmalı")
    fields = ["v", "id", "at", "type", "itemId", "mode"]
    if kind == "attempt":
        _need(fen_problem(event.get("fen")) is None, where, "fen tam FEN olmalı")
        _need(is_uci(event.get("played")), where, "played UCI hamlesi olmalı")
        _need(_nullable(event, "best", is_uci), where, "best UCI hamlesi ya da null olmalı")
        for field in ("playedSan", "bestSan"):
            _need(_nullable(event, field, lambda v: _short(v, 12)), where, f"{field} kısa SAN metni ya da null olmalı")
        _need(_nullable(event, "loss", lambda v: number(v, -100000, 100000)), where, "loss sayı ya da null olmalı")
        _need(type(event.get("correct")) is bool, where, "correct true ya da false olmalı")
        _need(integer(event.get("try"), 1, 1000), where, "try 1'den başlayan tam sayı olmalı")
        fields += ["fen", "played", "playedSan", "best", "bestSan", "loss", "correct", "try"]
    elif kind == "result":
        _need(type(event.get("solved")) is bool, where, "solved true ya da false olmalı")
        _need(integer(event.get("tries"), 0, 1000), where, "tries 0–1000 arası tam sayı olmalı")
        _need(type(event.get("revealed")) is bool, where, "revealed true ya da false olmalı")
        _need(_nullable(event, "seconds", lambda v: number(v, 0, 864000)), where, "seconds sayı ya da null olmalı")
        _need(_nullable(event, "review", lambda v: type(v) is bool), where, "review true ya da false olmalı")
        _need(_nullable(event, "theme", lambda v: _short(v, 80)), where, "theme en çok 80 karakter olmalı")
        fields += ["solved", "tries", "revealed", "seconds", "review", "theme"]
    elif kind == "note":
        _need(_nullable(event, "fen", lambda v: fen_problem(v) is None), where, "fen tam FEN ya da null olmalı")
        _need(text(event.get("text"), 2000), where, "text en çok 2000 karakterlik boş olmayan bir metin olmalı")
        _need(one_of(event.get("reason"), ("mistake", "review-failed", "free")), where,
              "reason mistake, review-failed ya da free olmalı")
        fields += ["fen", "text", "reason"]
    else:
        _need(one_of(event.get("color"), COLORS), where, "color white ya da black olmalı")
        _need(_nullable(event, "rating", lambda v: integer(v, 100, 3500)), where, "rating 100–3500 olmalı")
        _need(one_of(event.get("outcome"), ("win", "loss", "draw", "abandoned")), where,
              "outcome win, loss, draw ya da abandoned olmalı")
        moves = event.get("moves")
        _need(isinstance(moves, list) and len(moves) <= 1000 and all(is_uci(m) for m in moves), where,
              "moves en çok 1000 UCI hamlelik bir liste olmalı")
        _need(_nullable(event, "startFen", lambda v: fen_problem(v) is None), where, "startFen tam FEN olmalı")
        _need(_nullable(event, "opponent", lambda v: one_of(v, OPPONENTS)), where, "opponent human ya da planted olmalı")
        planted = event.get("planted") or []
        _need(isinstance(planted, list) and len(planted) <= 200 and all(
            isinstance(p, dict) and integer(p.get("ply"), 0, 2000) and is_uci(p.get("move"))
            and _nullable(p, "loss", lambda v: number(v, -100000, 100000)) and type(p.get("punished")) is bool
            for p in planted), where, "planted {ply, move, loss, punished} listesi olmalı (en çok 200)")
        mistakes = event.get("userMistakes") or []
        _need(isinstance(mistakes, list) and len(mistakes) <= 200 and all(
            isinstance(m, dict) and integer(m.get("ply"), 0, 2000) and is_uci(m.get("played"))
            and _nullable(m, "best", is_uci) and _nullable(m, "loss", lambda v: number(v, -100000, 100000))
            for m in mistakes), where, "userMistakes {ply, played, best, loss} listesi olmalı (en çok 200)")
        event = {**event, "planted": [{k: p.get(k) for k in ("ply", "move", "loss", "punished")} for p in planted],
                 "userMistakes": [{k: m.get(k) for k in ("ply", "played", "best", "loss")} for m in mistakes]}
        fields += ["color", "rating", "opponent", "outcome", "moves", "startFen", "planted", "userMistakes"]
    cleaned = {field: event[field] for field in fields if field in event}
    try:
        json.dumps(cleaned, ensure_ascii=False).encode("utf-8")
    except (UnicodeEncodeError, ValueError):
        _need(False, where, "metin UTF-8 olarak yazılamıyor (yarım kalmış karakter)")
    return cleaned


def event_time(value) -> datetime | None:
    if not isinstance(value, str) or not 10 <= len(value) <= 40:
        return None
    try:
        moment = datetime.fromisoformat(value)
    except ValueError:
        return None
    # Browser timestamps are usually UTC; the review calendar follows the local day.
    return moment.astimezone() if moment.tzinfo else moment


def event_day(event: dict) -> date | None:
    moment = event_time(event.get("at")) or event_time(event.get("receivedAt"))
    return moment.date() if moment else None


def read_events(path: Path) -> list[dict]:
    """Read the append-only log, skipping lines that are not valid events."""
    try:
        raw = path.read_bytes()
    except FileNotFoundError:
        return []
    events, seen = [], set()
    for line in raw.decode("utf-8-sig", errors="replace").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            event = json.loads(line)
            clean = validate_event(event)
        except (ValueError, RecursionError, OverflowError):
            continue
        if clean["id"] in seen:
            continue
        seen.add(clean["id"])
        if isinstance(event.get("receivedAt"), str) and len(event["receivedAt"]) <= 40:
            clean["receivedAt"] = event["receivedAt"]
        events.append(clean)
    return events


def append_events(path: Path, events: list[dict], now: str | None = None) -> int:
    """Append validated events whose id is not yet logged. Caller holds the lock."""
    known = {event["id"] for event in read_events(path)}
    stamp = now or datetime.now(timezone.utc).isoformat(timespec="seconds")
    lines = []
    for event in events:
        if event["id"] in known:
            continue
        known.add(event["id"])
        lines.append(json.dumps({**event, "receivedAt": stamp}, ensure_ascii=False, separators=(",", ":"),
                                allow_nan=False))
    if not lines:
        return 0
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "ab") as handle:
        # A torn last line (crash mid-write) must not swallow the first new event.
        if handle.tell() > 0:
            with open(path, "rb") as tail:
                tail.seek(-1, os.SEEK_END)
                if tail.read(1) != b"\n":
                    handle.write(b"\n")
        handle.write(("\n".join(lines) + "\n").encode("utf-8"))
        handle.flush()
        os.fsync(handle.fileno())
    return len(lines)


def _sort_key(event: dict):
    moment = event_time(event.get("at"))
    return moment.timestamp() if moment else 0.0


def review_schedule(events: list[dict]) -> dict[str, dict]:
    """Per item: next local due day from result events (3, 7, 14, 30 calendar days after clean solves,
    else next day). Analysis matches (mode sparring) never enter the review list, as in the browser."""
    state: dict[str, dict] = {}
    for event in sorted((e for e in events if e["type"] == "result" and e["mode"] != "sparring"), key=_sort_key):
        day = event_day(event)
        if day is None:
            continue
        entry = state.setdefault(event["itemId"], {"step": -1})
        clean = event["solved"] and event["tries"] == 1 and not event["revealed"]
        entry["step"] = min(entry["step"] + 1, len(INTERVALS) - 1) if clean else -1
        gap = INTERVALS[entry["step"]] if clean else 1
        entry.update(due=day + timedelta(days=gap), last=day, solved=event["solved"], clean=clean)
    return state


def reviewable_ids(training: dict | None) -> set[str]:
    """Item ids the browser can offer for review: the set's non-sparring items (auto oto: ids always count)."""
    return {item["id"] for item in (training or {}).get("items", []) if item["type"] != "sparring"}


def report_game_ids(path) -> set[str] | None:
    """Game ids in the interface report, or None when it cannot be read. Never writes the report."""
    try:
        games = read_json(Path(path), "Rapor").get("games")
        return {str(game["id"]) for game in games if isinstance(game, dict) and "id" in game}
    except (RecordError, OSError, AttributeError, TypeError):
        return None


def due_entries(events: list[dict], on: date, training: dict | None, set_valid: bool = True,
                report_games: set[str] | None = None) -> tuple[list[dict], list[dict]]:
    """Due entries split like the browser's list: (current set items or oto:, items dropped from the set).
    With set_valid=False (antrenman.json unreadable) the set is unknown, so every due id counts.
    report_games holds the game ids of the current report; an oto: puzzle whose game left the report
    can no longer be opened, so it goes to the dropped list. None means the report is unknown."""
    known = reviewable_ids(training) if set_valid else None
    due, removed = [], []
    for item_id, entry in review_schedule(events).items():
        if entry["due"] <= on:
            if item_id.startswith("oto:"):
                keep = report_games is None or item_id[4:].rsplit(":", 1)[0] in report_games
            else:
                keep = known is None or item_id in known
            (due if keep else removed).append({"itemId": item_id, **entry})
    for entries in (due, removed):
        entries.sort(key=lambda entry: (entry["due"], entry["itemId"]))
    return due, removed


def results_summary(events: list[dict], training: dict | None, on: date, since: date | None = None,
                    set_valid: bool = True, report_games: set[str] | None = None) -> dict:
    items = {item["id"]: item for item in (training or {}).get("items", [])}

    def title(item_id: str):
        return items[item_id]["title"] if item_id in items else None

    def row(entry: dict) -> dict:
        return {"itemId": entry["itemId"], "title": title(entry["itemId"]), "dueDate": entry["due"].isoformat(),
                "lastDate": entry["last"].isoformat(), "lastSolved": entry["solved"]}

    due, removed = due_entries(events, on, training, set_valid, report_games)
    chosen = [e for e in events if since is None or ((event_day(e) or date.min) >= since)]
    results = [e for e in chosen if e["type"] == "result"]
    by_mode = {mode: {"solved": 0, "failed": 0} for mode in MODES}
    by_theme: dict[str, dict] = {}
    per_item: dict[str, Counter] = {}
    for event in results:
        outcome = "solved" if event["solved"] else "failed"
        by_mode[event["mode"]][outcome] += 1
        theme = event.get("theme") or (items.get(event["itemId"]) or {}).get("theme") or "(tema yok)"
        by_theme.setdefault(theme, {"solved": 0, "failed": 0})[outcome] += 1
        per_item.setdefault(event["itemId"], Counter())[outcome] += 1
    failed = sorted(((item_id, c) for item_id, c in per_item.items() if c["failed"]),
                    key=lambda pair: (-pair[1]["failed"], pair[1]["solved"], pair[0]))[:10]
    notes = sorted((e for e in chosen if e["type"] == "note"), key=_sort_key, reverse=True)
    games = sorted((e for e in chosen if e["type"] == "game"), key=_sort_key, reverse=True)
    return {
        "today": on.isoformat(), "since": since.isoformat() if since else None,
        "training": {"title": training["title"], "items": len(training["items"]), "types": count_types(training)}
        if training else None,
        "totals": {"events": len(chosen), "attempts": sum(e["type"] == "attempt" for e in chosen),
                   "results": len(results), "solved": sum(e["solved"] for e in results),
                   "failed": sum(not e["solved"] for e in results), "notes": len(notes), "games": len(games)},
        "byMode": by_mode, "byTheme": dict(sorted(by_theme.items())),
        "due": [row(entry) for entry in due], "dueRemoved": [row(entry) for entry in removed],
        "mostFailed": [{"itemId": i, "title": title(i), "failed": c["failed"], "solved": c["solved"]} for i, c in failed],
        "notes": [{"date": (event_day(e) or on).isoformat(), "itemId": e["itemId"], "title": title(e["itemId"]),
                   "reason": e["reason"], "text": e["text"]} for e in notes],
        "games": [{"date": (event_day(e) or on).isoformat(), "itemId": e["itemId"], "title": title(e["itemId"]),
                   "color": e["color"], "rating": e.get("rating"), "opponent": e.get("opponent"),
                   "outcome": e["outcome"], "moves": len(e["moves"]),
                   "planted": len(e["planted"]), "punished": sum(p["punished"] for p in e["planted"]),
                   "missed": sum(not p["punished"] for p in e["planted"]), "userMistakes": e["userMistakes"]}
                  for e in games],
    }


def due_count(events: list[dict], on: date, training: dict | None, set_valid: bool = True,
              report_games: set[str] | None = None) -> int:
    return len(due_entries(events, on, training, set_valid, report_games)[0])
