"""Self-contained tests for the FreezerAI FunPay Cardinal plugin.

Run from this directory:
    python -m unittest -v test_plugin.py

The test stubs the small FunPayAPI surface used by the plugin, so it does not
need a running Cardinal instance.
"""

from __future__ import annotations

import os
import sys
import types
import unittest

# Stub FunPayAPI so the plugin can be imported without the Cardinal checkout.
funpayapi = types.ModuleType("FunPayAPI")
common = types.ModuleType("FunPayAPI.common")
enums = types.ModuleType("FunPayAPI.common.enums")


class MessageTypes:
    NEW_FEEDBACK = 3
    FEEDBACK_CHANGED = 4


enums.MessageTypes = MessageTypes
updater = types.ModuleType("FunPayAPI.updater")
events = types.ModuleType("FunPayAPI.updater.events")


class NewMessageEvent:
    pass


class LastChatMessageChangedEvent:
    pass


events.NewMessageEvent = NewMessageEvent
events.LastChatMessageChangedEvent = LastChatMessageChangedEvent
funpayapi.common = common
funpayapi.updater = updater
common.enums = enums
updater.events = events
sys.modules["FunPayAPI"] = funpayapi
sys.modules["FunPayAPI.common"] = common
sys.modules["FunPayAPI.common.enums"] = enums
sys.modules["FunPayAPI.updater"] = updater
sys.modules["FunPayAPI.updater.events"] = events

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import freezerai_review_bonus as plugin  # noqa: E402


class FakeReview:
    def __init__(self, stars=5, text="Отлично"):
        self.stars = stars
        self.text = text


class FakeOrder:
    def __init__(self, order_id="123", title="1 000 000 токенов", stars=5, amount=1):
        self.id = order_id
        self.description = title
        self.title = title
        self.amount = amount
        self.buyer_username = "buyer"
        self.chat_id = "users-1-2"
        self.order_secrets = []
        self.review = FakeReview(stars)


class FakeCardinal:
    def __init__(self, order):
        self.order = order
        self.telegram = None
        self.messages = []

    def get_order_from_object(self, obj):
        return self.order

    def send_message(self, chat_id, text, **kwargs):
        self.messages.append((chat_id, text))


def record_with_keys(keys, initial_balance=1_000_000):
    return {
        "orderId": "123",
        "buyer": "buyer",
        "chatId": "users-1-2",
        "title": "1 000 000 токенов",
        "amount": 1,
        "keys": [
            {"apiKey": key, "initialBalance": initial_balance, "credited": False, "creditedTokens": 0}
            for key in keys
        ],
        "deliveredAt": 1,
        "credited": False,
        "totalCredited": 0,
    }


class ParserTests(unittest.TestCase):
    def test_extracts_only_full_keys_once(self):
        first = "sk-" + "A" * 32
        second = "sk-" + "b" * 32
        text = f"Ключ 1: {first}\nКлюч 2: {second}\nПовтор: {first}\nМусор: sk-123"
        self.assertEqual(plugin.extract_keys(text), [first, second])

    def test_parses_russian_token_amounts(self):
        cases = {
            "Fable 5.2 GPT-6.2 GLM 5.3 | 1 000 000 токенов": 1_000_000,
            "1.000.000 токенов": 1_000_000,
            "1,000,000 tokens": 1_000_000,
            "500к токенов": 500_000,
            "1.5кк токенов": 1_500_000,
            "2 млн токенов": 2_000_000,
            "10 ключей по 1 000 000 токенов": 1_000_000,
            "1 000 000": 1_000_000,
        }
        for text, expected in cases.items():
            self.assertEqual(plugin.parse_token_amount(text), expected, text)

    def test_does_not_treat_model_versions_as_tokens(self):
        self.assertEqual(plugin.parse_token_amount("Fable 5.2 GPT-6.2 GLM 5.3"), 0)
        self.assertEqual(plugin.parse_token_amount(""), 0)
        self.assertEqual(plugin.parse_token_amount(None), 0)

    def test_ignores_funpay_invisible_separators_inside_keys(self):
        first = "sk-" + "A" * 32
        second = "sk-" + "b" * 32
        broken_first = "sk-" + "\u2063".join(first[3:])
        text = f"\u2061Ключ 1: {broken_first}\n\u2061Ключ 2: {second}"
        self.assertEqual(plugin.extract_keys(text), [first, second])

    def test_normalizes_narrow_spaces_in_amounts(self):
        self.assertEqual(plugin.parse_token_amount("1\u202f000\u202f000 токенов"), 1_000_000)
        self.assertEqual(plugin.parse_token_amount("1\u00a0000\u00a0000 токенов"), 1_000_000)


