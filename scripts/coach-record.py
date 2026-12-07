#!/usr/bin/env python3
"""Keep the local coaching record (profile, ratings, plans, sessions) and publish it to the GUI.

Only the standard library is used, so the `Chess` skill can run this before the
analysis environment exists.
"""

from __future__ import annotations

import argparse
import http.client
from datetime import date, datetime, timedelta, timezone
import json
from pathlib import Path
import sys
import urllib.error
import urllib.request

# `python -I` and importlib loaders do not put this folder on sys.path.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from coach_lib import (  # noqa: F401  (re-exported for callers that load this script as a module)
    CHAT_PRESETS, CONFIG, PLAYER, RESULTS_NAME, ROOT, TRAINING_NAME, RecordError, chat_problems, count_types,
    due_count, dump, integer, is_date, load_config, load_training, one_of, read_events, read_json, record_dir,
    report_game_ids, results_summary, text, texts, today, write_atomic,
)

RECORD_NAME = "satranc-kaydi.json"
SUMMARY_NAME = "satranc-ozeti.md"
TEMPOS = {"rapid": "chess_rapid", "blitz": "chess_blitz", "bullet": "chess_bullet", "daily": "chess_daily"}
API = "https://api.chess.com/pub/player/{}/stats"
STAGES = {
    "kurulum-yok": "Kurulum yapılmamış. docs/asistan-promptu.md adımlarını izle.",
    "profil": "Profil soruları bekliyor. Dört soru grubunu sor, puanı al, süreyi doğrulat.",
    "plan": "Profil hazır, plan yok. İlk planı yaz ve `apply` çalıştır.",
    "devam": "Kaldığın yerden devam et. Son seansı ve sonraki adımı göster.",
}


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


def practice_state(config: dict, on: date | None = None) -> dict:
    """Training set and results log next to the record; problems are reported, not raised."""
    on = on or date.today()
    folder = record_dir(config)
    info = {"training": None, "trainingError": None, "events": [], "set": None,
            "reportGames": report_game_ids(ROOT / "dist" / "data.json")}
    try:
        info["set"] = load_training(folder, config["username"])
    except RecordError as error:
        lines = str(error).splitlines()
        info["trainingError"] = " ".join(lines[:2]) + (f" (+{len(lines) - 2} sorun)" if len(lines) > 2 else "")
    if info["set"]:
        info["training"] = {"title": info["set"]["title"], "items": len(info["set"]["items"])}
    info["events"] = read_events(folder / RESULTS_NAME)
    info["due"] = due_count(info["events"], on, info["set"], info["trainingError"] is None, info["reportGames"])
    return info


def practice_lines(practice: dict | None, on: date) -> list[str]:
    lines = ["## Antrenman"]
    if practice is None:
        return lines + ["Antrenman bilgisi yok."]
    if practice["trainingError"]:
        lines.append(f"Set okunamadı: {practice['trainingError']}")
    elif practice["training"]:
        lines.append(f"- **Set** {practice['training']['title']} ({practice['training']['items']} öğe)")
    else:
        lines.append("- **Set** henüz yok")
    valid = practice["trainingError"] is None
    week = results_summary(practice["events"], practice["set"], on, on - timedelta(days=6), valid, practice["reportGames"])["totals"]
    lines.append(f"- **Son 7 gün** {week['solved']} çözüldü, {week['failed']} çözülemedi")
    lines.append(f"- **Bugün tekrar** {practice['due']} öğe")
    notes = results_summary(practice["events"], practice["set"], on, set_valid=valid, report_games=practice["reportGames"])["notes"][:5]
    if notes:
        lines.append("- **Son notlar**")
        lines += [f"  - {n['date']} · {n['title'] or n['itemId']} · {n['reason']}: {n['text']}" for n in notes]
    return lines


def summary(record: dict, practice: dict | None = None, on: date | None = None) -> str:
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
    lines += [""] + practice_lines(practice, on or date.today())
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
        practice = practice_state(config)
        info["training"] = practice["training"]
        info["trainingError"] = practice["trainingError"]
        info["results"] = {"events": len(practice["events"]), "due": practice["due"]}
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
    if info["trainingError"]:
        print(f"Antrenman seti: geçersiz · {info['trainingError']}")
    elif info["training"]:
        print(f"Antrenman seti: {info['training']['title']} · {info['training']['items']} öğe")
    else:
        print("Antrenman seti: yok")
    print(f"Sonuçlar: {info['results']['events']} olay · bugün tekrar edilecek {info['results']['due']} öğe")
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
    write_atomic(path.with_name(SUMMARY_NAME), summary(record, practice_state(config)))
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


