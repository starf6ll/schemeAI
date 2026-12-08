#!/usr/bin/env python3
"""Local control panel for the FreezerAI AI assistant (FunPay Cardinal plugin).

The panel is a tiny stdlib HTTP server bound to 127.0.0.1. It reads and writes
the same JSON files the Cardinal plugin uses:

    storage/plugins/freezerai_ai_assistant.json           settings, profiles, lots
    storage/plugins/freezerai_ai_assistant_state.json     chats, replies, last test
    storage/plugins/freezerai_ai_assistant_lots.json      live lot snapshot
    storage/plugins/freezerai_ai_assistant_commands.json  queued panel commands

No third-party packages, no network exposure, no secrets in the repository.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import socket
import sys
import threading
import time
import uuid
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent
DEFAULT_CARDINAL = Path(r"C:\Users\MSI\Downloads\FunPayCardinal-main")

DEFAULT_KNOWLEDGE = """FreezerAI — доступ к нейросетям через API.
• Сайт: https://freezerai.vercel.app
• Кабинет (баланс и ключи): https://freezerai.vercel.app/dashboard
• API совместим с OpenAI: base_url https://freezerai.vercel.app/v1. Есть и Anthropic-совместимый режим.
• Ключ sk-… выдаётся в чате FunPay сразу после оплаты. В клиенте укажи base_url и ключ.
• Поддержка — в этом чате FunPay. Человек — по команде «!оператор».
• Модели API (ID — публичное имя для поля model). Цена финальная и указана в лоте; скрытых множителей, доплат и подмены моделей нет.
  ChatGPT: gpt-6.2-sol (GPT 6.2 Sol), gpt-6.2-astra (GPT 6.2 Astra), gpt-6.1-sol, gpt-6.1-terra,
  gpt-6-sol, gpt-6-astra, gpt-6-luna, gpt-5.6-sol, gpt-5.6-terra, gpt-5.6-luna.
  Claude: claude-fable-5-2 (Fable 5.2), claude-fable-5-1, claude-opus-5-5 (Opus 5.5),
  claude-sonnet-5-5 (Sonnet 5.5), claude-sonnet-5-5-high, claude-haiku-5-5,
  claude-opus-4-8, claude-opus-4-7, claude-opus-4-6, claude-sonnet-4-6, claude-sonnet-4-5, claude-haiku-4-5.
  GLM: glm-5.3 (GLM 5.3), glm-5.3-flash (GLM 5.3 Flash), glm-5.3-flash-uncensored (GLM 5.3 Flash Uncensored), glm-5.2 (GLM 5.2).
  DeepSeek: deepseek-v4-pro, deepseek-v4-flash, deepseek-v4.1-flash, deepseek-v4.1-flash-1017-uncensored (DeepSeek V4.1 Flash Uncensored).
  Gemini: gemini-4-neon-xhigh (Gemini 4 Neon XHigh).
  Kimi: kimi-k3, kimi-k3.1-pro, kimi-k3.1-pro-uncensored (Kimi K3.1 Pro Uncensored), kimi-k2.6, kimi-k2.
  Grok: grok-4.7. Qwen: qwen3.8-max-0902, qwen4-max-preview.
  MiniMax: minimax-m4, minimax-m3.1, minimax-m3.1-flash, minimax-m3.
