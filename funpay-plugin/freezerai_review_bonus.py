"""
FreezerAI Review Bonus for FunPay Cardinal.

The plugin listens for delivered orders and 5-star reviews. When a buyer leaves
five stars, every FreezerAI key delivered in that order receives a bonus equal
to 10% of that key's balance at delivery time, divided by the number of keys in
the order (10 keys -> 1% of each key's initial balance).

It also asks buyers to confirm delivered orders: when a delivery is captured or
a paid order is found on startup, every key in the order receives a dashboard
notice with a link to that FunPay order. The notice is removed automatically
when FunPay reports the order as closed and can also be acknowledged in the
dashboard after confirmation.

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
import unicodedata
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import TYPE_CHECKING, Any

from FunPayAPI.common.enums import MessageTypes
from FunPayAPI.updater.events import LastChatMessageChangedEvent, NewMessageEvent

if TYPE_CHECKING:
    from cardinal import Cardinal

NAME = "FreezerAI Review Bonus"
VERSION = "1.2.0"
DESCRIPTION = (
    "Начисляет 10% от начального баланса ключей за отзыв 5 звёзд. "
    "Бонус делится поровну между всеми ключами заказа. "
    "Создаёт в кабинете напоминание подтвердить заказ на FunPay и убирает его "
    "после подтверждения. Ядро Cardinal не изменяется."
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
    "notifyBuyer": True,
    "notifyOrders": True,
    "buyerMessage": "🎁 Бонус за хороший отзыв начислен!",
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


def _normalize_text(text: str | None) -> str:
    """Remove invisible characters that FunPay inserts to prevent copying.

    FunPay wraps nicknames and sometimes message fragments with Unicode format
    characters (U+2061, U+2063, zero-width spaces). A key like
    ``sk-ABC...`` can therefore arrive as ``s\\u2063k-\\u2063A...`` and fail a
    naive regex. We drop every format/control character except line breaks and
    tabs, and normalize narrow/no-break spaces to a regular space.
    """
    if text is None:
        return ""
    value = str(text)
    for space in ("\u00a0", "\u202f", "\u2009", "\u2007", "\u2060"):
        value = value.replace(space, " ")
    cleaned = []
    for char in value:
        if char in "\n\r\t":
            cleaned.append(char)
            continue
        if unicodedata.category(char) in ("Cf", "Cc", "Cs", "Co", "Cn"):
            continue
        cleaned.append(char)
    return "".join(cleaned)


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
    _config["notifyBuyer"] = bool(_config.get("notifyBuyer", True))
    _config["notifyOrders"] = bool(_config.get("notifyOrders", True))
    _config["buyerMessage"] = str(
        _config.get("buyerMessage") or DEFAULT_CONFIG["buyerMessage"]
    ).strip() or DEFAULT_CONFIG["buyerMessage"]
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
    normalized = _normalize_text(text)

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
    for match in KEY_RE.finditer(_normalize_text(text)):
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
            return _normalize_text(value)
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


def _credit_key(api_key: str, tokens: int, order_id: str,
                buyer: str = "") -> tuple[int, dict[str, Any]]:
    payload: dict[str, Any] = {
        "apiKey": api_key,
        "tokens": int(tokens),
        "reason": "FunPay 5-star review bonus",
        "orderId": order_id,
        "source": "plugin",
    }
    if buyer:
        payload["buyer"] = buyer
    return _request_json(
        "POST",
        f"{_config['apiBase']}/api/admin/credit",
        payload,
        headers={"x-admin-secret": str(_config["adminSecret"])},
    )


def _order_status_name(order: Any) -> str:
    status = getattr(order, "status", None)
    return str(getattr(status, "name", status) or "").upper()


def _attach_notice(order: Any, keys: list[str], *, retries: int = 3) -> bool:
    """Create a confirmation notice for every key delivered in the order."""
    order_id = str(getattr(order, "id", "") or "")
    secret = str(_config.get("adminSecret") or "")
    if (
        not _config.get("notifyOrders", True)
        or _config.get("dryRun")
        or not order_id
        or not keys
        or not secret
    ):
        return False

    payload = {
        "keys": list(keys),
        "orderId": order_id,
        "orderUrl": f"https://funpay.com/orders/{order_id}/",
        "buyer": str(getattr(order, "buyer_username", "") or ""),
        "source": "plugin",
    }
    for attempt in range(1, max(1, retries) + 1):
        try:
            status, body = _request_json(
                "POST",
                f"{_config['apiBase']}/api/admin/notices",
                payload,
                headers={"x-admin-secret": secret},
            )
        except Exception:
            status, body = 0, {}
            logger.debug("%s Не удалось создать уведомление по заказу #%s.",
                         LOGGER_PREFIX, order_id, exc_info=True)
        if status == 200 and body.get("ok") is True:
            with _lock:
                record = _data["orders"].get(order_id)
                if record is not None:
                    record["noticeActive"] = True
                    record["noticeCreatedAt"] = int(time.time())
                    _save_data()
            logger.info(
                "%s Заказ #%s: напоминание о подтверждении создано для %s ключ(ей).",
                LOGGER_PREFIX, order_id, int(body.get("attached") or len(keys)),
            )
            return True
        logger.warning(
            "%s Заказ #%s: не удалось создать напоминание (попытка %s/%s, HTTP %s).",
            LOGGER_PREFIX, order_id, attempt, retries, status,
        )
        if attempt < retries:
            time.sleep(min(30, 5 * attempt))
    return False


def _attach_notice_async(order: Any, keys: list[str]) -> None:
    if not keys:
        return
    threading.Thread(target=_attach_notice, args=(order, list(keys)), daemon=True).start()


def _remove_notice(order_id: str, *, retries: int = 3) -> bool:
    """Remove order notices after FunPay reports the order as confirmed."""
    secret = str(_config.get("adminSecret") or "")
    if not _config.get("notifyOrders", True) or not order_id or not secret:
        return False
    for attempt in range(1, max(1, retries) + 1):
        try:
            status, body = _request_json(
                "POST",
                f"{_config['apiBase']}/api/admin/notices/remove",
                {"orderId": order_id},
                headers={"x-admin-secret": secret},
            )
        except Exception:
            status, body = 0, {}
            logger.debug("%s Не удалось удалить уведомление по заказу #%s.",
                         LOGGER_PREFIX, order_id, exc_info=True)
        if status == 200 and body.get("ok") is True:
            with _lock:
                record = _data["orders"].get(order_id)
                if record is not None:
                    record["noticeActive"] = False
                    record["noticeRemovedAt"] = int(time.time())
                    _save_data()
            logger.info("%s Заказ #%s: напоминание удалено (заказ подтверждён).",
                        LOGGER_PREFIX, order_id)
            return True
        logger.warning(
            "%s Заказ #%s: не удалось удалить напоминание (попытка %s/%s, HTTP %s).",
            LOGGER_PREFIX, order_id, attempt, retries, status,
        )
        if attempt < retries:
            time.sleep(min(30, 5 * attempt))
    return False


def _remove_notice_async(order_id: str) -> None:
    threading.Thread(target=_remove_notice, args=(order_id,), daemon=True).start()


# ---------------------------------------------------------------------------
# Order confirmation notices
# ---------------------------------------------------------------------------

_backfill_lock = threading.Lock()


def _paid_orders(c: Cardinal) -> list[Any]:
    """Return orders that are paid but not confirmed yet."""
    try:
        result = c.account.get_sales(
            include_paid=True,
            include_closed=False,
            include_refunded=False,
        )
    except Exception:
        logger.warning("%s Не удалось получить список ожидающих заказов.", LOGGER_PREFIX)
        logger.debug("TRACEBACK", exc_info=True)
        return []
    if isinstance(result, tuple):
        for item in result:
            if isinstance(item, list):
                return item
    return []


def _backfill_notices(c: Cardinal) -> None:
    """Cover paid orders that existed before this plugin version was installed."""
    if not _config.get("notifyOrders", True) or _config.get("dryRun"):
        return
    if not _backfill_lock.acquire(blocking=False):
        return
    try:
        # Let the account finish its first refresh after a restart.
        time.sleep(5)
        orders = _paid_orders(c)
        created = 0
        for order in orders:
            order_id = str(getattr(order, "id", "") or "")
            if not order_id or _order_status_name(order) == "CLOSED":
                continue
            with _lock:
                record = _data["orders"].get(order_id)
            if record is None:
                record = _recover_record(c, order)
            if record is None:
                continue
            keys = [entry.get("apiKey") for entry in record.get("keys", []) if entry.get("apiKey")]
            if not keys:
                continue
            if _attach_notice(order, keys):
                created += 1

        # If the order was closed while the plugin was offline, drop its notice.
        with _lock:
            tracked = [(order_id, dict(record)) for order_id, record in _data["orders"].items()
                       if record.get("noticeActive")]
        for order_id, _record in tracked:
            try:
                order = c.account.get_order(order_id)
            except Exception:
                continue
            if order is not None and _order_status_name(order) in {"CLOSED", "REFUNDED", "PARTIALLY_REFUNDED"}:
                _remove_notice(order_id)

        logger.info(
            "%s Проверка ожидающих заказов завершена: просмотрено %s, напоминаний создано %s.",
            LOGGER_PREFIX, len(orders), created,
        )
    except Exception:
        logger.warning("%s Ошибка при создании напоминаний для старых заказов.", LOGGER_PREFIX)
        logger.debug("TRACEBACK", exc_info=True)
    finally:
        _backfill_lock.release()


def start_backfill(c: Cardinal, *args: Any) -> None:
    threading.Thread(target=_backfill_notices, args=(c,), daemon=True).start()
    threading.Thread(target=_backfill_meta, args=(c,), daemon=True).start()


def order_status_handler(c: Cardinal, e: Any, *args: Any) -> None:
    """Remove the dashboard reminder as soon as the buyer confirms the order."""
    if not _config.get("notifyOrders", True):
        return
    order = getattr(e, "order", None)
    if order is None:
        return
    order_id = str(getattr(order, "id", "") or "")
    if order_id and _order_status_name(order) in {"CLOSED", "REFUNDED", "PARTIALLY_REFUNDED"}:
        _remove_notice_async(order_id)


# ---------------------------------------------------------------------------
# Order capture and review processing
# ---------------------------------------------------------------------------

def _new_record(order: Any, keys: list[str], source: str) -> dict[str, Any]:
    fallback = parse_token_amount(_order_title(order))
    balances: dict[str, int | None] = {}
    # For recovered orders the current balance is not the starting balance: the
    # buyer may already have spent tokens. The order title is the only reliable
    # source of the amount that was delivered, so prefer it for recovery.
    use_title = source == "recovered" and fallback > 0
    if keys and not use_title:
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
        balance = fallback if use_title else balances.get(api_key)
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
        "chatId": getattr(order, "chat_id", None),
        "interlocutorId": getattr(order, "buyer_id", None),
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
        existing = _data["orders"].get(order_id)
    if existing is not None and existing.get("keys"):
        if not existing.get("noticeActive"):
            _attach_notice_async(order, [entry.get("apiKey") for entry in existing["keys"] if entry.get("apiKey")])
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
    _attach_notice_async(order, keys)


def _is_seller_message(c: Cardinal, message: Any) -> bool:
    if getattr(message, "by_bot", False):
        return True
    author_id = getattr(message, "author_id", None)
    account_id = getattr(getattr(c, "account", None), "id", None)
    if author_id is not None and account_id is not None and author_id == account_id:
        return True
    author = getattr(message, "author", None)
    username = getattr(getattr(c, "account", None), "username", None)
    return bool(author and username and author == username)


def _chat_id_candidates(c: Cardinal, order: Any) -> list[Any]:
    raw = getattr(order, "chat_id", None)
    candidates: list[Any] = []
    if raw is not None:
        candidates.append(raw)

    chats: dict[Any, Any] = {}
    try:
        chats = c.account.get_chats() or {}
    except Exception:
        logger.debug("%s Не удалось получить список чатов.", LOGGER_PREFIX, exc_info=True)

    if raw is not None:
        shortcut = None
        try:
            if isinstance(raw, str):
                shortcut = c.account.get_chat_by_node_name(raw)
        except Exception:
            shortcut = None
        if shortcut is None:
            for chat in chats.values():
                if getattr(chat, "node_name", None) == raw:
                    shortcut = chat
                    break
        shortcut_id = getattr(shortcut, "id", None) if shortcut is not None else None
        if shortcut_id is not None and shortcut_id not in candidates:
            candidates.append(shortcut_id)

    buyer = getattr(order, "buyer_username", None)
    if buyer:
        for chat in chats.values():
            if getattr(chat, "name", None) == buyer:
                chat_id = getattr(chat, "id", None)
                if chat_id is not None and chat_id not in candidates:
                    candidates.append(chat_id)
                break
    return candidates


def _history_messages(c: Cardinal, order: Any, max_pages: int = 8) -> list[Any]:
    """Return the order chat history, including older pages when needed.

    ``get_chat_history`` returns only the latest messages (50-100). A buyer can
    have a long chat with several orders, so the delivery message may be outside
    the first page. Walk backwards by message id until there is nothing new.
    FunPay also accepts both the numeric chat id and the ``users-X-Y`` node
    name; some Cardinal versions only resolve one of them, so try both.
    """
    if not getattr(order, "chat_id", None):
        return []

    buyer = getattr(order, "buyer_username", None)
    chosen_id: Any = None
    messages: list[Any] = []
    seen_ids: set[Any] = set()

    def add(batch: list[Any] | None) -> int:
        added = 0
        for message in batch or []:
            message_id = getattr(message, "id", None)
            if message_id is not None and message_id in seen_ids:
                continue
            if message_id is not None:
                seen_ids.add(message_id)
            messages.append(message)
            added += 1
        return added

    for chat_id in _chat_id_candidates(c, order):
        before = len(messages)
        try:
            add(c.account.get_chat_history(chat_id))
        except Exception:
            logger.debug("%s Не удалось прочитать историю чата %s.", LOGGER_PREFIX, chat_id, exc_info=True)
        if len(messages) == before and buyer:
            try:
                add(c.account.get_chat_history(chat_id, interlocutor_username=buyer))
            except Exception:
                logger.debug("%s Повторное чтение истории чата %s не удалось.",
                             LOGGER_PREFIX, chat_id, exc_info=True)
        if len(messages) > before:
            chosen_id = chat_id
            break

    if chosen_id is None:
        return []

    for _ in range(max_pages):
        ids = [getattr(message, "id", None) for message in messages]
        ids = [message_id for message_id in ids if isinstance(message_id, int) and message_id > 0]
        if not ids:
            break
        oldest = min(ids)
        try:
            batch = c.account.get_chat_history(chosen_id, last_message_id=oldest)
        except Exception:
            break
        if add(batch) == 0:
            break
    return messages


def _message_text(message: Any) -> str:
    try:
        return _normalize_text(str(message))
    except Exception:
        return ""


def _keys_after_order_message(c: Cardinal, order: Any, ordered: list[Any]) -> list[str]:
    """Take keys from the delivery that follows the order's purchase message.

    A chat can contain several orders, and a buyer may have bought keys before.
    Scanning every seller message would credit keys that belong to another
    order, so first locate the system message ``... оплатил заказ #ID`` and then
    read the contiguous seller messages that follow it (the auto-delivery).
    """
    order_id = str(getattr(order, "id", "") or "")
    if not order_id:
        return []
    anchor = None
    for index, message in enumerate(ordered):
        text = _message_text(message).lower()
        if order_id.lower() in text and ("оплатил" in text or "paid" in text or "оплата" in text):
            anchor = index
    if anchor is None:
        return []

    collected: list[str] = []
    for message in ordered[anchor + 1:anchor + 15]:
        text = _message_text(message)
        lowered = text.lower()
        if "оплатил заказ #" in lowered or "вернул деньги" in lowered or "написал отзыв" in lowered:
            break
        if _is_seller_message(c, message):
            collected.append(text)
    return extract_keys("\n".join(collected))


def _keys_by_title(c: Cardinal, order: Any, ordered: list[Any]) -> list[str]:
    """Fallback: seller messages that mention this order's title."""
    title = _order_title(order)
    if not title:
        return []
    snippet = title[:40].lower()
    matches = [
        _message_text(message)
        for message in ordered
        if _is_seller_message(c, message) and snippet in _message_text(message).lower()
    ]
    return extract_keys("\n".join(matches))


