#!/usr/bin/env python3
"""Serve dist/ on 127.0.0.1 and the training API (state, results log, board-side chat).

Only the standard library is used. See docs/antrenman-formati.md for the contract.
"""

from __future__ import annotations

import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import shutil
import signal
import socket
import subprocess
import sys
import threading
import webbrowser
from urllib.parse import unquote, urlsplit

# `python -I` does not put this folder on sys.path.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from coach_lib import (  # noqa: E402
    CONFIG, RESULTS_NAME, ROOT, TRAINING_NAME, EventError, RecordError, load_config, load_training, read_events,
    append_events, chat_timeout, record_dir, validate_event,
)

MAX_BODY = 256 * 1024
MAX_EVENTS = 200
MAX_CONTEXT = 20 * 1024
MAX_MESSAGE = 2000
MAX_HISTORY = 12
MAX_ANSWER = 4000
SKILL = Path(".agents") / "skills" / "chess-sohbet" / "SKILL.md"
NOT_SETUP = ("Kurulum yapılmamış. Önce `python scripts/coach-record.py init --username KULLANICI_ADI` "
             "çalıştır ya da asistana Chess yaz.")
ERRORS = {
    400: "İstek geçersiz.", 403: "Bu istek yalnızca bu bilgisayardaki sayfadan kabul edilir.",
    404: "Bulunamadı.", 405: "Bu yöntem desteklenmiyor.", 411: "İstek gövdesinin uzunluğu belirtilmeli.",
    413: "İstek gövdesi çok büyük.", 415: "İstek gövdesi application/json olmalı.",
    501: "Bu yöntem desteklenmiyor.",
}


class App:
    """Paths and locks shared by all request threads; config is re-read on every request."""

    def __init__(self, config: Path, dist: Path, root: Path):
        self.config, self.dist, self.root = config, dist, root
        self.log_lock = threading.Lock()
        self.chat_lock = threading.Lock()
        self.port = 0
        self.quiet = False

    def setup(self) -> tuple[dict | None, str | None]:
        if not self.config.exists():
            return None, None
        try:
            config = load_config(self.config)
            record_dir(config, self.root)
            return config, None
        except RecordError as error:
            return None, " ".join(line.strip() for line in str(error).splitlines())
        except OSError as error:
            return None, f"Kurulum dosyası okunamadı ({error})"

    def chat_info(self, config: dict | None) -> dict:
        command = (config or {}).get("chatCommand")
        if not command:
            return {"enabled": False, "label": None}
        label = re.split(r"[\\/]", command[0])[-1]
        label = re.sub(r"\.(exe|cmd|bat|com)$", "", label, flags=re.IGNORECASE) or None
        return {"enabled": True, "label": label}

    def state(self) -> dict:
        config, problem = self.setup()
        state = {"ok": True, "username": None, "training": None, "events": [], "chat": self.chat_info(config)}
        if problem:
            state["setupError"] = problem
        if config is None:
            # Without any setup there is no record folder: the page keeps results in the
            # browser (local mode) instead of queueing events the server cannot store.
            if not problem:
                state["ok"] = False
                state["setupError"] = NOT_SETUP
            return state
        state["username"] = config["username"]
        folder = record_dir(config, self.root)
        try:
            state["training"] = load_training(folder, config["username"])
        except RecordError as error:
            lines = str(error).splitlines()
            state["trainingError"] = (lines[1].lstrip("- ") if len(lines) > 1 else lines[0]) + \
                (f" (+{len(lines) - 2} sorun daha)" if len(lines) > 2 else "")
        except OSError as error:
            state["trainingError"] = f"{TRAINING_NAME} okunamadı ({error})"
        # Keep ok:true on a locked or unreadable log so the page stays in server mode and shows the error.
        try:
            with self.log_lock:
                state["events"] = read_events(folder / RESULTS_NAME)
        except OSError as error:
            state["eventsError"] = f"{RESULTS_NAME} okunamadı ({error})"
        return state

    def save_events(self, body) -> tuple[int, dict]:
        config, problem = self.setup()
        if config is None:
            return 503, {"ok": False, "error": problem or NOT_SETUP}
        events = body if isinstance(body, list) else [body]
        if not events or len(events) > MAX_EVENTS:
            return 400, {"ok": False, "error": f"Tek istekte 1–{MAX_EVENTS} olay gönderilebilir."}
        try:
            clean = [validate_event(event, f"{index}. olay") for index, event in enumerate(events, 1)]
        except EventError as error:
            return 400, {"ok": False, "error": f"Olay geçersiz, hiçbiri kaydedilmedi. {error}"}
        path = record_dir(config, self.root) / RESULTS_NAME
        try:
            with self.log_lock:
                saved = append_events(path, clean)
        except OSError as error:
            return 503, {"ok": False, "error": f"{RESULTS_NAME} yazılamadı, sonuçlar bekletiliyor ({error})"}
        return 200, {"ok": True, "saved": saved, "skipped": len(clean) - saved}

    def chat(self, body) -> tuple[int, dict]:
        config, problem = self.setup()
        command = (config or {}).get("chatCommand")
        if not command:
            return 503, {"ok": False, "error": problem or (
                "Sohbet kapalı. Açmak için `python scripts/coach-record.py chat --preset claude` çalıştır."
                if config else NOT_SETUP)}
        request, error = chat_request(body)
        if error:
            return 400, {"ok": False, "error": error}
        if not self.chat_lock.acquire(blocking=False):
            return 429, {"ok": False, "error": "Önceki cevap bekleniyor, biraz sonra yeniden dene."}
        try:
            timeout = chat_timeout(config)
            return run_chat(command, self.root, chat_input(self.root, request), timeout)
        finally:
            self.chat_lock.release()


