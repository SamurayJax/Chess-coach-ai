#!/usr/bin/env python3
"""Keep the local coaching record (profile, ratings, plans, sessions) and publish it to the GUI.

Only the standard library is used, so the `Chess` skill can run this before the
analysis environment exists.
"""

from __future__ import annotations

import argparse
import http.client
from datetime import date, datetime, timezone
import json
import os
from pathlib import Path
import re
import sys
from tempfile import NamedTemporaryFile
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
CONFIG = ROOT / ".chess-coach" / "config.json"
RECORD_NAME = "satranc-kaydi.json"
SUMMARY_NAME = "satranc-ozeti.md"
PLAYER = re.compile(r"[a-zA-Z0-9_-]{2,40}")
TEMPOS = {"rapid": "chess_rapid", "blitz": "chess_blitz", "bullet": "chess_bullet", "daily": "chess_daily"}
API = "https://api.chess.com/pub/player/{}/stats"
STAGES = {
    "kurulum-yok": "Kurulum yapılmamış. docs/asistan-promptu.md adımlarını izle.",
    "profil": "Profil soruları bekliyor. Dört soru grubunu sor, puanı al, süreyi doğrulat.",
    "plan": "Profil hazır, plan yok. İlk planı yaz ve `apply` çalıştır.",
    "devam": "Kaldığın yerden devam et. Son seansı ve sonraki adımı göster.",
}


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


def one_of(value, choices) -> bool:
    return isinstance(value, str) and value in choices


def texts(value, limit: int) -> bool:
    return value is None or (isinstance(value, list) and all(text(item, limit) for item in value))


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


def load_config(path: Path) -> dict:
    config = read_json(path, "Kurulum dosyası")
    if (not isinstance(config, dict) or not isinstance(config.get("username"), str)
            or not PLAYER.fullmatch(config["username"]) or not text(config.get("recordDir"), 500)):
        raise RecordError(f"Kurulum dosyasında kullanıcı adı veya kayıt klasörü geçersiz: {path}")
    return config


def record_dir(config: dict) -> Path:
    try:
        folder = Path(config["recordDir"]).expanduser()
        folder = folder if folder.is_absolute() else ROOT / folder
        folder.exists()
    except (RuntimeError, ValueError) as error:
        raise RecordError(f"Kayıt klasörü kullanılamıyor: {config['recordDir']} ({error})") from None
    return folder


def check_profile(profile, problems: list[str]) -> None:
    if not isinstance(profile, dict):
        problems.append("profile bir nesne veya null olmalı")
        return
    if not one_of(profile.get("tempo"), TEMPOS):
        problems.append("profile.tempo rapid, blitz, bullet veya daily olmalı")
    if profile.get("targetRating") is not None and not integer(profile["targetRating"], 100, 3500):
        problems.append("profile.targetRating 100–3500 arası tam sayı veya null olmalı")
    if not integer(profile.get("weeklyMinutes"), 1, 10080):
        problems.append("profile.weeklyMinutes kullanıcının doğruladığı haftalık dakika olmalı")
    if not is_date(profile.get("confirmedAt")):
        problems.append("profile.confirmedAt YYYY-MM-DD olmalı")
    for field in ("history", "study", "purpose", "schedule", "targetNote"):
        if profile.get(field) is not None and not text(profile[field]):
            problems.append(f"profile.{field} boş olmayan kısa bir metin olmalı")
    if not texts(profile.get("resources"), 300):
        problems.append("profile.resources metin listesi olmalı")