TYPE_LABELS = {"puzzle": "bulmaca", "lesson": "açılış dersi", "sparring": "analiz maçı"}
REASONS = {"mistake": "hatadan sonra", "review-failed": "tekrar çözülemedi", "free": "serbest"}
OUTCOMES = {"win": "kazandı", "loss": "kaybetti", "draw": "berabere", "abandoned": "yarıda bıraktı"}


def cmd_training(args) -> int:
    if args.file:
        training = load_training(args.file.parent, None, args.file)
        if training is None:
            raise RecordError(f"Antrenman seti bulunamadı: {args.file}")
        where = args.file
    else:
        config = load_config(args.config)
        where = record_dir(config) / TRAINING_NAME
        training = load_training(where.parent, config["username"])
        if training is None:
            print(f"Antrenman seti yok: {where}")
            return 0
    counts = count_types(training)
    print(f"Antrenman seti geçerli: {where}")
    print(f"{training['title']} · {len(training['items'])} öğe")
    for kind, label in TYPE_LABELS.items():
        print(f"- {label}: {counts[kind]}")
    return 0


def parse_day(value: str | None, flag: str) -> date | None:
    if value is None:
        return None
    if not is_date(value):
        raise RecordError(f"{flag} YYYY-MM-DD biçiminde olmalı")
    return date.fromisoformat(value)


def cmd_results(args) -> int:
    on = parse_day(args.today, "--today") or date.today()
    since = parse_day(args.since, "--since")
    config = load_config(args.config)
    practice = practice_state(config, on)
    report = results_summary(practice["events"], practice["set"], on, since, practice["trainingError"] is None,
                             practice["reportGames"])
    report["trainingError"] = practice["trainingError"]
    if args.json:
        print(dump(report), end="")
        return 0

    def name(entry: dict) -> str:
        return f"{entry['title']} ({entry['itemId']})" if entry.get("title") else entry["itemId"]

    totals = report["totals"]
    print(f"Sonuçlar · {report['today']}" + (f" · {report['since']} sonrası" if since else ""))
    if practice["trainingError"]:
        print(f"Antrenman seti geçersiz: {practice['trainingError']}")
    elif report["training"]:
        print(f"Set: {report['training']['title']} · {report['training']['items']} öğe")
    else:
        print("Set: yok")
    print(f"Toplam: {totals['events']} olay, {totals['attempts']} deneme, {totals['solved']} çözüldü, "
          f"{totals['failed']} çözülemedi, {totals['notes']} not, {totals['games']} maç")
    print("\nModa göre:")
    for mode, counts in report["byMode"].items():
        print(f"- {TYPE_LABELS[mode]}: {counts['solved']} çözüldü, {counts['failed']} çözülemedi")
    if report["byTheme"]:
        print("\nTemaya göre:")
        for theme, counts in report["byTheme"].items():
            print(f"- {theme}: {counts['solved']} çözüldü, {counts['failed']} çözülemedi")
    print(f"\nBugün tekrar edilecek: {len(report['due'])}")
    if report["dueRemoved"]:
        print(f"Setten çıkmış ama vadesi gelmiş (sayıya girmez, sete geri eklenebilir): {len(report['dueRemoved'])}")
    for entry in report["due"] + report["dueRemoved"]:
        last = "çözüldü" if entry["lastSolved"] else "çözülemedi"
        removed = " · setten çıkmış" if entry in report["dueRemoved"] else ""
        print(f"- {name(entry)} · vade {entry['dueDate']} · son {entry['lastDate']} {last}{removed}")
    if report["mostFailed"]:
        print("\nEn çok çözülemeyenler:")
        for entry in report["mostFailed"]:
            print(f"- {name(entry)} · {entry['failed']} kez çözülemedi, {entry['solved']} kez çözüldü")
    print(f"\nNotlar ({len(report['notes'])}, yeniden eskiye):")
    for note in report["notes"]:
        print(f"- {note['date']} · {name(note)} · {REASONS[note['reason']]}: {note['text']}")
    if report["games"]:
        print("\nAnaliz maçları:")
        for game in report["games"]:
            rating = f", rakip {game['rating']}" if game["rating"] else ""
            model = {"human": ", insan gibi", "planted": ", bilerek hata"}.get(game.get("opponent"), "")
            mistakes = "rakibin hatası" if game.get("opponent") == "human" else "kurulan hata"
            print(f"- {game['date']} · {name(game)} · {game['color']}{rating}{model} · {OUTCOMES[game['outcome']]}, "
                  f"{game['moves']} hamle · {mistakes} {game['planted']}: {game['punished']} cezalandırıldı, "
                  f"{game['missed']} kaçırıldı · kendi hatan {len(game['userMistakes'])}")
            for mistake in game["userMistakes"][:10]:
                loss = f", kayıp {mistake['loss']}" if mistake.get("loss") is not None else ""
                print(f"  - {mistake['ply']}. yarım hamle: {mistake['played']}, en iyi {mistake.get('best') or '?'}{loss}")
    return 0