def _recover_record(c: Cardinal, order: Any) -> dict[str, Any] | None:
    """Recover keys for an order captured before the plugin was installed."""
    order_id = str(getattr(order, "id", "") or "")
    if not order_id:
        return None
    keys = extract_keys("\n".join(str(item) for item in (getattr(order, "order_secrets", None) or [])))
    source = "secrets"
    history: list[Any] = []
    if not keys:
        history = _history_messages(c, order)
        ordered = sorted(history, key=lambda message: getattr(message, "id", 0) or 0)
        seller_count = sum(1 for message in ordered if _is_seller_message(c, message))
        keys = _keys_after_order_message(c, order, ordered)
        source = "anchor"
        if not keys:
            keys = _keys_by_title(c, order, ordered)
            source = "title"
        if not keys:
            # Last resort: every seller message. Only trust it when the number of
            # unique keys matches the order quantity; otherwise a key from a
            # previous order could receive a bonus that belongs to this one.
            every_key = extract_keys("\n".join(_message_text(message) for message in ordered))
            expected = int(getattr(order, "amount", 1) or 1)
            if every_key and len(every_key) == expected:
                keys = every_key
                source = "amount"
            elif every_key:
                logger.warning(
                    "%s Заказ #%s: в чате %s ключей, а в заказе %s. Восстановление отменено, "
                    "чтобы не начислить бонус чужим ключам.",
                    LOGGER_PREFIX, order_id, len(every_key), expected,
                )
        logger.info(
            "%s Заказ #%s: история чата — %s сообщений, сообщений продавца — %s, "
            "ключей — %s (%s).",
            LOGGER_PREFIX, order_id, len(history), seller_count, len(keys), source,
        )
    if not keys:
        logger.warning("%s Заказ #%s: ключи не найдены ни в секретах, ни в истории чата.",
                       LOGGER_PREFIX, order_id)
        return None
    record = _new_record(order, keys, "recovered")
    record["recoveryMethod"] = source
    with _lock:
        _data["orders"][order_id] = record
        _save_data()
    logger.info("%s Заказ #%s: ключи восстановлены (%s, %s).", LOGGER_PREFIX, order_id, len(keys), source)
    return record


