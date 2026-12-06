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

    def get_order_from_object(self, obj):
        return self.order


def record_with_keys(keys, initial_balance=1_000_000):
    return {
        "orderId": "123",
        "buyer": "buyer",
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
        def credit(api_key, tokens, order_id):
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

    def test_four_stars_is_ignored(self):
        keys = ["sk-" + "A" * 32]
        plugin._data = {"orders": {"123": record_with_keys(keys)}}
        self.install_credit()

        plugin._process_review_locked(FakeCardinal(FakeOrder(stars=4)), object())

        self.assertEqual(self.credits, [])
        self.assertFalse(plugin._data["orders"]["123"]["credited"])


if __name__ == "__main__":
    unittest.main()