def check_plan(plan, number: int, budget, problems: list[str]) -> None:
    where = f"plans[{number - 1}]"
    if not isinstance(plan, dict):
        problems.append(f"{where} bir nesne olmalı")
        return
    if type(plan.get("version")) is not int or plan["version"] != number:
        problems.append(f"{where}.version {number} olmalı. Eski planları silme, yenisini sona ekle")
    if not is_date(plan.get("date")):
        problems.append(f"{where}.date YYYY-MM-DD olmalı")
    if not text(plan.get("reason")):
        problems.append(f"{where}.reason plan değişikliğinin gerekçesini içermeli")
    focus = plan.get("focus")
    if not isinstance(focus, dict) or not text(focus.get("title"), 120) or not text(focus.get("summary")):
        problems.append(f"{where}.focus title ve summary içermeli")
    if plan.get("note") is not None and not text(plan["note"]):
        problems.append(f"{where}.note boş olmayan bir metin olmalı")
    if plan.get("estimate") is not None and not text(plan["estimate"]):
        problems.append(f"{where}.estimate boş olmayan bir metin olmalı")
    week = plan.get("week")
    if not isinstance(week, list) or len(week) != 7:
        problems.append(f"{where}.week tam yedi gün içermeli")
    else:
        total = 0
        for index, day in enumerate(week, 1):
            if not isinstance(day, dict) or not text(day.get("title"), 120) or not text(day.get("details")):
                problems.append(f"{where}.week {index}. gün title ve details içermeli")
                continue
            if not integer(day.get("minutes"), 0, 600):
                problems.append(f"{where}.week {index}. gün minutes 0–600 arası tam sayı olmalı")
            else:
                total += day["minutes"]
            if day.get("resource") is not None and not text(day["resource"], 300):
                problems.append(f"{where}.week {index}. gün resource boş olmayan bir metin olmalı")
        if type(budget) is int and total > budget:
            problems.append(f"{where}.week toplamı {total} dk, doğrulanan haftalık süre {budget} dk")
    periods = plan.get("periods") or []
    if not isinstance(periods, list):
        problems.append(f"{where}.periods bir liste olmalı")
        return
    for index, period in enumerate(periods, 1):
        if (not isinstance(period, dict) or not text(period.get("name"), 120) or not is_date(period.get("from"))
                or not is_date(period.get("to")) or period["from"] > period["to"]
                or not text(period.get("goal")) or not text(period.get("criterion"))):
            problems.append(f"{where}.periods {index}. dönem name, from, to, goal ve criterion içermeli")


def validate(record, username: str | None = None) -> list[str]:
    problems: list[str] = []
    if not isinstance(record, dict) or type(record.get("version")) is not int or record["version"] != 1:
        return ["Kayıt bir nesne olmalı ve version 1 olmalı"]
    if not isinstance(record.get("username"), str) or not PLAYER.fullmatch(record["username"]):
        problems.append("username geçerli bir Chess.com kullanıcı adı olmalı")
    elif username and record["username"].lower() != username.lower():
        problems.append("Kayıttaki kullanıcı adı kurulum dosyasındakiyle aynı olmalı")
    if "profile" not in record:
        problems.append("profile alanı eksik. Profil yoksa null yaz")
    profile = record.get("profile")
    if profile is not None:
        check_profile(profile, problems)
    ratings = record.get("ratings")
    if not isinstance(ratings, list):
        problems.append("ratings bir liste olmalı")
    else:
        for index, entry in enumerate(ratings, 1):
            if (not isinstance(entry, dict) or not is_date(entry.get("date")) or not one_of(entry.get("tempo"), TEMPOS)
                    or not integer(entry.get("rating"), 100, 4000)
                    or not one_of(entry.get("source"), {"chess.com-api", "kullanici"})):
                problems.append(f"ratings {index}. ölçüm date, tempo, rating ve source içermeli")
    plans = record.get("plans")
    if not isinstance(plans, list):
        problems.append("plans bir liste olmalı")
    else:
        budget = profile.get("weeklyMinutes") if isinstance(profile, dict) else None
        for number, plan in enumerate(plans, 1):
            # Only the current plan has to fit the confirmed budget; older ones are history.
            check_plan(plan, number, budget if number == len(plans) else None, problems)
        if plans and profile is None:
            problems.append("Plan yazmadan önce profile doldurulmalı")
    sessions = record.get("sessions")
    if not isinstance(sessions, list):
        problems.append("sessions bir liste olmalı")
    else:
        for index, session in enumerate(sessions, 1):
            if not isinstance(session, dict) or not is_date(session.get("date")) or not text(session.get("summary")):
                problems.append(f"sessions {index}. seans date ve summary içermeli")
                continue
            for field in ("done", "themes", "mistakes"):
                if not texts(session.get(field), 500):
                    problems.append(f"sessions {index}. seans {field} metin listesi olmalı")
    if record.get("nextStep") is not None and not text(record["nextStep"]):
        problems.append("nextStep boş olmayan bir metin veya null olmalı")
    return problems