def _notify(c: Cardinal, text: str) -> None:
    if not _config.get("notifyTelegram", True) or not getattr(c, "telegram", None):
        return
    try:
        c.telegram.send_notification(text)
    except Exception:
        logger.debug("%s Не удалось отправить уведомление в Telegram.", LOGGER_PREFIX, exc_info=True)


def _notify_buyer(c: Cardinal, record: dict[str, Any], order_id: str) -> bool:
    """Tell the buyer in the FunPay chat that the bonus was credited.

    Called only after a successful credit, so a chat without keys (a different
    product) never receives a bonus message. Failures stay in the log.
    """
    if not _config.get("notifyBuyer", True) or _config.get("dryRun"):
        return False
    if record.get("buyerNotified"):
        return False
    chat_id = record.get("chatId")
    if not chat_id:
        logger.warning("%s Заказ #%s: бонус начислен, но chatId не сохранён — сообщение покупателю не отправлено.",
                       LOGGER_PREFIX, order_id)
        return False
    text = str(_config.get("buyerMessage") or DEFAULT_CONFIG["buyerMessage"])
    try:
        c.send_message(chat_id, text, watermark=False)
    except Exception:
        logger.warning("%s Заказ #%s: бонус начислен, но сообщение покупателю не отправлено.",
                       LOGGER_PREFIX, order_id)
        logger.debug("TRACEBACK", exc_info=True)
        return False
    with _lock:
        record["buyerNotified"] = True
        record["buyerNotifiedAt"] = int(time.time())
        _save_data()
    logger.info("%s Заказ #%s: сообщение покупателю отправлено.", LOGGER_PREFIX, order_id)
    return True


