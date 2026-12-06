"""
FreezerAI Review Bonus for FunPay Cardinal.

The plugin listens for delivered orders and 5-star reviews. When a buyer leaves
five stars, every FreezerAI key delivered in that order receives a bonus equal
to 10% of that key's balance at delivery time, divided by the number of keys in
the order (10 keys -> 1% of each key's initial balance).

It does not modify FunPay Cardinal core files. Copy this file to the Cardinal
`plugins/` directory and create `storage/plugins/freezerai_review_bonus.json`
with the same `adminSecret` as the server's `ADMIN_CREDIT_SECRET`.
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import TYPE_CHECKING, Any

from FunPayAPI.common.enums import MessageTypes
from FunPayAPI.updater.events import LastChatMessageChangedEvent, NewMessageEvent

if TYPE_CHECKING:
    from cardinal import Cardinal

NAME = "FreezerAI Review Bonus"
VERSION = "1.0.0"
DESCRIPTION = (
    "Начисляет 10% от начального баланса ключей за отзыв 5 звёзд. "
    "Бонус делится поровну между всеми ключами заказа. Ядро Cardinal не изменяется."
)
CREDITS = "FreezerAI"
UUID = "8f3c2a1e-6b7d-4c9a-9e2f-1a2b3c4d5e6f"
SETTINGS_PAGE = False
BIND_TO_DELETE = None

logger = logging.getLogger("FPC.freezerai_review_bonus")
LOGGER_PREFIX = "[FREEZERAI BONUS]"

CONFIG_PATH = os.path.join("storage", "plugins", "freezerai_review_bonus.json")
DATA_PATH = os.path.join("storage", "plugins", "freezerai_review_bonus_orders.json")

DEFAULT_CONFIG: dict[str, Any] = {
    "enabled": True,
    "apiBase": "https://freezerai.vercel.app",
    "adminSecret": "",
    "bonusPercent": 10,
    "requestTimeout": 20,
    "dryRun": False,
    "notifyTelegram": True,
    "minBonusTokens": 1,
}

KEY_RE = re.compile(r"(?<![A-Za-z0-9])sk-[A-Za-z0-9]{32}(?![A-Za-z0-9])")
NUMBER_RE = re.compile(r"\d[\d\s\u00a0.,]*")
TOKEN_WORD_RE = re.compile(r"(токен|token|ток\b)", re.IGNORECASE)

_lock = threading.RLock()
_process_lock = threading.Lock()
_config: dict[str, Any] = dict(DEFAULT_CONFIG)
_data: dict[str, Any] = {"orders": {}}


# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------

def _mask_key(api_key: str) -> str:
    if not api_key or len(api_key) <= 12:
        return api_key
    return f"{api_key[:6]}…{api_key[-4:]}"


def _load_json(path: str, default: dict[str, Any]) -> dict[str, Any]:
    try:
        with open(path, "r", encoding="utf-8") as handle:
            value = json.load(handle)
        return value if isinstance(value, dict) else dict(default)
    except FileNotFoundError:
        return dict(default)
    except Exception:
        logger.warning("%s Не удалось прочитать %s, используется значение по умолчанию.", LOGGER_PREFIX, path)
        logger.debug("TRACEBACK", exc_info=True)
        return dict(default)


def _save_json(path: str, value: dict[str, Any]) -> None:
    folder = os.path.dirname(path)
    if folder:
        os.makedirs(folder, exist_ok=True)
    temporary = f"{path}.tmp"
    with open(temporary, "w", encoding="utf-8") as handle:
        json.dump(value, handle, ensure_ascii=False, indent=2)
    os.replace(temporary, path)


def _load_config() -> None:
    global _config
    _config = {**DEFAULT_CONFIG, **_load_json(CONFIG_PATH, DEFAULT_CONFIG)}

    # Environment variables are convenient on a VPS and avoid keeping the
    # secret in a JSON file. The config file wins only when the env is absent.
    secret = os.getenv("FREEZERAI_ADMIN_SECRET") or os.getenv("ADMIN_CREDIT_SECRET")
    if secret:
        _config["adminSecret"] = secret
    api_base = os.getenv("FREEZERAI_API_BASE")
    if api_base:
        _config["apiBase"] = api_base

    _config["apiBase"] = str(_config.get("apiBase") or DEFAULT_CONFIG["apiBase"]).rstrip("/")
    _config["adminSecret"] = str(_config.get("adminSecret") or "").strip()
    try:
        _config["bonusPercent"] = float(_config.get("bonusPercent", 10))
    except (TypeError, ValueError):
        _config["bonusPercent"] = 10.0
    try:
        _config["requestTimeout"] = max(1.0, float(_config.get("requestTimeout", 20)))
    except (TypeError, ValueError):
        _config["requestTimeout"] = 20.0
    try:
        _config["minBonusTokens"] = max(0, int(_config.get("minBonusTokens", 1)))
    except (TypeError, ValueError):
        _config["minBonusTokens"] = 1
    _config["dryRun"] = bool(_config.get("dryRun", False))
    _config["notifyTelegram"] = bool(_config.get("notifyTelegram", True))
    _config["enabled"] = bool(_config.get("enabled", True))

    if not os.path.exists(CONFIG_PATH):
        _save_json(CONFIG_PATH, {**DEFAULT_CONFIG, "adminSecret": _config["adminSecret"]})


def _load_data() -> None:
    global _data
    loaded = _load_json(DATA_PATH, {"orders": {}})
    orders = loaded.get("orders")
    _data = {"orders": orders if isinstance(orders, dict) else {}}


def _save_data() -> None:
    with _lock:
        # Keep the state file bounded; old orders are no longer useful because
        # FunPay reviews are normally left within a few weeks.
        if len(_data["orders"]) > 5000:
            ordered = sorted(_data["orders"].items(), key=lambda item: item[1].get("deliveredAt", 0))
            for order_id, _ in ordered[:len(_data["orders"]) - 5000]:
                _data["orders"].pop(order_id, None)
        _save_json(DATA_PATH, _data)


def _parse_number(raw: str) -> float | None:
    value = raw.strip().replace("\u00a0", "").replace(" ", "").replace("_", "")
    value = value.strip(".,")
    if not value:
        return None

    if "," in value and "." in value:
        if value.rfind(",") > value.rfind("."):
            value = value.replace(".", "").replace(",", ".")
        else:
            value = value.replace(",", "")
    elif "," in value:
        parts = value.split(",")
        if len(parts) > 1 and all(len(part) == 3 for part in parts[1:]):
            value = "".join(parts)
        else:
            value = value.replace(",", ".")
    elif "." in value:
        parts = value.split(".")
        if len(parts) > 1 and all(len(part) == 3 for part in parts[1:]):
            value = "".join(parts)

    try:
        number = float(value)
    except ValueError:
        return None
    return number if number > 0 else None


def _suffix_multiplier(suffix: str) -> int:
    normalized = suffix.lower()
    if normalized in {"кк", "kk", "млн", "million", "m"}:
        return 1_000_000
    if normalized in {"к", "k", "тыс", "thousand"}:
        return 1_000
    return 1


def parse_token_amount(text: str | None) -> int:
    """Extract a token amount from an order title such as "1 000 000 токенов"."""
    if not text:
        return 0
    normalized = str(text).replace("\u00a0", " ")

    pattern = re.compile(
        r"(\d[\d\s\u00a0.,]*)\s*(кк|kk|млн|million|m|к|k|тыс|thousand)?\s*"
        r"(?:токен\w*|token\w*|ток\b)?",
        re.IGNORECASE,
    )
    candidates: list[float] = []
    for match in pattern.finditer(normalized):
        number = _parse_number(match.group(1))
        if not number:
            continue
        suffix = match.group(2) or ""
        value = number * _suffix_multiplier(suffix)
        tail = normalized[match.end():match.end() + 40]
        has_token_word = bool(TOKEN_WORD_RE.search(tail)) or bool(TOKEN_WORD_RE.search(match.group(0)))
        if has_token_word or suffix or value >= 1_000:
            candidates.append(value)

    if candidates:
        return int(max(candidates))

    # A title may contain only the number, without the word "токенов".
    numbers = [number for number in (_parse_number(m.group(0)) for m in NUMBER_RE.finditer(normalized)) if number]
    large = [number for number in numbers if number >= 1_000]
    return int(max(large)) if large else 0


def extract_keys(text: str | None) -> list[str]:
    """Return unique FreezerAI keys in the order they appear."""
    if not text:
        return []
    seen: set[str] = set()
    keys: list[str] = []
    for match in KEY_RE.finditer(str(text)):
        key = match.group(0)
        if key not in seen:
            seen.add(key)
            keys.append(key)
    return keys


def _order_title(order: Any) -> str:
    for attribute in ("description", "title", "short_description", "full_description"):
        try:
            value = getattr(order, attribute, None)
        except Exception:
            value = None
        if value:
            return str(value)
    return ""


# ---------------------------------------------------------------------------
# HTTP
# ---------------------------------------------------------------------------

def _request_json(method: str, url: str, payload: dict[str, Any] | None = None,
                  headers: dict[str, str] | None = None) -> tuple[int, dict[str, Any]]:
    data = None
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    if data is not None:
        request.add_header("content-type", "application/json")
    try:
        with urllib.request.urlopen(request, timeout=float(_config["requestTimeout"])) as response:
            raw = response.read().decode("utf-8", "replace")
            try:
                body = json.loads(raw) if raw else {}
            except json.JSONDecodeError:
                body = {"raw": raw}
            return response.status, body
    except urllib.error.HTTPError as error:
        raw = error.read().decode("utf-8", "replace")
        try:
            body = json.loads(raw) if raw else {}
        except json.JSONDecodeError:
            body = {"raw": raw}
        return error.code, body


def _fetch_balance(api_key: str) -> int | None:
    try:
        status, body = _request_json(
            "GET",
            f"{_config['apiBase']}/v1/account",
            headers={"authorization": f"Bearer {api_key}"},
        )
    except Exception:
        logger.warning("%s Не удалось получить баланс %s.", LOGGER_PREFIX, _mask_key(api_key))
        logger.debug("TRACEBACK", exc_info=True)
        return None
    if status == 200 and isinstance(body.get("balance"), (int, float)):
        return int(body["balance"])
    return None


def _credit_key(api_key: str, tokens: int, order_id: str) -> tuple[int, dict[str, Any]]:
    return _request_json(
        "POST",
        f"{_config['apiBase']}/api/admin/credit",
        {
            "apiKey": api_key,
            "tokens": int(tokens),
            "reason": "FunPay 5-star review bonus",
            "orderId": order_id,
        },
        headers={"x-admin-secret": str(_config["adminSecret"])},
    )


# ---------------------------------------------------------------------------
# Order capture and review processing
# ---------------------------------------------------------------------------

def _new_record(order: Any, keys: list[str], source: str) -> dict[str, Any]:
    fallback = parse_token_amount(_order_title(order))
    balances: dict[str, int | None] = {}
    if keys:
        # A large order can contain ten or more keys. Fetch balances in parallel
        # so a slow FreezerAI response does not block Cardinal's delivery loop.
        with ThreadPoolExecutor(max_workers=min(8, len(keys))) as pool:
            futures = {pool.submit(_fetch_balance, api_key): api_key for api_key in keys}
            for future in as_completed(futures):
                api_key = futures[future]
                try:
                    balances[api_key] = future.result()
                except Exception:
                    balances[api_key] = None
    entries = []
    for api_key in keys:
        balance = balances.get(api_key)
        if balance is None or balance <= 0:
            balance = fallback
        entries.append({
            "apiKey": api_key,
            "initialBalance": int(balance) if balance else 0,
            "credited": False,
            "creditedTokens": 0,
        })
    return {
        "orderId": str(getattr(order, "id", "")),
        "buyer": str(getattr(order, "buyer_username", "") or ""),
        "title": _order_title(order),
        "amount": int(getattr(order, "amount", 1) or 1),
        "keys": entries,
        "deliveredAt": int(time.time()),
        "source": source,
        "credited": False,
        "totalCredited": 0,
    }


def capture_delivery(c: Cardinal, e: Any, *args: Any) -> None:
    """Remember the keys and their starting balances after a successful delivery."""
    if not _config.get("enabled", True) or not getattr(e, "delivered", False):
        return
    order = getattr(e, "order", None)
    if order is None:
        return
    order_id = str(getattr(order, "id", "") or "")
    if not order_id:
        return

    with _lock:
        if order_id in _data["orders"] and _data["orders"][order_id].get("keys"):
            return

    keys = extract_keys(getattr(e, "delivery_text", "") or "")
    if not keys:
        keys = extract_keys("\n".join(str(item) for item in (getattr(order, "order_secrets", None) or [])))
    if not keys:
        logger.warning("%s Заказ #%s доставлен, но ключи не найдены в сообщении.", LOGGER_PREFIX, order_id)
        return

    record = _new_record(order, keys, "delivery")
    with _lock:
        _data["orders"][order_id] = record
        _save_data()
    logger.info(
        "%s Заказ #%s: сохранено %s ключ(ей), начальный баланс каждого %s.",
        LOGGER_PREFIX, order_id, len(record["keys"]),
        ", ".join(str(entry["initialBalance"]) for entry in record["keys"]),
    )


def _recover_record(c: Cardinal, order: Any) -> dict[str, Any] | None:
    """Recover keys for an order captured before the plugin was installed."""
    order_id = str(getattr(order, "id", "") or "")
    if not order_id:
        return None
    keys = extract_keys("\n".join(str(item) for item in (getattr(order, "order_secrets", None) or [])))
    if not keys:
        try:
            history = c.account.get_chat_history(order.chat_id)
            seller_messages = []
            for message in history:
                author_id = getattr(message, "author_id", None)
                if getattr(message, "by_bot", False) or (author_id is not None and author_id == c.account.id):
                    seller_messages.append(str(message))
            keys = extract_keys("\n".join(seller_messages))
        except Exception:
            logger.warning("%s Не удалось восстановить ключи заказа #%s из чата.", LOGGER_PREFIX, order_id)
            logger.debug("TRACEBACK", exc_info=True)
    if not keys:
        return None
    record = _new_record(order, keys, "recovered")
    with _lock:
        _data["orders"][order_id] = record
        _save_data()
    logger.info("%s Заказ #%s: ключи восстановлены (%s).", LOGGER_PREFIX, order_id, len(keys))
    return record


def _notify(c: Cardinal, text: str) -> None:
    if not _config.get("notifyTelegram", True) or not getattr(c, "telegram", None):
        return
    try:
        c.telegram.send_notification(text)
    except Exception:
        logger.debug("%s Не удалось отправить уведомление в Telegram.", LOGGER_PREFIX, exc_info=True)


def _process_review(c: Cardinal, obj: Any) -> None:
    # Cardinal can deliver the same feedback through both NEW_MESSAGE and
    # LAST_CHAT_MESSAGE_CHANGED. Serialize processing so a single review cannot
    # be credited twice by two threads.
    with _process_lock:
        _process_review_locked(c, obj)


def _process_review_locked(c: Cardinal, obj: Any) -> None:
    try:
        order = c.get_order_from_object(obj)
    except Exception:
        logger.warning("%s Не удалось получить заказ по сообщению с отзывом.", LOGGER_PREFIX)
        logger.debug("TRACEBACK", exc_info=True)
        return
    if order is None:
        return

    review = getattr(order, "review", None)
    if not review or getattr(review, "stars", None) != 5:
        return

    order_id = str(getattr(order, "id", "") or "")
    with _lock:
        record = _data["orders"].get(order_id)
    if record is None:
        record = _recover_record(c, order)
    if record is None:
        logger.warning("%s Отзыв 5★ по заказу #%s, но ключи не найдены.", LOGGER_PREFIX, order_id)
        return

    if record.get("credited"):
        return

    secret = str(_config.get("adminSecret") or "")
    if not secret:
        logger.error(
            "%s Отзыв 5★ по заказу #%s, но adminSecret не задан в %s или FREEZERAI_ADMIN_SECRET.",
            LOGGER_PREFIX, order_id, CONFIG_PATH,
        )
        return

    entries = record.get("keys") or []
    count = len(entries)
    if not count:
        return

    bonus_percent = float(_config.get("bonusPercent", 10))
    minimum = int(_config.get("minBonusTokens", 1))
    dry_run = bool(_config.get("dryRun", False))
    total_credited = 0
    failures = []

    for entry in entries:
        if entry.get("credited"):
            continue
        base = int(entry.get("initialBalance") or 0)
        bonus = int(base * bonus_percent / 100 / count) if base > 0 else 0
        if bonus < minimum:
            entry["credited"] = True
            entry["creditedTokens"] = 0
            entry["note"] = "bonus below minimum"
            continue
        if dry_run:
            entry["dryRun"] = True
            entry["dryRunTokens"] = bonus
            logger.info(
                "%s DRY RUN: заказ #%s, ключ %s, бонус %s.",
                LOGGER_PREFIX, order_id, _mask_key(entry["apiKey"]), bonus,
            )
            continue
        try:
            status, body = _credit_key(entry["apiKey"], bonus, order_id)
        except Exception as error:
            status, body = 0, {"error": str(error)}
        if status == 200 and body.get("ok") is True:
            entry["credited"] = True
            entry["creditedTokens"] = bonus
            entry["creditedAt"] = int(time.time())
            entry.pop("lastError", None)
            total_credited += bonus
            logger.info(
                "%s Заказ #%s, ключ %s: начислено %s токенов.",
                LOGGER_PREFIX, order_id, _mask_key(entry["apiKey"]), bonus,
            )
        else:
            entry["lastError"] = str(body.get("error") or body)[:500]
            failures.append(entry["apiKey"])
            logger.error(
                "%s Заказ #%s, ключ %s: ошибка начисления (%s): %s",
                LOGGER_PREFIX, order_id, _mask_key(entry["apiKey"]), status, entry["lastError"],
            )

    all_credited = all(entry.get("credited") for entry in entries)
    with _lock:
        record["reviewStars"] = 5
        record["reviewText"] = str(getattr(review, "text", "") or "")[:500]
        record["reviewCheckedAt"] = int(time.time())
        record["credited"] = bool(all_credited)
        record["totalCredited"] = int(sum(int(entry.get("creditedTokens") or 0) for entry in entries))
        record["lastError"] = None if not failures else f"failed: {len(failures)}"
        _save_data()

    if total_credited > 0:
        message = (
            f"FreezerAI: отзыв 5★ по заказу #{order_id}. "
            f"Начислено {total_credited:,} токенов на {count} ключ(ей).".replace(",", " ")
        )
        threading.Thread(target=_notify, args=(c, message), daemon=True).start()


def review_handler(c: Cardinal, e: Any, *args: Any) -> None:
    if not _config.get("enabled", True):
        return

    if isinstance(e, NewMessageEvent):
        obj = getattr(e, "message", None)
        message_type = getattr(obj, "type", None)
        its_me = bool(getattr(obj, "i_am_buyer", False))
    elif isinstance(e, LastChatMessageChangedEvent):
        if not getattr(c, "old_mode_enabled", False):
            return
        obj = getattr(e, "chat", None)
        message_type = getattr(obj, "last_message_type", None)
        its_me = f" {getattr(c.account, 'username', '')} " in str(obj)
    else:
        return

    if obj is None or message_type not in (MessageTypes.NEW_FEEDBACK, MessageTypes.FEEDBACK_CHANGED) or its_me:
        return

    threading.Thread(target=_process_review, args=(c, obj), daemon=True).start()


def pre_init(c: Cardinal, *args: Any) -> None:
    _load_config()
    _load_data()
    if not _config.get("adminSecret"):
        logger.warning(
            "%s adminSecret не задан. Создай %s или переменную FREEZERAI_ADMIN_SECRET.",
            LOGGER_PREFIX, CONFIG_PATH,
        )
    logger.info(
        "%s Готов. API: %s, бонус: %s%%, режим: %s.",
        LOGGER_PREFIX, _config["apiBase"], _config["bonusPercent"],
        "dry-run" if _config.get("dryRun") else "live",
    )


BIND_TO_PRE_INIT = [pre_init]
BIND_TO_POST_DELIVERY = [capture_delivery]
BIND_TO_NEW_MESSAGE = [review_handler]
BIND_TO_LAST_CHAT_MESSAGE_CHANGED = [review_handler]
