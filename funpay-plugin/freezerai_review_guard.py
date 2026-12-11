"""FreezerAI Review Guard for FunPay Cardinal.

A bad review is expensive: the buyer keeps the keys, keeps the money and the
rating stays on the lot. This plugin reacts to a new bad review by refunding the
order and blocking every FreezerAI key that was delivered for it.

Rules:

* only reviews at or below ``badReviewMaxStars`` (default 3) are handled;
* the refund is attempted first, keys are blocked only after a successful
  refund (``blockWhenRefundFails`` can override this);
* every order is processed once: a repeated event, a review edit or a plugin
  restart never refunds or blocks the same order twice;
* keys are recovered from the delivery record, ``order_secrets`` or the order
  chat, so the guard also works for orders delivered before it was installed;
* the plugin never modifies Cardinal core files.

Install: copy to the Cardinal ``plugins/`` directory and create
``storage/plugins/freezerai_review_guard.json`` (or set the environment
variables ``FREEZERAI_ADMIN_SECRET`` / ``ADMIN_CREDIT_SECRET``).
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
from typing import TYPE_CHECKING, Any

from FunPayAPI.common.enums import MessageTypes
from FunPayAPI.updater.events import LastChatMessageChangedEvent, NewMessageEvent

try:  # Cardinal ships FunPayAPI, but the plugin must import in tests too.
    from FunPayAPI.common.exceptions import RefundError
except Exception:  # pragma: no cover - only used without a Cardinal checkout
    try:
        from FunPayAPI.exceptions import RefundError
    except Exception:
        class RefundError(Exception):
            pass

if TYPE_CHECKING:
    from cardinal import Cardinal

NAME = "FreezerAI Review Guard"
VERSION = "1.0.0"
DESCRIPTION = (
    "За плохой отзыв автоматически возвращает деньги по заказу и блокирует "
    "все выданные FreezerAI ключи. Повторные события и изменения отзыва не "
    "приводят к повторному возврату. Ядро Cardinal не изменяется."
)
CREDITS = "FreezerAI"
UUID = "4b7d1e2a-9c3f-4a6b-8d5e-2f1a0c9b7e64"
SETTINGS_PAGE = False
BIND_TO_DELETE = None

logger = logging.getLogger("FPC.freezerai_review_guard")
LOGGER_PREFIX = "[FREEZERAI GUARD]"

CONFIG_PATH = os.path.join("storage", "plugins", "freezerai_review_guard.json")
DATA_PATH = os.path.join("storage", "plugins", "freezerai_review_guard_orders.json")

DEFAULT_CONFIG: dict[str, Any] = {
    "enabled": True,
    "apiBase": "https://freezerai.vercel.app",
    "adminSecret": "",
    "badReviewMaxStars": 3,
    "refundOnBadReview": True,
    "blockKeys": True,
    "blockWhenRefundFails": False,
    "dryRun": False,
    "notifyTelegram": True,
    "requestTimeout": 20,
}

KEY_RE = re.compile(r"(?<![A-Za-z0-9])sk-[A-Za-z0-9]{32}(?![A-Za-z0-9])")
ALREADY_REFUNDED_RE = re.compile(
    r"уже\s+(?:был\s+)?возвращ|already\s+(?:been\s+)?refund|повторн\w*\s+возврат",
    re.IGNORECASE,
)

_lock = threading.RLock()
_process_lock = threading.Lock()
_config: dict[str, Any] = dict(DEFAULT_CONFIG)
_data: dict[str, Any] = {"orders": {}}


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _mask_key(api_key: str) -> str:
    if not api_key or len(api_key) <= 12:
        return api_key
    return f"{api_key[:6]}…{api_key[-4:]}"


def _normalize_text(text: str | None) -> str:
    """Drop the invisible characters FunPay inserts into nicknames and text."""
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
        logger.warning("%s Не удалось прочитать %s, используется значение по умолчанию.",
                       LOGGER_PREFIX, path)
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

    secret = os.getenv("FREEZERAI_ADMIN_SECRET") or os.getenv("ADMIN_CREDIT_SECRET")
    if secret:
        _config["adminSecret"] = secret
    api_base = os.getenv("FREEZERAI_API_BASE")
    if api_base:
        _config["apiBase"] = api_base

    _config["apiBase"] = str(_config.get("apiBase") or DEFAULT_CONFIG["apiBase"]).rstrip("/")
    _config["adminSecret"] = str(_config.get("adminSecret") or "").strip()
    _config["enabled"] = bool(_config.get("enabled", True))
    _config["refundOnBadReview"] = bool(_config.get("refundOnBadReview", True))
    _config["blockKeys"] = bool(_config.get("blockKeys", True))
    _config["blockWhenRefundFails"] = bool(_config.get("blockWhenRefundFails", False))
    _config["dryRun"] = bool(_config.get("dryRun", False))
    _config["notifyTelegram"] = bool(_config.get("notifyTelegram", True))
    try:
        _config["badReviewMaxStars"] = min(5, max(1, int(_config.get("badReviewMaxStars", 3))))
    except (TypeError, ValueError):
        _config["badReviewMaxStars"] = 3
    try:
        _config["requestTimeout"] = max(1.0, float(_config.get("requestTimeout", 20)))
    except (TypeError, ValueError):
        _config["requestTimeout"] = 20.0

    if not os.path.exists(CONFIG_PATH):
        _save_json(CONFIG_PATH, {**DEFAULT_CONFIG, "adminSecret": _config["adminSecret"]})


def _load_data() -> None:
    global _data
    loaded = _load_json(DATA_PATH, {"orders": {}})
    orders = loaded.get("orders")
    _data = {"orders": orders if isinstance(orders, dict) else {}}


def _save_data() -> None:
    with _lock:
        if len(_data["orders"]) > 5000:
            ordered = sorted(_data["orders"].items(),
                             key=lambda item: item[1].get("reviewedAt", 0))
            for order_id, _ in ordered[:len(_data["orders"]) - 5000]:
                _data["orders"].pop(order_id, None)
        _save_json(DATA_PATH, _data)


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


def _order_status_name(order: Any) -> str:
    status = getattr(order, "status", None)
    return str(getattr(status, "name", status) or "").upper()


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


def _order_title(order: Any) -> str:
    for attribute in ("description", "title", "short_description", "full_description"):
        try:
            value = getattr(order, attribute, None)
        except Exception:
            value = None
        if value:
            return _normalize_text(value)
    return ""


def _keys_after_order_message(c: Cardinal, order: Any, ordered: list[Any]) -> list[str]:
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


def _recover_keys(c: Cardinal, order: Any) -> tuple[list[str], str]:
    order_id = str(getattr(order, "id", "") or "")
    if not order_id:
        return [], "none"
    keys = extract_keys("\n".join(str(item) for item in (getattr(order, "order_secrets", None) or [])))
    source = "secrets"
    if not keys:
        history = _history_messages(c, order)
        ordered = sorted(history, key=lambda message: getattr(message, "id", 0) or 0)
        keys = _keys_after_order_message(c, order, ordered)
        source = "anchor"
        if not keys:
            keys = _keys_by_title(c, order, ordered)
            source = "title"
        if not keys:
            every_key = extract_keys("\n".join(_message_text(message) for message in ordered))
            expected = int(getattr(order, "amount", 1) or 1)
            if every_key and len(every_key) == expected:
                keys = every_key
                source = "amount"
            elif every_key:
                logger.warning(
                    "%s Заказ #%s: в чате %s ключей, а в заказе %s. Блокировка отменена, "
                    "чтобы не забанить чужие ключи.",
                    LOGGER_PREFIX, order_id, len(every_key), expected,
                )
    return keys, source


# ---------------------------------------------------------------------------
# FreezerAI API and FunPay actions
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


def _block_keys(keys: list[str], order_id: str) -> dict[str, Any]:
    """Block every delivered key through the FreezerAI admin endpoint."""
    result: dict[str, Any] = {
        "status": "skipped",
        "updated": 0,
        "missing": [],
        "at": int(time.time()),
    }
    secret = str(_config.get("adminSecret") or "")
    if not _config.get("blockKeys", True):
        return result
    if not keys:
        result["status"] = "no-keys"
        return result
    if not secret:
        result["status"] = "failed"
        result["error"] = "adminSecret is not configured"
        return result
    try:
        status, body = _request_json(
            "POST",
            f"{_config['apiBase']}/api/admin/block",
            {"keys": list(keys), "reason": f"FunPay bad review, order #{order_id}"},
            headers={"x-admin-secret": secret},
        )
    except Exception as error:
        result["status"] = "failed"
        result["error"] = str(error)[:500]
        logger.error("%s Заказ #%s: блокировка ключей не удалась: %s",
                     LOGGER_PREFIX, order_id, error)
        logger.debug("TRACEBACK", exc_info=True)
        return result

    if status == 200 and body.get("ok") is True:
        result["status"] = "ok" if not body.get("missing") else "partial"
        result["updated"] = int(body.get("updated") or 0)
        result["missing"] = [str(item) for item in (body.get("missing") or [])]
        logger.info("%s Заказ #%s: заблокировано %s ключ(ей).",
                    LOGGER_PREFIX, order_id, result["updated"])
    else:
        result["status"] = "failed"
        result["error"] = str(body.get("error") or body)[:500]
        logger.error("%s Заказ #%s: блокировка ключей отклонена (HTTP %s): %s",
                     LOGGER_PREFIX, order_id, status, result["error"])
    return result


def _refund_order(c: Cardinal, order: Any) -> dict[str, Any]:
    """Refund the FunPay order. The call is guarded so it is never repeated."""
    order_id = str(getattr(order, "id", "") or "")
    result: dict[str, Any] = {"status": "skipped", "at": int(time.time())}
    if not _config.get("refundOnBadReview", True):
        return result
    status = _order_status_name(order)
    if status in {"REFUNDED", "PARTIALLY_REFUNDED"}:
        result["status"] = "already"
        return result
    try:
        c.account.refund(order_id)
        result["status"] = "ok"
        logger.info("%s Заказ #%s: возврат средств оформлен.", LOGGER_PREFIX, order_id)
    except RefundError as error:
        message = str(getattr(error, "error_message", None) or getattr(error, "message", "") or error)
        if ALREADY_REFUNDED_RE.search(message):
            result["status"] = "already"
            logger.info("%s Заказ #%s: возврат уже был оформлен.", LOGGER_PREFIX, order_id)
        else:
            result["status"] = "failed"
            result["error"] = message[:500]
            logger.error("%s Заказ #%s: возврат не удался: %s", LOGGER_PREFIX, order_id, message)
    except Exception as error:
        message = str(error)
        if ALREADY_REFUNDED_RE.search(message):
            result["status"] = "already"
            logger.info("%s Заказ #%s: возврат уже был оформлен.", LOGGER_PREFIX, order_id)
        else:
            result["status"] = "failed"
            result["error"] = message[:500]
            logger.error("%s Заказ #%s: возврат не удался: %s", LOGGER_PREFIX, order_id, message)
            logger.debug("TRACEBACK", exc_info=True)
    return result


def _notify(c: Cardinal, text: str) -> None:
    if not _config.get("notifyTelegram", True) or not getattr(c, "telegram", None):
        return
    try:
        c.telegram.send_notification(text)
    except Exception:
        logger.debug("%s Не удалось отправить уведомление в Telegram.",
                     LOGGER_PREFIX, exc_info=True)


# ---------------------------------------------------------------------------
# Review processing
# ---------------------------------------------------------------------------

def _process_review(c: Cardinal, obj: Any) -> None:
    try:
        order = c.get_order_from_object(obj)
    except Exception:
        logger.warning("%s Не удалось получить заказ по сообщению с отзывом.", LOGGER_PREFIX)
        logger.debug("TRACEBACK", exc_info=True)
        return
    if order is not None:
        _process_order(c, order)


def _process_order(c: Cardinal, order: Any) -> None:
    with _process_lock:
        _process_order_locked(c, order)


def _process_order_locked(c: Cardinal, order: Any) -> None:
    if not _config.get("enabled", True):
        return
    if order is None:
        return

    order_id = str(getattr(order, "id", "") or "")
    review = getattr(order, "review", None)
    if not order_id or not review:
        return
    try:
        stars = int(getattr(review, "stars", 0) or 0)
    except (TypeError, ValueError):
        stars = 0
    if stars < 1 or stars > int(_config["badReviewMaxStars"]):
        return

    with _lock:
        record = _data["orders"].get(order_id) or {}
        refund = record.get("refund") or {}
        blocked = record.get("block") or {}
        # A successful refund is final: a later review edit must not refund again.
        if refund.get("status") in {"ok", "already"} and (
            not _config.get("blockKeys", True) or blocked.get("status") in {"ok", "partial", "no-keys"}
        ):
            return
        record = dict(record)

    record.update({
        "orderId": order_id,
        "buyer": str(getattr(order, "buyer_username", "") or ""),
        "chatId": getattr(order, "chat_id", None),
        "title": _order_title(order),
        "reviewStars": stars,
        "reviewText": str(getattr(review, "text", "") or "")[:1000],
        "reviewedAt": int(time.time()),
    })

    keys = [entry.get("apiKey") for entry in (record.get("keys") or []) if entry.get("apiKey")]
    if not keys:
        keys, source = _recover_keys(c, order)
        record["keySource"] = source
    record["keys"] = [{"apiKey": key} for key in keys]

    if _config.get("dryRun"):
        record["refund"] = {"status": "dry-run", "at": int(time.time())}
        record["block"] = {"status": "dry-run", "at": int(time.time())}
        logger.info("%s DRY-RUN: заказ #%s, отзыв %s★, ключей %s.",
                    LOGGER_PREFIX, order_id, stars, len(keys))
        _notify(c, f"{LOGGER_PREFIX} DRY-RUN: заказ #{order_id}, отзыв {stars}★, "
                  f"ключей к блокировке: {len(keys)}.")
        with _lock:
            _data["orders"][order_id] = record
            _save_data()
        return

    with _lock:
        previous = dict((_data["orders"].get(order_id) or {}).get("refund") or {})
    if previous.get("status") in {"ok", "already"}:
        # The refund is final. Only a failed block may still need a retry.
        refund = previous
    else:
        refund = _refund_order(c, order)
    record["refund"] = refund

    if refund["status"] in {"ok", "already"} or _config.get("blockWhenRefundFails"):
        record["block"] = _block_keys(keys, order_id)
    else:
        record["block"] = {
            "status": "waiting-refund",
            "at": int(time.time()),
            "reason": "refund failed; keys stay active",
        }

    with _lock:
        _data["orders"][order_id] = record
        _save_data()

    refund_text = {
        "ok": "возврат оформлен",
        "already": "возврат уже был",
        "failed": f"возврат не удался: {refund.get('error', '')}",
        "skipped": "возврат отключён",
    }.get(refund.get("status"), refund.get("status", "?"))
    block = record.get("block") or {}
    block_text = {
        "ok": f"заблокировано ключей: {block.get('updated', 0)}",
        "partial": f"заблокировано {block.get('updated', 0)}, не найдено {len(block.get('missing') or [])}",
        "no-keys": "ключи не найдены",
        "waiting-refund": "ключи оставлены активными до возврата",
        "failed": f"блокировка не удалась: {block.get('error', '')}",
        "skipped": "блокировка отключена",
    }.get(block.get("status"), block.get("status", "?"))
    _notify(
        c,
        f"{LOGGER_PREFIX} Плохой отзыв {stars}★ по заказу #{order_id} "
        f"({record.get('buyer') or 'покупатель'}).\n"
        f"Возврат: {refund_text}.\nБлокировка: {block_text}.",
    )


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


# ---------------------------------------------------------------------------
# Telegram retry command
# ---------------------------------------------------------------------------

def _is_authorized(tg: Any, message: Any) -> bool:
    user_id = getattr(getattr(message, "from_user", None), "id", None)
    authorized = getattr(tg, "authorized_users", None)
    if authorized is None:
        return True
    return user_id in authorized


def _retry_command(c: Cardinal, tg: Any, message: Any) -> None:
    if not _is_authorized(tg, message):
        return
    text = (getattr(message, "text", "") or "").strip()
    parts = text.split()
    if len(parts) < 2:
        tg.bot.send_message(message.chat.id, "Использование: /refundguard ORDER_ID")
        return
    order_id = parts[1].lstrip("#")
    try:
        order = c.account.get_order(order_id)
    except Exception as error:
        tg.bot.send_message(message.chat.id, f"Заказ #{order_id} не найден: {error}")
        return
    if order is None:
        tg.bot.send_message(message.chat.id, f"Заказ #{order_id} не найден.")
        return

    with _lock:
        record = _data["orders"].get(order_id) or {}
        refund = record.get("refund") or {}
    if refund.get("status") in {"ok", "already"}:
        tg.bot.send_message(
            message.chat.id,
            f"Заказ #{order_id}: возврат уже оформлен, повторно не делаю.",
        )
        return

    threading.Thread(target=_process_order, args=(c, order), daemon=True).start()
    tg.bot.send_message(message.chat.id, f"Заказ #{order_id}: запустил проверку и возврат.")


def _register_telegram(c: Cardinal) -> None:
    tg = getattr(c, "telegram", None)
    if tg is None:
        return
    try:
        tg.msg_handler(
            lambda message: threading.Thread(
                target=_retry_command, args=(c, tg, message), daemon=True
            ).start(),
            func=lambda m: (getattr(m, "text", "") or "").strip().lower().startswith("/refundguard"),
        )
    except Exception:
        logger.warning("%s Не удалось подключить команду /refundguard.", LOGGER_PREFIX)
        logger.debug("TRACEBACK", exc_info=True)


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
        "%s v%s готов. Плохой отзыв: 1-%s★. Возврат: %s, блокировка: %s, режим: %s.",
        LOGGER_PREFIX, VERSION, _config["badReviewMaxStars"],
        "вкл" if _config.get("refundOnBadReview") else "выкл",
        "вкл" if _config.get("blockKeys") else "выкл",
        "dry-run" if _config.get("dryRun") else "live",
    )


BIND_TO_PRE_INIT = [pre_init]
BIND_TO_NEW_MESSAGE = [review_handler]
BIND_TO_LAST_CHAT_MESSAGE_CHANGED = [review_handler]