def _reply(c: Cardinal, chat_id: Any, text: str) -> None:
    logger.info("%s %s", LOGGER_PREFIX, text)
    if chat_id is None or not getattr(c, "telegram", None):
        return
    try:
        c.telegram.bot.send_message(chat_id, text)
    except Exception:
        logger.warning("%s Не удалось отправить ответ в Telegram.", LOGGER_PREFIX)
        logger.debug("TRACEBACK", exc_info=True)


def _credit_record(c: Cardinal, record: dict[str, Any], order_id: str, review: Any,
                   notify: bool = True) -> int:
    if record.get("credited"):
        return 0

    secret = str(_config.get("adminSecret") or "")
    if not secret:
        logger.error(
            "%s Отзыв 5★ по заказу #%s, но adminSecret не задан в %s или FREEZERAI_ADMIN_SECRET.",
            LOGGER_PREFIX, order_id, CONFIG_PATH,
        )
        return 0

    entries = record.get("keys") or []
    count = len(entries)
    if not count:
        return 0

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
            status, body = _credit_key(
                entry["apiKey"], bonus, order_id, str(record.get("buyer") or ""),
            )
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

    if total_credited > 0 and notify:
        message = (
            f"FreezerAI: отзыв 5★ по заказу #{order_id}. "
            f"Начислено {total_credited:,} токенов на {count} ключ(ей).".replace(",", " ")
        )
        threading.Thread(target=_notify, args=(c, message), daemon=True).start()

    if total_credited > 0:
        # Never mention a bonus in a chat where no keys were found: that is a
        # different product and its buyer must not receive API-related messages.
        _notify_buyer(c, record, order_id)
    return total_credited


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

    _credit_record(c, record, order_id, review)