def cmd_chat(args) -> int:
    # Chat fields are not checked on load: this command is the documented way to repair them.
    config = load_config(args.config, chat=False)
    chosen = sum(bool(option) for option in (args.preset, args.off, args.command))
    if chosen > 1 or (chosen == 0 and args.timeout is None):
        raise RecordError("Tam olarak birini seç: --preset claude|codex, --off ya da --command KOMUT ...")
    for field, problem in chat_problems(config).items():
        print(f"Geçersiz ayar kaldırıldı: {problem}", file=sys.stderr)
        config.pop(field)
    if args.timeout is not None:
        if not 5 <= args.timeout <= 300:
            raise RecordError("--timeout 5–300 saniye olmalı")
        config["chatTimeout"] = args.timeout
    if args.off:
        config.pop("chatCommand", None)
    elif args.preset or args.command:
        command = list(CHAT_PRESETS[args.preset]) if args.preset else args.command
        if not all(text(part, 1000) for part in command):
            raise RecordError("--command boş olmayan bir komut ve argümanlar almalı")
        config["chatCommand"] = command
    write_atomic(args.config, dump(config))
    if config.get("chatCommand"):
        print("Sohbet komutu: " + " ".join(config["chatCommand"]))
        print("Not: hazır ayarlar varsayılandır. Bu bilgisayarda bir kez dene: yerel sunucuyu başlat ve tahtanın "
              "yanından kısa bir soru sor. Komut bulunamazsa ya da giriş isterse --command ile tam yolu ver.")
    else:
        print("Sohbet kapalı.")
    if config.get("chatTimeout"):
        print(f"Zaman aşımı: {config['chatTimeout']} sn")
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
    training = commands.add_parser("training", help="Antrenman setini (antrenman.json) doğrula ve say")
    training.add_argument("action", nargs="?", choices=["check"], default="check")
    training.add_argument("--file", type=Path, help="Kurulum yerine doğrudan bir antrenman seti dosyası")
    training.set_defaults(run=cmd_training)
    results = commands.add_parser("results", help="Sonuç günlüğünü (sonuclar.jsonl) özetle")
    results.add_argument("--json", action="store_true")
    results.add_argument("--since", metavar="YYYY-MM-DD", help="Bu tarihten itibaren olaylar")
    results.add_argument("--today", metavar="YYYY-MM-DD", help=argparse.SUPPRESS)
    results.set_defaults(run=cmd_results)
    chat = commands.add_parser("chat", help="Tahtanın yanındaki sohbet komutunu ayarla")
    chat.add_argument("--preset", choices=sorted(CHAT_PRESETS))
    chat.add_argument("--off", action="store_true", help="Sohbeti kapat")
    chat.add_argument("--timeout", type=int, metavar="SN", help="Cevap için en çok bekleme, 5–300 sn")
    chat.add_argument("--command", nargs=argparse.REMAINDER, help="Komut ve argümanları, en sonda yaz")
    chat.set_defaults(run=cmd_chat)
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