class FakeMessage:
    def __init__(self, message_id, text, author_id=1, by_bot=True, author="seller"):
        self.id = message_id
        self.text = text
        self.author_id = author_id
        self.by_bot = by_bot
        self.author = author

    def __str__(self):
        return self.text or ""


class FakeAccount:
    def __init__(self, pages, account_id=1, username="seller"):
        self.pages = pages
        self.id = account_id
        self.username = username
        self.calls = []

    def get_chat_history(self, chat_id, last_message_id=None, interlocutor_username=None, from_id=0):
        self.calls.append((chat_id, last_message_id, interlocutor_username))
        if last_message_id is None:
            return list(self.pages.get("latest", []))
        return list(self.pages.get(last_message_id, []))


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        self.old_config = dict(plugin._config)
        self.old_data = plugin._data
        self.old_save = plugin._save_data
        plugin._config = {**plugin.DEFAULT_CONFIG, "adminSecret": "test-secret", "notifyTelegram": False}
        plugin._data = {"orders": {}}
        plugin._save_data = lambda: None

    def tearDown(self):
        plugin._config = self.old_config
        plugin._data = self.old_data
        plugin._save_data = self.old_save

    def test_recovery_scans_older_pages_and_uses_title_balance(self):
        first = "sk-" + "A" * 32
        second = "sk-" + "B" * 32
        broken = "sk-" + "\u2063".join(first[3:])
        latest = [FakeMessage(150, "Спасибо за покупку!")]
        older = [
            FakeMessage(89, "Покупатель buyer оплатил заказ #123. ChatGPT, Токены"),
            FakeMessage(90, f"Ваши ключи:\n{broken}\n{second}"),
            FakeMessage(91, "Проверьте баланс в кабинете."),
        ]
        account = FakeAccount({"latest": latest, 150: older})
        cardinal = FakeCardinal(FakeOrder(title="1 МЛН ТОКЕНОВ | 2 шт.", amount=2))
        cardinal.account = account

        record = plugin._recover_record(cardinal, cardinal.order)

        self.assertIsNotNone(record)
        self.assertEqual([entry["apiKey"] for entry in record["keys"]], [first, second])
        self.assertEqual([entry["initialBalance"] for entry in record["keys"]], [1_000_000, 1_000_000])
        self.assertEqual(record["source"], "recovered")
        self.assertEqual(record["recoveryMethod"], "anchor")
        self.assertEqual(account.calls[0][1], None)
        self.assertEqual(account.calls[1][1], 150)

    def test_recovery_ignores_keys_of_previous_orders(self):
        old_key = "sk-" + "D" * 32
        first = "sk-" + "A" * 32
        second = "sk-" + "B" * 32
        history = [
            FakeMessage(10, "Покупатель buyer оплатил заказ #OLD. ChatGPT, Токены"),
            FakeMessage(11, f"Ваш ключ:\n{old_key}"),
            FakeMessage(20, "Покупатель buyer оплатил заказ #123. ChatGPT, Токены"),
            FakeMessage(21, f"Вы приобрели «1 МЛН ТОКЕНОВ, 2 шт.»:\n{first}\n{second}"),
            FakeMessage(22, "Другая информация."),
            FakeMessage(23, "Спасибо!", author_id=999, by_bot=False, author="buyer"),
        ]
        account = FakeAccount({"latest": history})
        cardinal = FakeCardinal(FakeOrder(title="1 МЛН ТОКЕНОВ | 2 шт.", amount=2))
        cardinal.account = account

        record = plugin._recover_record(cardinal, cardinal.order)

        self.assertIsNotNone(record)
        self.assertEqual([entry["apiKey"] for entry in record["keys"]], [first, second])
        self.assertEqual(record["recoveryMethod"], "anchor")

    def test_recovery_refuses_ambiguous_key_count(self):
        history = [
            FakeMessage(10, f"Ключ:\n{'sk-' + 'D' * 32}"),
            FakeMessage(11, f"Ключ:\n{'sk-' + 'E' * 32}"),
        ]
        account = FakeAccount({"latest": history})
        cardinal = FakeCardinal(FakeOrder(title="1 МЛН ТОКЕНОВ", amount=1))
        cardinal.account = account

        record = plugin._recover_record(cardinal, cardinal.order)

        self.assertIsNone(record)
        self.assertEqual(plugin._data["orders"], {})

    def test_recovery_falls_back_to_all_messages_when_seller_filter_fails(self):
        key = "sk-" + "C" * 32
        message = FakeMessage(10, f"Ключ: {key}", author_id=999, by_bot=False, author="unknown")
        account = FakeAccount({"latest": [message]})
        cardinal = FakeCardinal(FakeOrder(title="1 000 000 токенов"))
        cardinal.account = account

        record = plugin._recover_record(cardinal, cardinal.order)

        self.assertIsNotNone(record)
        self.assertEqual(record["keys"][0]["apiKey"], key)
        self.assertEqual(record["keys"][0]["initialBalance"], 1_000_000)