def _bonus_by_order_id(c: Cardinal, order_id: str, chat_id: Any = None) -> None:
    """Manual retry for a specific order: /bonus ORDER_ID."""
    try:
        order = c.account.get_order(order_id)
    except Exception as error:
        _reply(c, chat_id, f"Заказ #{order_id} не найден: {error}")
        return
    if order is None:
        _reply(c, chat_id, f"Заказ #{order_id} не найден.")
        return

    review = getattr(order, "review", None)
    if not review or getattr(review, "stars", None) != 5:
        _reply(c, chat_id, f"У заказа #{order_id} нет отзыва на 5★.")
        return

    with _lock:
        record = _data["orders"].get(order_id)
    if record is None:
        record = _recover_record(c, order)
    if record is None:
        _reply(c, chat_id, f"Ключи заказа #{order_id} не найдены.")
        return

    already_credited = int(record.get("totalCredited") or 0)
    credited = _credit_record(c, record, order_id, review, notify=False)
    if credited:
        _reply(c, chat_id, f"Заказ #{order_id}: начислено {credited:,} токенов.".replace(",", " "))
    elif already_credited:
        _reply(c, chat_id, f"Заказ #{order_id}: бонус уже начислен ({already_credited:,} токенов).".replace(",", " "))
    else:
        _reply(c, chat_id, f"Заказ #{order_id}: начислять нечего, смотри лог.")


def _is_authorized(tg: Any, message: Any) -> bool:
    user_id = getattr(getattr(message, "from_user", None), "id", None)
    authorized = getattr(tg, "authorized_users", None)
    if authorized is None:
        return True
    return user_id in authorized


def _num(value: Any) -> str:
    try:
        return f"{int(value or 0):,}".replace(",", " ")
    except (TypeError, ValueError):
        return "0"