def chat_request(body) -> tuple[dict | None, str | None]:
    if not isinstance(body, dict):
        return None, "Sohbet isteği bir JSON nesnesi olmalı."
    message = body.get("message")
    if not isinstance(message, str) or not message.strip() or len(message) > MAX_MESSAGE:
        return None, f"Mesaj boş olmamalı ve en çok {MAX_MESSAGE} karakter olmalı."
    context = body.get("context")
    if context is not None and not isinstance(context, dict):
        return None, "context bir JSON nesnesi olmalı."
    if len(json.dumps(context, ensure_ascii=False)) > MAX_CONTEXT:
        return None, "Konum bilgisi (context) çok büyük."
    history = body.get("history") or []
    if not isinstance(history, list):
        return None, "history bir liste olmalı."
    history = history[-MAX_HISTORY:]
    for entry in history:
        if (not isinstance(entry, dict) or entry.get("role") not in ("user", "coach")
                or not isinstance(entry.get("text"), str) or len(entry["text"]) > MAX_ANSWER):
            return None, "history öğeleri {role: user|coach, text} biçiminde olmalı."
    history = [{"role": entry["role"], "text": entry["text"]} for entry in history]
    return {"message": message, "context": context or {}, "history": history}, None


def chat_input(root: Path, request: dict) -> bytes:
    payload = json.dumps(request, ensure_ascii=False)
    try:
        skill = (root / SKILL).read_text(encoding="utf-8-sig")
    except OSError:
        return (payload + "\n").encode("utf-8")
    skill = skill.replace("\r\n", "\n")
    if skill.startswith("---\n"):
        end = skill.find("\n---", 4)
        if end != -1:
            skill = skill[skill.find("\n", end + 1) + 1:] if skill.find("\n", end + 1) != -1 else ""
    return (skill.strip() + "\n\n" + payload + "\n").encode("utf-8")


def resolve_command(command: list[str], root: Path) -> list[str] | None:
    program = command[0]
    if re.search(r"[\\/]", program):
        path = Path(program) if Path(program).is_absolute() else root / program
        return [str(path), *command[1:]] if path.is_file() else None
    # shutil.which honours PATHEXT on Windows, so `claude` finds the npm `claude.cmd` shim.
    found = shutil.which(program)
    return [found, *command[1:]] if found else None


def kill_tree(process: subprocess.Popen) -> None:
    try:
        if os.name == "nt":
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(process.pid)], capture_output=True, timeout=10,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        else:
            os.killpg(process.pid, signal.SIGKILL)
    except (OSError, subprocess.SubprocessError):
        pass
    try:
        process.kill()
    except OSError:
        pass