• Цены, наличие и ссылки — только из блока «ЛОТЫ» ниже, ничего не выдумывать."""

DEFAULT_CONFIG = {
    "enabled": True,
    "apiBase": "https://api.etage.one/v1",
    "apiKey": "",
    "model": "glm-5.2",
    "visionModel": "gpt-6-luna",
    "maxTokens": 600,
    "temperature": 0.25,
    "maxChars": 350,
    "replyDelay": 2,
    "historyLimit": 8,
    "greetingWindowHours": 0,
    "operatorPauseHours": 24,
    "operatorCommand": "!оператор",
    "panelPort": 8787,
    "panelUrl": "",
    "greetingRu": (
        "[🤖 Ответ создан ИИ-ассистентом. Чтобы позвать человека, "
        "отправьте команду «!оператор».]"
    ),
    "greetingEn": (
        "[🤖 This reply was written by an AI assistant. "
        "To reach a human, send «!operator».]"
    ),
    "knowledge": DEFAULT_KNOWLEDGE,
    "profiles": [{
        "id": "api",
        "name": "API-ассистент",
        "emoji": "🧊",
        "enabled": True,
        "prompt": (
            "Специализация: API-доступ FreezerAI. Помогай выбрать модель, объясняй, "
            "как получить ключ, куда вставить base_url и как проверить баланс. "
            "Не консультируй по чужим сервисам и не сравнивай с конкурентами."
        ),
    }],
    "defaultProfileId": "api",
    "lots": {},
    "unmappedLotsEnabled": True,
    "replyToImages": True,
    "notifyTelegram": False,
    "notifyOnOperator": True,
    "maxRepliesPerHour": 15,
    "refreshMinutes": 10,
}

EDITABLE = {
    "enabled", "apiBase", "apiKey", "model", "visionModel", "maxTokens", "temperature",
    "maxChars", "replyDelay", "historyLimit", "greetingWindowHours", "operatorPauseHours",
    "operatorCommand", "greetingRu", "greetingEn", "knowledge", "defaultProfileId",
    "unmappedLotsEnabled", "replyToImages", "notifyTelegram", "notifyOnOperator",
    "maxRepliesPerHour", "refreshMinutes", "panelPort", "panelUrl",
}
PROFILE_FIELDS = ("id", "name", "emoji", "enabled", "prompt")

_write_lock = threading.RLock()
_last_state_cache: dict | None = None
_last_state_at = 0.0


def resolve_cardinal(explicit: str | None) -> Path:
    candidates = [
        Path(explicit).expanduser() if explicit else None,
        Path(os.environ["CARDINAL_DIR"]).expanduser() if os.environ.get("CARDINAL_DIR") else None,
        DEFAULT_CARDINAL,
        ROOT.parent,
        Path.home() / "Downloads" / "FunPayCardinal-main",
        Path.home() / "FunPayCardinal-main",
        ROOT.parent.parent,
    ]
    for candidate in candidates:
        if candidate and (candidate / "cardinal.py").exists():
            return candidate.resolve()
    return (Path(explicit).expanduser() if explicit else DEFAULT_CARDINAL).resolve()


class Paths:
    def __init__(self, cardinal: Path):
        self.cardinal = cardinal
        storage = cardinal / "storage" / "plugins"
        self.config = storage / "freezerai_ai_assistant.json"
        self.state = storage / "freezerai_ai_assistant_state.json"
        self.snapshot = storage / "freezerai_ai_assistant_lots.json"
        self.commands = storage / "freezerai_ai_assistant_commands.json"

    def ensure(self) -> None:
        self.config.parent.mkdir(parents=True, exist_ok=True)
        if not self.config.exists():
            write_json(self.config, DEFAULT_CONFIG)


def read_json(path: Path, default):
    try:
        with open(path, "r", encoding="utf-8-sig") as handle:
            value = json.load(handle)
        return value if isinstance(value, (dict, list)) else default
    except FileNotFoundError:
        return default
    except Exception:
        return default


def write_json(path: Path, value) -> None:
    with _write_lock:
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_suffix(path.suffix + ".tmp")
        with open(temporary, "w", encoding="utf-8") as handle:
            json.dump(value, handle, ensure_ascii=False, indent=2)
        os.replace(temporary, path)


def clamp(value, low: float, high: float, fallback: float) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return fallback
    return max(low, min(high, number))


def clean_id(value: str) -> str:
    return re.sub(r"[^A-Za-z0-9_-]", "", value or "")[:40]


def normalize_profiles(raw) -> list[dict]:
    profiles: list[dict] = []
    seen: set[str] = set()
    if isinstance(raw, list):
        for item in raw:
            if not isinstance(item, dict):
                continue
            profile_id = clean_id(str(item.get("id") or ""))
            if not profile_id or profile_id in seen:
                continue
            seen.add(profile_id)
            profiles.append({
                "id": profile_id,
                "name": str(item.get("name") or profile_id)[:60],
                "emoji": str(item.get("emoji") or "🤖")[:8],
                "enabled": bool(item.get("enabled", True)),
                "prompt": str(item.get("prompt") or "")[:4000],
            })
    return profiles


def normalize_config(raw: dict) -> dict:
    config = {**DEFAULT_CONFIG, **(raw if isinstance(raw, dict) else {})}
    profiles = normalize_profiles(config.get("profiles"))
    if not profiles:
        profiles = json.loads(json.dumps(DEFAULT_CONFIG["profiles"]))
    config["profiles"] = profiles
    default_id = clean_id(str(config.get("defaultProfileId") or "")) or profiles[0]["id"]
    if default_id not in {profile["id"] for profile in profiles}:
        default_id = profiles[0]["id"]
    config["defaultProfileId"] = default_id

    lots: dict[str, dict] = {}
    raw_lots = config.get("lots")
    if isinstance(raw_lots, dict):
        for lot_id, entry in raw_lots.items():
            key = str(lot_id).strip()
            if not key:
                continue
            if isinstance(entry, dict):
                profile_id = clean_id(str(entry.get("profileId") or default_id)) or default_id
                if profile_id not in {profile["id"] for profile in profiles}:
                    profile_id = default_id
                lots[key] = {"enabled": bool(entry.get("enabled", True)), "profileId": profile_id}
            else:
                lots[key] = {"enabled": bool(entry), "profileId": default_id}
    config["lots"] = lots

    config["maxTokens"] = int(clamp(config.get("maxTokens"), 128, 4000, 600))
    config["temperature"] = clamp(config.get("temperature"), 0.0, 1.5, 0.25)
    config["maxChars"] = int(clamp(config.get("maxChars"), 120, 3000, 350))
    config["replyDelay"] = clamp(config.get("replyDelay"), 0.0, 30.0, 2.0)
    config["historyLimit"] = int(clamp(config.get("historyLimit"), 0, 40, 8))
    config["panelPort"] = int(clamp(config.get("panelPort"), 1, 65535, 8787))
    panel_url = str(config.get("panelUrl") or "").strip()
    config["panelUrl"] = panel_url if re.match(r"^https?://", panel_url) else ""
    config["greetingWindowHours"] = clamp(config.get("greetingWindowHours"), 0, 720, 24)
    config["operatorPauseHours"] = clamp(config.get("operatorPauseHours"), 0.1, 720, 24)
    config["maxRepliesPerHour"] = int(clamp(config.get("maxRepliesPerHour"), 1, 200, 15))
    config["refreshMinutes"] = clamp(config.get("refreshMinutes"), 1, 120, 10)
    for key in (
        "enabled", "unmappedLotsEnabled", "replyToImages", "notifyTelegram", "notifyOnOperator",
    ):
        config[key] = bool(config.get(key))
    for key in ("apiBase", "model", "visionModel", "operatorCommand", "greetingRu", "greetingEn"):
        config[key] = str(config.get(key) or DEFAULT_CONFIG[key]).strip()
    config["apiBase"] = config["apiBase"].rstrip("/")
    config["knowledge"] = str(config.get("knowledge") or "")[:12000]
    config["apiKey"] = str(config.get("apiKey") or "").strip()
    return config


def load_config(paths: Paths) -> dict:
    raw = read_json(paths.config, {})
    return normalize_config(raw if isinstance(raw, dict) else {})


def save_config(paths: Paths, config: dict) -> dict:
    normalized = normalize_config(config)
    write_json(paths.config, normalized)
    return normalized


def mask_config(config: dict) -> dict:
    masked = json.loads(json.dumps(config, ensure_ascii=False))
    key = masked.get("apiKey") or ""
    masked["apiKey"] = ""
    masked["apiKeySet"] = bool(key)
    masked["apiKeyHint"] = f"{key[:6]}…{key[-4:]}" if len(key) > 12 else ("задан" if key else "")
    return masked


def apply_config_update(paths: Paths, payload: dict) -> dict:
    with _write_lock:
        config = load_config(paths)
        for key in EDITABLE:
            if key not in payload:
                continue
            if key == "apiKey":
                value = str(payload.get("apiKey") or "").strip()
                if value and "•" not in value and "…" not in value:
                    config["apiKey"] = value
                continue
            config[key] = payload[key]
        if isinstance(payload.get("profiles"), list):
            config["profiles"] = normalize_profiles(payload["profiles"])
        return save_config(paths, config)


def apply_lots_update(paths: Paths, payload: dict) -> dict:
    with _write_lock:
        config = load_config(paths)
        profiles = {profile["id"] for profile in config["profiles"]}
        lots = config.get("lots") or {}
        items = payload.get("lots")
        if isinstance(items, list):
            for item in items:
                if not isinstance(item, dict):
                    continue
                lot_id = str(item.get("id") or "").strip()
                if not lot_id:
                    continue
                profile_id = clean_id(str(item.get("profileId") or config["defaultProfileId"]))
                if profile_id not in profiles:
                    profile_id = config["defaultProfileId"]
                lots[lot_id] = {
                    "enabled": bool(item.get("enabled", True)),
                    "profileId": profile_id,
                }
        config["lots"] = lots
        return save_config(paths, config)


def public_state(paths: Paths) -> dict:
    config = load_config(paths)
    snapshot = read_json(paths.snapshot, {})
    state = read_json(paths.state, {})
    if not isinstance(snapshot, dict):
        snapshot = {}
    if not isinstance(state, dict):
        state = {}
    snapshot_at = int(snapshot.get("updatedAt") or 0)
    plugin_alive = bool(snapshot_at and time.time() - snapshot_at < 180)
    return {
        "ok": True,
        "config": mask_config(config),
        "lots": snapshot.get("lots") if isinstance(snapshot.get("lots"), list) else [],
        "chats": snapshot.get("chats") if isinstance(snapshot.get("chats"), list) else [],
        "stats": state.get("stats") if isinstance(state.get("stats"), dict) else {},
        "replies": (state.get("replies") or [])[-60:][::-1],
        "lastTest": state.get("lastTest"),
        "snapshotAt": snapshot_at,
        "pluginAlive": plugin_alive,
        "account": snapshot.get("account") or "",
        "paths": {
            "cardinal": str(paths.cardinal),
            "config": str(paths.config),
            "snapshot": str(paths.snapshot),
        },
    }


def queue_command(paths: Paths, action: str, **extra) -> dict:
    with _write_lock:
        payload = read_json(paths.commands, {"commands": []})
        commands = payload.get("commands") if isinstance(payload, dict) else []
        if not isinstance(commands, list):
            commands = []
        command = {
            "id": uuid.uuid4().hex,
            "action": action,
            "at": int(time.time()),
            **{key: value for key, value in extra.items() if value is not None},
        }
        commands.append(command)
        write_json(paths.commands, {"commands": commands[-100:]})
    return command


class Handler(BaseHTTPRequestHandler):
    paths: Paths
    server_version = "FreezerAIAssistantUI/1.0"

    def log_message(self, fmt: str, *args) -> None:  # keep the console quiet
        if os.environ.get("ASSISTANT_UI_DEBUG"):
            super().log_message(fmt, *args)

    def send_json(self, payload, status: int = 200) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(body)))
        self.send_header("cache-control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_file(self, path: Path, content_type: str) -> None:
        try:
            body = path.read_bytes()
        except FileNotFoundError:
            self.send_json({"ok": False, "error": "not found"}, 404)
            return
        self.send_response(200)
        self.send_header("content-type", f"{content_type}; charset=utf-8")
        self.send_header("content-length", str(len(body)))
        self.send_header("cache-control", "no-cache")
        self.end_headers()
        self.wfile.write(body)

    def body(self) -> dict:
        length = int(self.headers.get("content-length") or 0)
        if length > 1_000_000:
            raise ValueError("body too large")
        raw = self.rfile.read(length).decode("utf-8") if length else "{}"
        value = json.loads(raw or "{}")
        return value if isinstance(value, dict) else {}

    def do_GET(self) -> None:  # noqa: N802
        path = urlparse(self.path).path
        if path in ("/", "/index.html"):
            return self.send_file(ROOT / "index.html", "text/html")
        if path == "/styles.css":
            return self.send_file(ROOT / "styles.css", "text/css")
        if path == "/app.js":
            return self.send_file(ROOT / "app.js", "text/javascript")
        if path == "/favicon.svg":
            return self.send_file(ROOT / "favicon.svg", "image/svg+xml")
        if path == "/api/state":
            try:
                return self.send_json(public_state(self.paths))
            except Exception as error:
                return self.send_json({"ok": False, "error": str(error)}, 500)
        if path == "/api/health":
            return self.send_json({"ok": True, "cardinal": str(self.paths.cardinal)})
        return self.send_json({"ok": False, "error": "not found"}, 404)

    def do_POST(self) -> None:  # noqa: N802
        path = urlparse(self.path).path
        try:
            payload = self.body()
            if path == "/api/config":
                config = apply_config_update(self.paths, payload)
                return self.send_json({"ok": True, "config": mask_config(config)})
            if path == "/api/profiles":
                config = apply_config_update(self.paths, {"profiles": payload.get("profiles")})
                return self.send_json({"ok": True, "config": mask_config(config)})
            if path == "/api/lots":
                config = apply_lots_update(self.paths, payload)
                return self.send_json({"ok": True, "config": mask_config(config)})
            if path == "/api/command":
                action = str(payload.get("action") or "")
                if action not in {"resume_chat", "pause_chat", "clear_history", "test", "reload"}:
                    return self.send_json({"ok": False, "error": "unknown action"}, 400)
                command = queue_command(
                    self.paths, action,
                    chatId=payload.get("chatId"),
                    text=payload.get("text"),
                    lotId=payload.get("lotId"),
                )
                return self.send_json({"ok": True, "command": command})
            return self.send_json({"ok": False, "error": "not found"}, 404)
        except Exception as error:
            return self.send_json({"ok": False, "error": str(error)}, 500)


def serve(cardinal: Path, host: str, port: int, open_browser: bool) -> None:
    paths = Paths(cardinal)
    paths.ensure()
    Handler.paths = paths

    server = None
    chosen = port
    for candidate in range(port, port + 12):
        try:
            server = ThreadingHTTPServer((host, candidate), Handler)
            chosen = candidate
            break
        except OSError:
            continue
    if server is None:
        print(f"Не удалось занять порт {port}. Закрой другой экземпляр панели.", file=sys.stderr)
        raise SystemExit(1)

    try:
        config = load_config(paths)
        if int(config.get("panelPort") or 0) != chosen:
            config["panelPort"] = chosen
            save_config(paths, config)
    except Exception:
        print("Не удалось записать порт панели в конфиг.", file=sys.stderr)

    url = f"http://{host}:{chosen}/"
    print("─" * 62)
    print("  FreezerAI AI Assistant · локальная панель")
    print(f"  Ссылка:   {url}")
    print(f"  Cardinal: {paths.cardinal}")
    print(f"  Конфиг:   {paths.config}")
    print("  Остановить: Ctrl+C в этом окне")
    print("─" * 62)

    if open_browser:
        threading.Timer(0.9, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nПанель остановлена.")
    finally:
        server.server_close()


def main() -> None:
    parser = argparse.ArgumentParser(description="FreezerAI AI assistant control panel")
    parser.add_argument("--cardinal", help="path to the FunPay Cardinal folder")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--no-open", action="store_true", help="do not open the browser")
    args = parser.parse_args()
    serve(resolve_cardinal(args.cardinal), args.host, args.port, not args.no_open)


if __name__ == "__main__":
    main()