def _percent(part: Any, total: Any, digits: int = 0) -> str:
    try:
        base = float(total or 0)
        value = float(part or 0) / base * 100 if base > 0 else 0.0
        return f"{value:.{digits}f}%".replace(".", ",")
    except (TypeError, ValueError):
        return "0%"


def _bar(part: Any, total: Any, width: int = 12) -> str:
    try:
        base = float(total or 0)
        ratio = max(0.0, min(1.0, float(part or 0) / base)) if base > 0 else 0.0
    except (TypeError, ValueError):
        ratio = 0.0
    filled = round(ratio * width)
    return "█" * filled + "░" * max(0, width - filled)


def _clock_ms(value: Any) -> str:
    try:
        moment = float(value or 0) / 1000 + 3 * 3600
        return time.strftime("%d.%m %H:%M", time.gmtime(moment))
    except (TypeError, ValueError, OSError):
        return "—"


def _stats_text(body: dict[str, Any]) -> str:
    total = body.get("total") or {}
    today = body.get("today") or {}
    requests = int(total.get("requests") or 0)
    charged = int(total.get("charged") or 0)
    lines = [
        "📊 FreezerAI · статистика",
        f"Срез: {_clock_ms(body.get('generatedAt'))} (МСК)",
        "",
        f"💰 Наши токены: {_num(charged)}",
        f"Реальные: {_num(total.get('real'))} · запросов: {_num(requests)} · средний чек: {_num(total.get('avgCharged'))}",
        f"Вход/выход: {_num(total.get('prompt'))} / {_num(total.get('completion'))}",
        f"Ошибки: {_num(total.get('errors'))} ({_percent(total.get('errors'), requests)}) · активных ключей: {_num(body.get('keyCount'))}",
        f"Сегодня: {_num(today.get('charged'))} токенов · {_num(today.get('requests'))} запросов",
        f"{_bar(today.get('charged'), charged or today.get('charged'), 18)} {_percent(today.get('charged'), charged)}",
        "",
        "📈 Расход по дням",
    ]
    for row in [day for day in (body.get("days") or []) if int(day.get("requests") or 0) > 0][-10:]:
        day = str(row.get("day") or "")
        short = f"{day[8:10]}.{day[5:7]}" if len(day) >= 10 else day
        lines.append(f"{short}  {_num(row.get('charged'))} токенов · {_num(row.get('requests'))} запросов")
    lines.extend(["", "🤖 Модели"])
    for model in (body.get("models") or [])[:8]:
        model_id = str(model.get("id") or "unknown")
        lines.append(
            f"{_bar(model.get('requests'), requests or 1, 8)} {model_id} — "
            f"{_num(model.get('requests'))} ({_percent(model.get('requests'), requests)}) · "
            f"{_num(model.get('charged'))} токенов"
        )
    keys = body.get("keys") or []
    if keys:
        lines.extend(["", "🔑 Топ ключей"])
        for key in keys[:6]:
            lines.append(f"{key.get('name')} — {_num(key.get('value'))} токенов")
    lines.extend(["", "📨 Последние запросы"])
    recent = body.get("recent") or []
    for index, entry in enumerate(recent[:10], 1):
        lines.append(
            f"{index}. {_clock_ms(entry.get('at'))} · {entry.get('model')} · {entry.get('key')} · "
            f"{_num(entry.get('charged'))} ток. · заказ {entry.get('orderId') or '—'} · "
            f"{entry.get('buyer') or '—'}"
        )
        if entry.get("text"):
            lines.append(f"   «{entry['text']}»")
    if not recent:
        lines.append("Журнал пока пуст.")
    return "\n".join(lines)


def _health_text(health: dict[str, Any]) -> str:
    if not health:
        return "🩺 API-доступ\nСостояние: ❔ нет данных."
    ok = health.get("ok") is True
    status = "✅ работает" if ok else "🔴 недоступен"
    lines = [
        "🩺 API-доступ",
        f"Состояние: {status}",
        f"Проверено: {_clock_ms(health.get('checkedAt'))} (МСК)",
        f"Задержка: {_num(health.get('latency'))} мс · HTTP {health.get('status') or '—'}",
        f"Модель пробы: {health.get('model') or 'deepseek-v4.1-flash'}",
    ]
    if health.get("error"):
        lines.append(f"Ошибка: {health['error']}")
    return "\n".join(lines)


def _reply_chunks(c: Cardinal, chat_id: Any, text: str, limit: int = 3800) -> None:
    """Cardinal's Telegram library sends plain text with a 4096-char ceiling."""
    parts = [text[offset:offset + limit] for offset in range(0, len(text), limit)] or [""]
    for index, part in enumerate(parts):
        if index:
            time.sleep(5)
        _reply(c, chat_id, part)