def run_chat(command: list[str], root: Path, data: bytes, timeout: float) -> tuple[int, dict]:
    resolved = resolve_command(command, root)
    if resolved is None:
        return 502, {"ok": False, "error": f"Sohbet komutu bulunamadı: {command[0]}. Kurulu mu, PATH üzerinde mi?"}
    options = {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0)} if os.name == "nt" \
        else {"start_new_session": True}
    try:
        process = subprocess.Popen(resolved, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                   cwd=root, shell=False, **options)
    except OSError as error:
        return 502, {"ok": False, "error": f"Sohbet komutu başlatılamadı ({error.strerror or error})."}
    try:
        out, err = process.communicate(data, timeout=timeout)
    except subprocess.TimeoutExpired:
        # Kill the whole tree: a .cmd shim or CLI may leave children holding the pipes open.
        kill_tree(process)
        try:
            process.communicate(timeout=5)
        except (subprocess.TimeoutExpired, OSError, ValueError):
            pass
        return 502, {"ok": False, "error": f"Sohbet komutu {int(timeout)} saniyede cevap vermedi."}
    except OSError as error:
        kill_tree(process)
        return 502, {"ok": False, "error": f"Sohbet komutuyla iletişim kurulamadı ({error})."}
    answer = out.decode("utf-8", errors="replace").replace("\r\n", "\n").strip()
    if process.returncode != 0:
        detail = err.decode("utf-8", errors="replace").strip()[-300:]
        return 502, {"ok": False, "error": f"Sohbet komutu hata verdi (çıkış kodu {process.returncode})."
                     + (f" Ayrıntı: {detail}" if detail else "")}
    if not answer:
        return 502, {"ok": False, "error": "Sohbet komutu boş cevap verdi."}
    return 200, {"ok": True, "text": answer[:MAX_ANSWER]}


class Handler(SimpleHTTPRequestHandler):
    server_version = "ChessCoach"
    sys_version = ""
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".mjs": "text/javascript",
                      ".js": "text/javascript", ".wasm": "application/wasm", ".json": "application/json",
                      ".css": "text/css", ".svg": "image/svg+xml", ".html": "text/html"}

    def __init__(self, *args, app: App, **kwargs):
        self.app = app
        super().__init__(*args, directory=str(app.dist), **kwargs)

    # --- plumbing -----------------------------------------------------------
    def log_message(self, format, *args):
        pass

    def route(self) -> str:
        return urlsplit(self.path).path

    def end_headers(self):
        path = self.route() if hasattr(self, "path") else ""
        if path.startswith("/api/") or path.endswith(".json"):
            self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if getattr(self, "command", None) != "HEAD":
            self.wfile.write(body)
        if not self.app.quiet and hasattr(self, "path") and self.route().startswith("/api/"):
            sys.stderr.write(f"{self.command} {self.route()} {status}\n")

    def send_error(self, code, message=None, explain=None):
        try:
            self.close_connection = True
            self.send_json(int(code), {"ok": False, "error": ERRORS.get(int(code), "İstek işlenemedi.")})
        except OSError:
            pass

    def host_ok(self) -> bool:
        host = (self.headers.get("Host") or "").strip().lower()
        port = str(self.app.port)
        return host in {f"127.0.0.1:{port}", f"localhost:{port}", "127.0.0.1", "localhost"}

    def guarded(self, action) -> None:
        if not self.host_ok():
            self.send_error(403)
            return
        try:
            action()
        except (ConnectionError, BrokenPipeError):
            pass
        except Exception as error:  # never leak a traceback or an empty 500
            sys.stderr.write(f"Sunucu hatası: {type(error).__name__}: {error}\n")
            try:
                self.send_json(500, {"ok": False, "error": "Sunucuda beklenmeyen bir hata oldu."})
            except OSError:
                pass

    # --- static -------------------------------------------------------------
    def translate_path(self, path):
        result = Path(super().translate_path(path))
        try:
            inside = result.resolve().is_relative_to(self.app.dist.resolve())
        except (OSError, RuntimeError, ValueError):
            inside = False
        return str(result) if inside else str(self.app.dist / "__yok__" / "__yok__")

    def list_directory(self, path):
        self.send_error(404)
        return None

    def static(self, head: bool) -> None:
        path = self.route()
        if "\0" in unquote(path) or any(part.startswith(".") for part in unquote(path).split("/") if part):
            self.send_error(404)
            return
        if path.startswith("/api/"):
            self.api_get()
            return
        (super().do_HEAD if head else super().do_GET)()

    def do_GET(self):
        self.guarded(lambda: self.static(False))

    def do_HEAD(self):
        self.guarded(lambda: self.static(True))

    # --- API ----------------------------------------------------------------
    def api_get(self) -> None:
        if self.route() == "/api/state":
            self.send_json(200, self.app.state())
        elif self.route() in ("/api/events", "/api/chat"):
            self.send_error(405)
        else:
            self.send_error(404)

    def read_body(self):
        """Return (body, None) or (None, (status, message))."""
        if self.headers.get("Transfer-Encoding"):
            return None, (411, ERRORS[411])
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            return None, (411, ERRORS[411])
        if length < 0:
            return None, (400, ERRORS[400])
        origin = self.headers.get("Origin")
        port = self.app.port
        kind = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        problem = None
        if origin is not None and origin.lower() not in (f"http://127.0.0.1:{port}", f"http://localhost:{port}"):
            problem = (403, ERRORS[403])
        elif kind != "application/json":
            problem = (415, ERRORS[415])
        elif length > MAX_BODY:
            problem = (413, f"İstek gövdesi en çok {MAX_BODY // 1024} KB olabilir.")
        if problem:
            # Drain a moderately sized body so the client reads the answer instead of a connection reset.
            if length <= 4 * MAX_BODY:
                self.rfile.read(length)
            return None, problem
        raw = self.rfile.read(length)
        try:
            return json.loads(raw.decode("utf-8")), None
        except (UnicodeDecodeError, ValueError, RecursionError):
            return None, (400, "İstek gövdesi geçerli UTF-8 JSON değil.")

    def api_post(self) -> None:
        route = self.route()
        if route not in ("/api/events", "/api/chat"):
            self.send_error(405 if route == "/api/state" else 404)
            return
        body, problem = self.read_body()
        if problem:
            self.close_connection = True
            self.send_json(problem[0], {"ok": False, "error": problem[1]})
            return
        status, payload = (self.app.save_events if route == "/api/events" else self.app.chat)(body)
        self.send_json(status, payload)

    def do_POST(self):
        self.guarded(self.api_post)

    def refuse(self):
        self.guarded(lambda: self.send_error(405))

    do_PUT = do_DELETE = do_PATCH = do_OPTIONS = refuse