def load_record(config: dict) -> tuple[Path, dict]:
    path = record_dir(config) / RECORD_NAME
    record = read_json(path, "Koçluk kaydı")
    problems = validate(record, config["username"])
    if problems:
        raise RecordError("Koçluk kaydı geçersiz:\n- " + "\n- ".join(problems))
    return path, record


def stage_of(record: dict) -> str:
    if record["profile"] is None:
        return "profil"
    return "devam" if record["plans"] else "plan"


def latest_rating(record: dict, tempo: str | None) -> dict | None:
    entries = [entry for entry in record["ratings"] if tempo is None or entry["tempo"] == tempo]
    return max(entries, key=lambda entry: entry["date"], default=None)


def coach_block(record: dict) -> dict:
    plan, profile = record["plans"][-1], record["profile"]
    block = {
        "planVersion": plan["version"], "planDate": plan["date"], "reason": plan["reason"],
        "tempo": profile["tempo"], "targetRating": profile.get("targetRating"),
        "weeklyMinutes": profile["weeklyMinutes"], "periods": plan.get("periods") or [],
    }
    for key, value in (("note", plan.get("note")), ("estimate", plan.get("estimate")),
                       ("nextStep", record.get("nextStep")), ("currentRating", latest_rating(record, profile["tempo"]))):
        if value:
            block[key] = value
    return block


def summary(record: dict) -> str:
    lines = [f"# Satranç koçu kaydı · {record['username']}", "",
             f"Bu not `{RECORD_NAME}` dosyasından üretilir. Değişikliği kayıt dosyasında yap.", ""]
    profile = record["profile"]
    lines.append("## Profil")
    if profile is None:
        lines.append("Profil soruları henüz yanıtlanmadı.")
    else:
        target = profile.get("targetRating")
        lines.append(f"- **Tempo ve hedef** {profile['tempo']}" + (f", hedef {target}" if target else ""))
        if profile.get("targetNote"):
            lines.append(f"- **Hedef notu** {profile['targetNote']}")
        lines.append(f"- **Doğrulanan süre** haftada {profile['weeklyMinutes']} dk ({profile['confirmedAt']})")
        for label, field in (("Zaman dağılımı", "schedule"), ("Geçmiş", "history"),
                             ("Önceki çalışma", "study"), ("Amaç", "purpose")):
            if profile.get(field):
                lines.append(f"- **{label}** {profile[field]}")
        if profile.get("resources"):
            lines.append("- **Kaynaklar** " + ", ".join(profile["resources"]))
    lines += ["", "## Puan ölçümleri"]
    if record["ratings"]:
        lines += ["| Tarih | Tempo | Puan | Kaynak |", "| --- | --- | --- | --- |"]
        lines += [f"| {e['date']} | {e['tempo']} | {e['rating']} | {e['source']} |"
                  for e in sorted(record["ratings"], key=lambda e: e["date"], reverse=True)]
    else:
        lines.append("Henüz ölçüm yok.")
    lines += ["", "## Güncel plan"]
    if record["plans"]:
        plan = record["plans"][-1]
        lines += [f"**Sürüm {plan['version']} · {plan['date']}** {plan['reason']}", "",
                  f"**{plan['focus']['title']}** {plan['focus']['summary']}", ""]
        if plan.get("note"):
            lines += [plan["note"], ""]
        for index, day in enumerate(plan["week"], 1):
            resource = f" Kaynak: {day['resource']}." if day.get("resource") else ""
            lines.append(f"{index}. **{day['title']}** ({day['minutes']} dk) {day['details']}{resource}")
        if plan.get("periods"):
            lines += ["", "### Dönemler"]
            lines += [f"- **{p['name']}** {p['from']} – {p['to']}. {p['goal']} Geçiş ölçütü: {p['criterion']}"
                      for p in plan["periods"]]
        if plan.get("estimate"):
            lines += ["", f"**Tahmin** {plan['estimate']}"]
    else:
        lines.append("Henüz plan yok.")
    if len(record["plans"]) > 1:
        lines += ["", "## Önceki planlar"]
        lines += [f"- Sürüm {p['version']} · {p['date']} · {p['focus']['title']}. {p['reason']}"
                  for p in reversed(record["plans"][:-1])]
    lines += ["", "## Seanslar"]
    if record["sessions"]:
        for session in sorted(record["sessions"], key=lambda s: s["date"], reverse=True):
            lines.append(f"- **{session['date']}** {session['summary']}")
            for label, field in (("Tamamlanan", "done"), ("Tema", "themes"), ("Tekrar eden hata", "mistakes")):
                if session.get(field):
                    lines.append(f"  - {label}: " + "; ".join(session[field]))
    else:
        lines.append("Henüz seans kaydı yok.")
    lines += ["", "## Sonraki adım", record.get("nextStep") or "Belirlenmedi.", ""]
    return "\n".join(lines)