def _stats_command(c: Cardinal, tg: Any, message: Any) -> None:
    if not _is_authorized(tg, message):
        logger.warning("%s Команда /stats отклонена: пользователь не авторизован.", LOGGER_PREFIX)
        return
    chat_id = getattr(getattr(message, "chat", None), "id", None)
    secret = str(_config.get("adminSecret") or "")
    if not secret:
        _reply(c, chat_id, "adminSecret не настроен — статистика недоступна.")
        return
    try:
        status, body = _request_json(
            "GET", f"{_config['apiBase']}/api/admin/stats",
            headers={"x-admin-secret": secret},
        )
    except Exception as error:
        logger.warning("%s Не удалось получить статистику: %s", LOGGER_PREFIX, error)
        status, body = 0, {}
    if status != 200:
        _reply(c, chat_id, f"Статистика недоступна (HTTP {status or '—'}). Проверь adminSecret и Redis.")
        return
    _reply_chunks(c, chat_id, _stats_text(body))


def _status_command(c: Cardinal, tg: Any, message: Any) -> None:
    if not _is_authorized(tg, message):
        logger.warning("%s Команда /status отклонена: пользователь не авторизован.", LOGGER_PREFIX)
        return
    chat_id = getattr(getattr(message, "chat", None), "id", None)
    secret = str(_config.get("adminSecret") or "")
    if not secret:
        _reply(c, chat_id, "adminSecret не настроен — проверка недоступна.")
        return
    try:
        status, body = _request_json(
            "GET", f"{_config['apiBase']}/api/admin/health?force=1",
            headers={"x-admin-secret": secret},
        )
    except Exception as error:
        logger.warning("%s Не удалось проверить API: %s", LOGGER_PREFIX, error)
        status, body = 0, {}
    if status != 200:
        _reply(c, chat_id, f"Проверка недоступна (HTTP {status or '—'}).")
        return
    _reply_chunks(c, chat_id, _health_text(body.get("health") or {}))


def _backfill_meta(c: Cardinal) -> None:
    """Push order ID and buyer nickname for keys captured before this feature."""
    with _lock:
        if _data.get("metaBackfilled"):
            return
        orders = [(order_id, dict(record)) for order_id, record in _data["orders"].items()]
    secret = str(_config.get("adminSecret") or "")
    if not secret:
        return
    updated = 0
    for order_id, record in orders:
        keys = [entry.get("apiKey") for entry in record.get("keys") or [] if entry.get("apiKey")]
        if not keys:
            continue
        try:
            status, _ = _request_json(
                "POST", f"{_config['apiBase']}/api/admin/key-meta",
                {"keys": keys, "orderId": order_id, "buyer": record.get("buyer") or "", "source": "plugin"},
                headers={"x-admin-secret": secret},
            )
            if status == 200:
                updated += len(keys)
        except Exception:
            logger.debug("%s Не удалось записать метаданные заказа #%s.", LOGGER_PREFIX, order_id, exc_info=True)
    with _lock:
        _data["metaBackfilled"] = True
        _save_data()
    logger.info("%s Метаданные заказов отправлены: %s ключ(ей).", LOGGER_PREFIX, updated)


_ORDER_URL_RE = re.compile(r"orders/([A-Za-z0-9]{1,40})", re.IGNORECASE)


def _notice_command(c: Cardinal, tg: Any, message: Any) -> None:
    """Attach or remove FunPay order confirmation notices from the bot."""
    if not _is_authorized(tg, message):
        logger.warning("%s Команда /notice отклонена: пользователь не авторизован.", LOGGER_PREFIX)
        return

    chat_id = getattr(getattr(message, "chat", None), "id", None)
    lines = (getattr(message, "text", "") or "").strip().splitlines()
    head = (lines[0] if lines else "").split()
    command = head[0].lower().lstrip("/") if head else ""
    argument = " ".join(head[1:]).strip()
    match = _ORDER_URL_RE.search(argument)
    order_id = (match.group(1) if match else argument).lstrip("#").strip()
    secret = str(_config.get("adminSecret") or "")
    if not secret:
        _reply(c, chat_id, "adminSecret не настроен — напоминания недоступны.")
        return

    if command == "notice_off":
        if not order_id:
            _reply(c, chat_id, "Формат: /notice_off A1B2C3D4")
            return
        try:
            status, body = _request_json(
                "POST",
                f"{_config['apiBase']}/api/admin/notices/remove",
                {"orderId": order_id},
                headers={"x-admin-secret": secret},
            )
        except Exception:
            status, body = 0, {}
        if status == 200:
            _reply(c, chat_id, f"Заказ #{order_id}: снято напоминаний — {int(body.get('removed') or 0)}.")
        else:
            _reply(c, chat_id, "Не удалось снять напоминание. Попробуй позже.")
        return

    keys = extract_keys("\n".join(lines[1:]))
    if not order_id or not keys:
        _reply(
            c, chat_id,
            "Формат: /notice НОМЕР_ЗАКАЗА, затем ключи по одному в строке.\n"
            "Например:\n/notice A1B2C3D4\nsk-…",
        )
        return
    try:
        status, body = _request_json(
            "POST",
            f"{_config['apiBase']}/api/admin/notices",
            {"keys": keys, "orderId": order_id, "source": "plugin"},
            headers={"x-admin-secret": secret},
        )
    except Exception:
        status, body = 0, {}
    if status != 200:
        _reply(c, chat_id, "Не удалось прикрепить напоминание. Проверь ключи и номер заказа.")
        return
    attached = int(body.get("attached") or 0)
    missing = int(body.get("missing") or 0)
    text = f"Заказ #{order_id}: напоминание прикреплено к {attached} ключ(ам)."
    if missing:
        text += f"\nНе найдены: {missing}."
    _reply(c, chat_id, text + f"\nhttps://funpay.com/orders/{order_id}/")