class Server(ThreadingHTTPServer):
    daemon_threads = True
    # On Windows SO_REUSEADDR lets a second server steal a busy port; ask for exclusive use instead.
    allow_reuse_address = os.name != "nt"

    def server_bind(self):
        if os.name == "nt" and hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def create_server(port: int = 8765, config: Path = CONFIG, dist: Path | None = None, root: Path = ROOT) -> Server:
    app = App(Path(config), Path(dist) if dist else Path(root) / "dist", Path(root))
    server = Server(("127.0.0.1", port), partial(Handler, app=app))
    app.port = server.server_address[1]
    server.app = app
    return server


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description="Satranç koçu arayüzünü ve antrenman uçlarını yerelde sunar.")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--open", action="store_true", help="Tarayıcıda aç")
    parser.add_argument("--config", type=Path, default=CONFIG, help="Varsayılan .chess-coach/config.json")
    parser.add_argument("--dist", type=Path, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        print("--port 1–65535 arası olmalı.", file=sys.stderr)
        return 1
    try:
        server = create_server(args.port, args.config, args.dist)
    except OSError as error:
        print(f"{args.port} kapısı kullanılamıyor ({error.strerror or error}). Sunucu zaten açık olabilir; "
              f"tarayıcıda http://127.0.0.1:{args.port} adresini dene ya da --port ile başka bir kapı seç.",
              file=sys.stderr)
        return 1
    app = server.app
    address = f"http://127.0.0.1:{app.port}/"
    print(f"Satranç koçu: {address}")
    if not app.dist.is_dir():
        print(f"Uyarı: arayüz klasörü yok: {app.dist}")
    config, problem = app.setup()
    if config:
        print(f"Kayıt: {record_dir(config, app.root)} · kullanıcı {config['username']}")
        chat = app.chat_info(config)
        print(f"Sohbet: açık ({chat['label']})" if chat["enabled"] else
              "Sohbet: kapalı. Açmak için: python scripts/coach-record.py chat --preset claude")
    else:
        print(f"Kayıt: kurulum yok. {problem or NOT_SETUP}")
        print("Sohbet: kapalı. Arayüz yine çalışır, sonuçlar yalnızca tarayıcıda saklanır.")
    print("Durdurmak için Ctrl+C.", flush=True)
    if args.open:
        webbrowser.open(address)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nSunucu durdu.")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