def cmd_init(args) -> int:
    if not PLAYER.fullmatch(args.username):
        raise RecordError("--username geçerli bir Chess.com kullanıcı adı olmalı")
    if not text(args.record_dir, 500):
        raise RecordError("--record-dir boş olmayan bir klasör yolu olmalı")
    if args.config.exists():
        raise RecordError(f"Kurulum zaten var: {args.config}. Kayıt yerini değiştirmek için dosyayı elle düzenle.")
    config = {"username": args.username, "recordDir": args.record_dir}
    path = record_dir(config) / RECORD_NAME
    inside = path.resolve().is_relative_to(ROOT) and not path.resolve().is_relative_to(CONFIG.parent)
    if inside:
        print("Uyarı: kayıt klasörü repo içinde. satranc-kaydi.json ve satranc-ozeti.md Git dışında tutulur, "
              "yine de kişisel kayıt için .chess-coach/ ya da repo dışı bir klasör daha güvenli.", file=sys.stderr)
    if path.exists():
        problems = validate(read_json(path, "Koçluk kaydı"), args.username)
        if problems:
            raise RecordError("Seçilen klasörde başka veya bozuk bir kayıt var:\n- " + "\n- ".join(problems))
        print(f"Mevcut kayıt korunuyor: {path}")
    else:
        write_atomic(path, dump({
            "version": 1, "username": args.username, "createdAt": today(), "profile": None,
            "ratings": [], "plans": [], "sessions": [], "nextStep": None,
        }))
        print(f"Kayıt oluşturuldu: {path}")
    write_atomic(args.config, dump(config))
    print(f"Kurulum yazıldı: {args.config}")
    print("Çalıştırmak için yeni bir oturum aç ve asistana Chess yaz.")
    return 0