def _register_telegram(c: Cardinal) -> None:
    tg = getattr(c, "telegram", None)
    if tg is None:
        return
    try:
        c.add_telegram_commands(UUID, [
            ("bonus", "Начислить бонус за отзыв по номеру заказа", True),
            ("notice", "Напоминание подтвердить заказ FunPay", True),
            ("notice_off", "Снять напоминание по номеру заказа", True),
            ("stats", "Статистика токенов, моделей и последних запросов", True),
            ("status", "Проверить доступность API-апстрима", True),
        ])
    except Exception:
        logger.debug("%s Не удалось зарегистрировать команды плагина.", LOGGER_PREFIX, exc_info=True)

    def handler(message: Any) -> None:
        # The bot can receive messages from strangers who know its username.
        # Only Cardinal's authorized Telegram users may trigger credits.
        if not _is_authorized(tg, message):
            logger.warning("%s Команда /bonus отклонена: пользователь не авторизован.", LOGGER_PREFIX)
            return
        text = (getattr(message, "text", "") or "").strip()
        parts = text.split()
        chat_id = getattr(getattr(message, "chat", None), "id", None)
        if len(parts) < 2:
            _reply(c, chat_id, "Формат: /bonus STA8GV64")
            return
        order_id = parts[1].lstrip("#").strip()
        threading.Thread(target=_bonus_by_order_id, args=(c, order_id, chat_id), daemon=True).start()

    try:
        tg.msg_handler(handler, func=lambda m: (getattr(m, "text", "") or "").strip().lower().startswith("/bonus"))
    except Exception:
        logger.warning("%s Не удалось подключить команду /bonus.", LOGGER_PREFIX)
        logger.debug("TRACEBACK", exc_info=True)

    def notice_handler(message: Any) -> None:
        threading.Thread(target=_notice_command, args=(c, tg, message), daemon=True).start()

    try:
        tg.msg_handler(notice_handler, func=lambda m: (getattr(m, "text", "") or "").strip().lower().startswith("/notice"))
    except Exception:
        logger.warning("%s Не удалось подключить команды /notice.", LOGGER_PREFIX)
        logger.debug("TRACEBACK", exc_info=True)

    def stats_handler(message: Any) -> None:
        threading.Thread(target=_stats_command, args=(c, tg, message), daemon=True).start()

    try:
        tg.msg_handler(stats_handler, func=lambda m: (getattr(m, "text", "") or "").strip().lower().startswith("/stats"))
    except Exception:
        logger.warning("%s Не удалось подключить команду /stats.", LOGGER_PREFIX)
        logger.debug("TRACEBACK", exc_info=True)

    def status_handler(message: Any) -> None:
        threading.Thread(target=_status_command, args=(c, tg, message), daemon=True).start()

    try:
        tg.msg_handler(status_handler, func=lambda m: (getattr(m, "text", "") or "").strip().lower().startswith("/status"))
    except Exception:
        logger.warning("%s Не удалось подключить команду /status.", LOGGER_PREFIX)
        logger.debug("TRACEBACK", exc_info=True)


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
    _register_telegram(c)
    logger.info(
        "%s v%s готов. API: %s, бонус: %s%%, заказов в памяти: %s, режим: %s.",
        LOGGER_PREFIX, VERSION, _config["apiBase"], _config["bonusPercent"],
        len(_data["orders"]), "dry-run" if _config.get("dryRun") else "live",
    )
    logger.info(
        "%s Напоминания о подтверждении заказов: %s.",
        LOGGER_PREFIX, "включены" if _config.get("notifyOrders", True) else "выключены",
    )


BIND_TO_PRE_INIT = [pre_init]
BIND_TO_POST_START = [start_backfill]
BIND_TO_POST_DELIVERY = [capture_delivery]
BIND_TO_ORDER_STATUS_CHANGED = [order_status_handler]
BIND_TO_NEW_MESSAGE = [review_handler]
BIND_TO_LAST_CHAT_MESSAGE_CHANGED = [review_handler]
