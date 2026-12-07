#!/usr/bin/env python3
"""Validate, publish and update the local coaching file (coach.json).

The coaching file holds the profile, periods, weekly plan and progress log.
It lives where the user chose (a local folder or an Obsidian vault). The
interface reads a copy from dist/coach.json, which is ignored by git.

  python scripts/coach-file.py where                     # show the configured file
  python scripts/coach-file.py init --path PATH --username NAME
  python scripts/coach-file.py validate [PATH]
  python scripts/coach-file.py sync [PATH]               # validate and copy to dist/coach.json
  python scripts/coach-file.py merge-progress PROGRESS.json [PATH]

Only the standard library is used.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG = ROOT / ".chess-coach" / "config.json"
TEMPLATE = ROOT / "templates" / "coach.example.json"
PUBLISHED = ROOT / "dist" / "coach.json"
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def load_config() -> dict:
    try:
        return json.loads(CONFIG.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}


def configured_path(explicit: str | None) -> Path:
    if explicit:
        return Path(explicit).expanduser()
    path = load_config().get("coachFile")
    if not path:
        sys.exit("Koçluk dosyası seçilmedi. Önce: coach-file.py init --path YOL --username KULLANICI")
    return Path(path).expanduser()


def is_date(value) -> bool:
    if not isinstance(value, str) or not DATE.match(value):
        return False
    try:
        dt.date.fromisoformat(value)
        return True
    except ValueError:
        return False


def validate(doc: dict) -> list[str]:
    problems = []
    if doc.get("schema") != 1:
        problems.append("schema 1 olmalı")
    if not isinstance(doc.get("username"), str) or not doc["username"].strip():
        problems.append("username eksik")
    week = doc.get("week") or {}
    days = week.get("days")
    if not isinstance(days, list) or not 1 <= len(days) <= 7:
        problems.append("week.days 1–7 gün içermeli")
        days = []
    if week.get("start") is not None and not is_date(week.get("start")):
        problems.append("week.start YYYY-AA-GG olmalı")
    for i, day in enumerate(days, 1):
        if not isinstance(day, dict) or not str(day.get("title", "")).strip():
            problems.append(f"{i}. günün title alanı eksik")
            continue
        minutes = day.get("minutes")
        if minutes is not None and (not isinstance(minutes, int) or not 0 < minutes <= 600):
            problems.append(f"{i}. günün minutes alanı 1–600 arası tam sayı olmalı")
        if not isinstance(day.get("tasks", []), list):
            problems.append(f"{i}. günün tasks alanı dizi olmalı")
    profile = doc.get("profile") or {}
    budget = profile.get("budget") or {}
    if days and all(isinstance(d.get("minutes"), int) for d in days if isinstance(d, dict)):
        days_ok = isinstance(budget.get("daysPerWeek"), int) and isinstance(budget.get("minutesPerDay"), int)
        if days_ok:
            weekly = sum(d["minutes"] for d in days)
            limit = budget["daysPerWeek"] * budget["minutesPerDay"]
            if weekly > limit:
                problems.append(f"Haftalık plan {weekly} dk, onaylanan bütçe {limit} dk. Planı bütçeye sığdır.")
            if len(days) > budget["daysPerWeek"]:
                problems.append(f"Plan {len(days)} gün, bütçe haftada {budget['daysPerWeek']} gün.")
    for rating in profile.get("ratings", []):
        if not (isinstance(rating, dict) and is_date(rating.get("date")) and isinstance(rating.get("rating"), int)):
            problems.append("profile.ratings öğeleri date ve tam sayı rating içermeli")
            break
    for period in doc.get("periods", []):
        if not isinstance(period, dict) or not period.get("title"):
            problems.append("Her dönemin title alanı olmalı")
            continue
        for key in ("start", "end"):
            if period.get(key) is not None and not is_date(period[key]):
                problems.append(f"{period['title']}: {key} YYYY-AA-GG olmalı")
        if period.get("status") not in (None, "planned", "active", "done"):
            problems.append(f"{period['title']}: status planned, active veya done olmalı")
    for entry in doc.get("log", []):
        if not (isinstance(entry, dict) and is_date(entry.get("date")) and entry.get("text")):
            problems.append("log öğeleri date ve text içermeli")
            break
    return problems


def read(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        sys.exit(f"Dosya yok: {path}")
    except json.JSONDecodeError as error:
        sys.exit(f"{path} geçerli JSON değil: {error}")


def write(path: Path, doc: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def check_or_exit(doc: dict, path: Path) -> None:
    problems = validate(doc)
    if problems:
        print(f"{path} içinde sorunlar var:")
        for problem in problems:
            print(" -", problem)
        sys.exit(1)


def cmd_init(args) -> None:
    path = Path(args.path).expanduser()
    if path.exists() and not args.force:
        print(f"{path} zaten var, üzerine yazılmadı.")
    else:
        doc = json.loads(TEMPLATE.read_text(encoding="utf-8"))
        today = dt.date.today().isoformat()
        doc.update({"username": args.username, "updatedAt": today, "log": [
            {"date": today, "type": "plan", "text": "Koçluk dosyası şablondan oluşturuldu. Profil soruları bekleniyor."}
        ], "nextStep": "İkinci oturumda profil sorularını yanıtla."})
        doc["profile"] = {"ratings": [], "resources": [], "budget": {}}
        doc["periods"] = []
        doc.pop("estimate", None)
        doc["themes"] = []
        write(path, doc)
        print(f"Oluşturuldu: {path}")
    CONFIG.parent.mkdir(parents=True, exist_ok=True)
    config = load_config()
    config["coachFile"] = str(path.resolve())
    config["username"] = args.username
    CONFIG.write_text(json.dumps(config, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Yapılandırma kaydedildi: {CONFIG.relative_to(ROOT)}")


def cmd_where(args) -> None:
    config = load_config()
    print(config.get("coachFile") or "Koçluk dosyası seçilmedi.")


def cmd_validate(args) -> None:
    path = configured_path(args.path)
    check_or_exit(read(path), path)
    print(f"Geçerli: {path}")


def cmd_sync(args) -> None:
    path = configured_path(args.path)
    check_or_exit(read(path), path)
    PUBLISHED.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(path, PUBLISHED)
    print(f"Arayüze kopyalandı: {PUBLISHED.relative_to(ROOT)}")


def cmd_merge(args) -> None:
    path = configured_path(args.path)
    doc = read(path)
    progress = read(Path(args.progress).expanduser())
    if progress.get("kind") != "chess-coach-progress":
        sys.exit("Bu dosya arayüzden dışa aktarılan bir ilerleme dosyası değil.")
    if str(progress.get("username", "")).lower() != str(doc.get("username", "")).lower():
        sys.exit("İlerleme dosyası başka bir kullanıcıya ait.")
    days = progress.get("days", [])
    done = [d["title"] for d in days if d.get("done")]
    puzzles = progress.get("puzzles", {}) or {}
    solved = sum(1 for p in puzzles.values() if p.get("result") == "solved")
    clean = sum(1 for p in puzzles.values() if p.get("result") == "solved" and p.get("attempts") == 1 and not p.get("hints"))
    date = str(progress.get("exportedAt", ""))[:10] or dt.date.today().isoformat()
    text = f"Hafta {progress.get('weekStart') or '?'}: {len(done)}/{len(days)} gün tamamlandı"
    if done:
        text += " (" + ", ".join(done) + ")"
    text += f". Bulmaca: {len(puzzles)} denendi, {solved} çözüldü, {clean} ipucusuz ilk denemede."
    log = doc.setdefault("log", [])
    if any(entry.get("type") == "session" and entry.get("text") == text for entry in log):
        print("Bu ilerleme zaten kayıtlı.")
        return
    log.append({"date": date, "type": "session", "text": text})
    doc["updatedAt"] = dt.date.today().isoformat()
    write(path, doc)
    print("Kayda eklendi:", text)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    init = sub.add_parser("init", help="Seçilen konumda boş koçluk dosyası oluştur ve yolu kaydet")
    init.add_argument("--path", required=True)
    init.add_argument("--username", required=True)
    init.add_argument("--force", action="store_true")
    init.set_defaults(func=cmd_init)
    sub.add_parser("where").set_defaults(func=cmd_where)
    for name, func in (("validate", cmd_validate), ("sync", cmd_sync)):
        command = sub.add_parser(name)
        command.add_argument("path", nargs="?")
        command.set_defaults(func=func)
    merge = sub.add_parser("merge-progress")
    merge.add_argument("progress")
    merge.add_argument("path", nargs="?")
    merge.set_defaults(func=cmd_merge)
    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