def cmd_status(args) -> int:
    if not args.config.exists():
        info = {"stage": "kurulum-yok", "todo": STAGES["kurulum-yok"]}
    else:
        config = load_config(args.config)
        path, record = load_record(config)
        stage = stage_of(record)
        tempo = record["profile"]["tempo"] if record["profile"] else None
        info = {
            "stage": stage, "todo": STAGES[stage], "username": record["username"], "record": str(path),
            "profile": record["profile"], "latestRating": latest_rating(record, tempo),
            "plan": record["plans"][-1] if record["plans"] else None,
            "lastSession": max(record["sessions"], key=lambda s: s["date"], default=None),
            "nextStep": record.get("nextStep"),
        }
    if args.json:
        print(dump(info), end="")
        return 0
    print(f"Aşama: {info['stage']}\n{info['todo']}")
    if info["stage"] == "kurulum-yok":
        return 0
    print(f"Kullanıcı: {info['username']}\nKayıt: {info['record']}")
    if info["latestRating"]:
        rating = info["latestRating"]
        print(f"Son puan: {rating['tempo']} {rating['rating']} ({rating['date']}, {rating['source']})")
    if info["profile"]:
        profile = info["profile"]
        print(f"Hedef: {profile['tempo']} {profile.get('targetRating') or 'belirlenmedi'} · haftada {profile['weeklyMinutes']} dk")
    if info["plan"]:
        plan = info["plan"]
        print(f"Plan: sürüm {plan['version']} · {plan['date']} · {plan['focus']['title']}")
    if info["lastSession"]:
        print(f"Son seans: {info['lastSession']['date']} · {info['lastSession']['summary']}")
    print(f"Sonraki adım: {info['nextStep'] or 'belirlenmedi'}")
    return 0


def fetch_stats(username: str) -> dict:
    request = urllib.request.Request(API.format(username.lower()), headers={"User-Agent": "chess-coach-ai"})
    try:
        with urllib.request.urlopen(request, timeout=25) as response:
            stats = json.loads(response.read(1_000_000).decode("utf-8"))
    except (OSError, http.client.HTTPException, ValueError) as error:
        raise RecordError(f"Chess.com puanı alınamadı ({error}). Puanı kullanıcıya sor ve --manual ile kaydet.") from None
    if not isinstance(stats, dict):
        raise RecordError("Chess.com beklenmeyen bir yanıt verdi. Puanı kullanıcıya sor ve --manual ile kaydet.")
    return stats


def cmd_rating(args) -> int:
    config = load_config(args.config)
    path, record = load_record(config)
    if args.manual is not None:
        if not args.tempo or not integer(args.manual, 100, 4000):
            raise RecordError("--manual için --tempo ve 100–4000 arası bir puan gerekli")
        found = [{"date": today(), "tempo": args.tempo, "rating": args.manual, "source": "kullanici"}]
    else:
        stats = fetch_stats(config["username"])
        found = []
        for tempo, key in TEMPOS.items():
            last = stats.get(key, {}).get("last", {}) if isinstance(stats.get(key), dict) else {}
            if (args.tempo in (None, tempo) and isinstance(last, dict)
                    and integer(last.get("rating"), 100, 4000) and type(last.get("date")) is int):
                try:
                    measured = datetime.fromtimestamp(last["date"], timezone.utc).date().isoformat()
                except (ValueError, OverflowError, OSError):
                    continue
                found.append({"date": measured, "tempo": tempo, "rating": last["rating"], "source": "chess.com-api"})
        if not found:
            raise RecordError("Chess.com bu tempo için puan döndürmedi. Puanı kullanıcıya sor ve --manual ile kaydet.")
    added = changed = 0
    for entry in found:
        same = [old for old in record["ratings"] if (old["date"], old["tempo"]) == (entry["date"], entry["tempo"])]
        if not same:
            record["ratings"].append(entry)
            added += 1
        elif same[0] != entry:
            same[0].update(entry)
            changed += 1
        label = "ölçüm tarihi" if entry["source"] == "kullanici" else "son puanlı maç"
        print(f"{entry['tempo']} {entry['rating']} · {label} {entry['date']} · {entry['source']}")
    write_atomic(path, dump(record))
    print(f"{added} yeni ölçüm kaydedildi, {changed} ölçüm güncellendi." if added or changed
          else "Ölçümler zaten kayıtlıydı.")
    return 0