class TelegramGuardTests(unittest.TestCase):
    def test_only_authorized_users_can_run_bonus(self):
        class Telegram:
            authorized_users = {1}

        class Message:
            def __init__(self, user_id):
                self.from_user = types.SimpleNamespace(id=user_id)

        self.assertTrue(plugin._is_authorized(Telegram(), Message(1)))
        self.assertFalse(plugin._is_authorized(Telegram(), Message(2)))
        # If Cardinal does not expose the list, keep the previous behaviour.
        self.assertTrue(plugin._is_authorized(object(), Message(2)))


class BonusTests(unittest.TestCase):
    def setUp(self):
        self.old_config = dict(plugin._config)
        self.old_data = plugin._data
        self.old_save = plugin._save_data
        self.old_credit = plugin._credit_key
        plugin._config = {
            **plugin.DEFAULT_CONFIG,
            "adminSecret": "test-secret",
            "bonusPercent": 10,
            "dryRun": False,
            "minBonusTokens": 1,
            "notifyTelegram": False,
        }
        plugin._save_data = lambda: None
        self.credits = []

    def tearDown(self):
        plugin._config = self.old_config
        plugin._data = self.old_data
        plugin._save_data = self.old_save
        plugin._credit_key = self.old_credit

    def install_credit(self):
        def credit(api_key, tokens, order_id, buyer=""):
            self.credits.append((api_key, tokens, order_id))
            return 200, {"ok": True, "balance": 1_000_000 + tokens}

        plugin._credit_key = credit

    def test_five_star_review_splits_bonus_across_keys(self):
        keys = ["sk-" + "A" * 32, "sk-" + "B" * 32]
        plugin._data = {"orders": {"123": record_with_keys(keys)}}
        self.install_credit()

        plugin._process_review_locked(FakeCardinal(FakeOrder()), object())

        self.assertEqual(self.credits, [(keys[0], 50_000, "123"), (keys[1], 50_000, "123")])
        record = plugin._data["orders"]["123"]
        self.assertTrue(record["credited"])
        self.assertEqual(record["totalCredited"], 100_000)
        self.assertTrue(all(entry["credited"] for entry in record["keys"]))

    def test_ten_keys_receive_one_percent_each(self):
        keys = [f"sk-{index:032d}" for index in range(10)]
        plugin._data = {"orders": {"123": record_with_keys(keys)}}
        self.install_credit()

        plugin._process_review_locked(FakeCardinal(FakeOrder(amount=10)), object())

        self.assertEqual([amount for _, amount, _ in self.credits], [10_000] * 10)
        self.assertEqual(plugin._data["orders"]["123"]["totalCredited"], 100_000)

    def test_review_is_credited_only_once(self):
        keys = ["sk-" + "A" * 32]
        plugin._data = {"orders": {"123": record_with_keys(keys)}}
        self.install_credit()

        plugin._process_review_locked(FakeCardinal(FakeOrder()), object())
        plugin._process_review_locked(FakeCardinal(FakeOrder()), object())

        self.assertEqual(self.credits, [(keys[0], 100_000, "123")])

    def test_buyer_gets_one_bonus_message(self):
        keys = ["sk-" + "A" * 32, "sk-" + "B" * 32]
        plugin._data = {"orders": {"123": record_with_keys(keys)}}
        self.install_credit()
        cardinal = FakeCardinal(FakeOrder())

        plugin._process_review_locked(cardinal, object())
        plugin._process_review_locked(cardinal, object())

        self.assertEqual(
            cardinal.messages,
            [("users-1-2", "🎁 Бонус за хороший отзыв начислен!")],
        )
        self.assertTrue(plugin._data["orders"]["123"]["buyerNotified"])

    def test_no_buyer_message_when_keys_missing(self):
        plugin._data = {"orders": {}}
        self.install_credit()
        old_recover = plugin._recover_record
        plugin._recover_record = lambda cardinal, order: None
        cardinal = FakeCardinal(FakeOrder())
        try:
            plugin._process_review_locked(cardinal, object())
        finally:
            plugin._recover_record = old_recover

        self.assertEqual(self.credits, [])
        self.assertEqual(cardinal.messages, [])

    def test_buyer_message_can_be_disabled(self):
        keys = ["sk-" + "A" * 32]
        plugin._data = {"orders": {"123": record_with_keys(keys)}}
        plugin._config["notifyBuyer"] = False
        self.install_credit()
        cardinal = FakeCardinal(FakeOrder())

        plugin._process_review_locked(cardinal, object())

        self.assertEqual(self.credits, [(keys[0], 100_000, "123")])
        self.assertEqual(cardinal.messages, [])

    def test_four_stars_is_ignored(self):
        keys = ["sk-" + "A" * 32]
        plugin._data = {"orders": {"123": record_with_keys(keys)}}
        self.install_credit()

        plugin._process_review_locked(FakeCardinal(FakeOrder(stars=4)), object())

        self.assertEqual(self.credits, [])
        self.assertFalse(plugin._data["orders"]["123"]["credited"])