def cmd_apply(args) -> int:
    config = load_config(args.config)
    path, record = load_record(config)
    write_atomic(path.with_name(SUMMARY_NAME), summary(record))
    print(f"Özet yazıldı: {path.with_name(SUMMARY_NAME)}")
    if not record["plans"]:
        print("Henüz plan yok, arayüz raporu değiştirilmedi.")
        return 0
    if not args.data.exists():
        print(f"Arayüz raporu yok ({args.data}). Plan, rapor yenilendikten sonra `apply` ile eklenir.")
        return 0
    report = read_json(args.data, "Arayüz raporu")
    if not isinstance(report, dict) or str(report.get("username", "")).lower() != record["username"].lower():
        raise RecordError("Arayüz raporu başka bir kullanıcıya ait. Plan yazılmadı.")
    plan = record["plans"][-1]
    report["focus"] = plan["focus"]
    report["plan"] = [{key: day[key] for key in ("title", "details", "minutes", "resource") if day.get(key) is not None}
                      for day in plan["week"]]
    block = coach_block(record)
    old = report.get("coach")
    same = isinstance(old, dict) and {key: value for key, value in old.items() if key != "updatedAt"} == block
    # Keep the timestamp when nothing changed so an open GUI does not reload the report.
    block["updatedAt"] = old["updatedAt"] if same and isinstance(old.get("updatedAt"), str) else \
        datetime.now(timezone.utc).isoformat(timespec="seconds")
    report["coach"] = block
    try:
        content = json.dumps(report, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n"
    except ValueError:
        raise RecordError("Arayüz raporunda geçersiz sayı var (NaN veya Infinity). Raporu yenile, plan yazılmadı.") from None
    write_atomic(args.data, content)
    print(f"Plan sürüm {plan['version']} arayüz raporuna yazıldı: {args.data}")
    return 0


def cmd_check(args) -> int:
    if args.file:
        problems = validate(read_json(args.file, "Koçluk kaydı"))
        if problems:
            raise RecordError("Koçluk kaydı geçersiz:\n- " + "\n- ".join(problems))
    else:
        load_record(load_config(args.config))
    print("Kayıt geçerli.")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Yerel satranç koçluğu kaydını yönetir.")
    parser.add_argument("--config", type=Path, default=CONFIG, help="Varsayılan .chess-coach/config.json")
    commands = parser.add_subparsers(dest="command", required=True)
    init = commands.add_parser("init", help="Kurulum dosyasını ve boş kaydı oluştur")
    init.add_argument("--username", required=True)
    init.add_argument("--record-dir", default=".chess-coach/kayit",
                      help="Kaydın tutulacağı klasör. Kullanıcının seçtiği yerel klasör veya vault alanı.")
    init.set_defaults(run=cmd_init)
    status = commands.add_parser("status", help="Aşamayı, son seansı ve sonraki adımı göster")
    status.add_argument("--json", action="store_true")
    status.set_defaults(run=cmd_status)
    rating = commands.add_parser("rating", help="Güncel puanı Chess.com'dan al ve tarihle kaydet")
    rating.add_argument("--tempo", choices=sorted(TEMPOS))
    rating.add_argument("--manual", type=int, metavar="PUAN", help="API yanıt vermezse kullanıcının söylediği puan")
    rating.set_defaults(run=cmd_rating)
    apply = commands.add_parser("apply", help="Kaydı doğrula, özeti yaz ve güncel planı arayüz raporuna ekle")
    apply.add_argument("--data", type=Path, default=ROOT / "dist" / "data.json")
    apply.set_defaults(run=cmd_apply)
    check = commands.add_parser("check", help="Kaydı yalnızca doğrula")
    check.add_argument("--file", type=Path, help="Kurulum yerine doğrudan bir kayıt dosyası")
    check.set_defaults(run=cmd_check)
    # A piped Windows console defaults to a legacy code page that cannot print these messages.
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")
    args = parser.parse_args()
    try:
        return args.run(args)
    except RecordError as error:
        print(error, file=sys.stderr)
        return 1
    except OSError as error:
        print(f"Dosya işlemi başarısız. {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