class NoticeTests(unittest.TestCase):
    def setUp(self):
        self.old_config = dict(plugin._config)
        self.old_data = plugin._data
        self.old_save = plugin._save_data
        self.old_request = plugin._request_json
        plugin._config = {
            **plugin.DEFAULT_CONFIG,
            "adminSecret": "test-secret",
            "notifyOrders": True,
            "dryRun": False,
        }
        plugin._save_data = lambda: None
        self.calls = []

    def tearDown(self):
        plugin._config = self.old_config
        plugin._data = self.old_data
        plugin._save_data = self.old_save
        plugin._request_json = self.old_request

    def test_attach_notice_sends_order_and_keys(self):
        keys = ["sk-" + "A" * 32, "sk-" + "B" * 32]
        plugin._data = {"orders": {"A1B2C3D4": record_with_keys(keys)}}

        def fake_request(method, url, payload=None, headers=None):
            self.calls.append((method, url, payload, headers))
            return 200, {"ok": True, "attached": len(keys)}

        plugin._request_json = fake_request
        order = FakeOrder(order_id="A1B2C3D4")

        self.assertTrue(plugin._attach_notice(order, keys, retries=1))
        self.assertEqual(len(self.calls), 1)
        method, url, payload, headers = self.calls[0]
        self.assertEqual(method, "POST")
        self.assertTrue(url.endswith("/api/admin/notices"))
        self.assertEqual(payload["orderId"], "A1B2C3D4")
        self.assertEqual(payload["keys"], keys)
        self.assertEqual(headers["x-admin-secret"], "test-secret")
        self.assertTrue(plugin._data["orders"]["A1B2C3D4"]["noticeActive"])

    def test_closed_order_removes_notice_through_admin_route(self):
        plugin._data = {"orders": {"A1B2C3D4": {**record_with_keys([]), "noticeActive": True}}}
        calls = []

        def fake_request(method, url, payload=None, headers=None):
            calls.append((method, url, payload))
            return 200, {"ok": True, "removed": 1}

        plugin._request_json = fake_request
        order = FakeOrder(order_id="A1B2C3D4")
        order.status = types.SimpleNamespace(name="CLOSED")

        self.assertTrue(plugin._remove_notice("A1B2C3D4", retries=1))
        self.assertTrue(calls[0][1].endswith("/api/admin/notices/remove"))
        self.assertEqual(calls[0][2], {"orderId": "A1B2C3D4"})
        self.assertFalse(plugin._data["orders"]["A1B2C3D4"]["noticeActive"])

    def test_notifications_can_be_disabled(self):
        plugin._config["notifyOrders"] = False
        order = FakeOrder(order_id="A1B2C3D4")
        self.assertFalse(plugin._attach_notice(order, ["sk-" + "A" * 32], retries=1))

    def test_notice_bot_command_attaches_keys(self):
        calls = []
        replies = []

        def fake_request(method, url, payload=None, headers=None):
            calls.append((method, url, payload, headers))
            return 200, {"ok": True, "attached": 2, "missing": 1}

        plugin._request_json = fake_request
        original_reply = plugin._reply
        plugin._reply = lambda c, chat_id, text: replies.append(text)
        try:
            keys = ["sk-" + "A" * 32, "sk-" + "B" * 32]
            message = types.SimpleNamespace(
                text="/notice A1B2C3D4\n" + "\n".join(keys),
                chat=types.SimpleNamespace(id=7),
            )
            plugin._notice_command(object(), None, message)
        finally:
            plugin._reply = original_reply

        self.assertEqual(len(calls), 1)
        method, url, payload, headers = calls[0]
        self.assertEqual(method, "POST")
        self.assertTrue(url.endswith("/api/admin/notices"))
        self.assertEqual(payload["orderId"], "A1B2C3D4")
        self.assertEqual(payload["keys"], keys)
        self.assertEqual(headers["x-admin-secret"], "test-secret")
        self.assertIn("прикреплено к 2 ключ", replies[0])

    def test_notice_bot_command_removes_by_order(self):
        calls = []
        replies = []
        plugin._request_json = lambda method, url, payload=None, headers=None: (
            calls.append((url, payload)) or (200, {"ok": True, "removed": 3})
        )
        original_reply = plugin._reply
        plugin._reply = lambda c, chat_id, text: replies.append(text)
        try:
            message = types.SimpleNamespace(
                text="/notice_off A1B2C3D4",
                chat=types.SimpleNamespace(id=7),
            )
            plugin._notice_command(object(), None, message)
        finally:
            plugin._reply = original_reply

        self.assertTrue(calls[0][0].endswith("/api/admin/notices/remove"))
        self.assertEqual(calls[0][1], {"orderId": "A1B2C3D4"})
        self.assertIn("снято напоминаний — 3", replies[0])


if __name__ == "__main__":
    unittest.main()
