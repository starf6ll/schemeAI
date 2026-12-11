"""Tests for the FreezerAI Review Guard plugin.

Run from this directory:
    python -m unittest -v test_review_guard.py
"""

from __future__ import annotations

import os
import sys
import types
import unittest

# Stub the small FunPayAPI surface the plugin imports.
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
exceptions = types.ModuleType("FunPayAPI.exceptions")


class RefundError(Exception):
    def __init__(self, message="refund failed"):
        super().__init__(message)
        self.message = message


exceptions.RefundError = RefundError
funpayapi.common = common
funpayapi.updater = updater
funpayapi.exceptions = exceptions
common.enums = enums
updater.events = events
sys.modules["FunPayAPI"] = funpayapi
sys.modules["FunPayAPI.common"] = common
sys.modules["FunPayAPI.common.enums"] = enums
sys.modules["FunPayAPI.updater"] = updater
sys.modules["FunPayAPI.updater.events"] = events
sys.modules["FunPayAPI.exceptions"] = exceptions

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import freezerai_review_guard as plugin  # noqa: E402


class FakeReview:
    def __init__(self, stars=1, text="Плохо"):
        self.stars = stars
        self.text = text


class FakeStatus:
    def __init__(self, name):
        self.name = name


class FakeOrder:
    def __init__(self, order_id="123", stars=1, keys=None, status="CLOSED"):
        self.id = order_id
        self.description = "1 000 000 токенов"
        self.title = self.description
        self.amount = len(keys or []) or 1
        self.buyer_username = "buyer"
        self.chat_id = "users-1-2"
        self.order_secrets = list(keys or [])
        self.review = FakeReview(stars)
        self.status = FakeStatus(status)


class FakeAccount:
    def __init__(self):
        self.refunds = []
        self.fail = False
        self.id = 1
        self.username = "seller"

    def refund(self, order_id):
        if self.fail:
            raise RefundError("Недостаточно средств")
        self.refunds.append(order_id)

    def get_chats(self):
        return {}

    def get_chat_history(self, chat_id, last_message_id=None, interlocutor_username=None):
        return []


class FakeCardinal:
    def __init__(self, order):
        self.order = order
        self.account = FakeAccount()
        self.telegram = None

    def get_order_from_object(self, obj):
        return self.order


def key(char):
    return "sk-" + char * 32


class GuardTests(unittest.TestCase):
    def setUp(self):
        self.old_config = dict(plugin._config)
        self.old_data = plugin._data
        self.old_save = plugin._save_data
        self.old_request = plugin._request_json
        plugin._config = {
            **plugin.DEFAULT_CONFIG,
            "adminSecret": "test-secret",
            "notifyTelegram": False,
        }
        plugin._data = {"orders": {}}
        plugin._save_data = lambda: None
        self.blocked = []

        def request(method, url, payload=None, headers=None):
            self.blocked.append((url, payload))
            return 200, {"ok": True, "updated": len(payload.get("keys") or []), "missing": []}

        plugin._request_json = request

    def tearDown(self):
        plugin._config = self.old_config
        plugin._data = self.old_data
        plugin._save_data = self.old_save
        plugin._request_json = self.old_request

    def test_good_review_changes_nothing(self):
        order = FakeOrder(stars=5, keys=[key("A")])
        cardinal = FakeCardinal(order)

        plugin._process_order(cardinal, order)

        self.assertEqual(cardinal.account.refunds, [])
        self.assertEqual(self.blocked, [])
        self.assertEqual(plugin._data["orders"], {})

    def test_bad_review_refunds_and_blocks_every_key(self):
        order = FakeOrder(stars=2, keys=[key("A"), key("B")])
        cardinal = FakeCardinal(order)

        plugin._process_order(cardinal, order)

        self.assertEqual(cardinal.account.refunds, ["123"])
        self.assertEqual(len(self.blocked), 1)
        _, payload = self.blocked[0]
        self.assertEqual(payload["keys"], [key("A"), key("B")])
        record = plugin._data["orders"]["123"]
        self.assertEqual(record["reviewStars"], 2)
        self.assertEqual(record["refund"]["status"], "ok")
        self.assertEqual(record["block"]["status"], "ok")
        self.assertEqual(record["block"]["updated"], 2)

    def test_repeated_event_never_refunds_twice(self):
        order = FakeOrder(stars=1, keys=[key("A")])
        cardinal = FakeCardinal(order)

        plugin._process_order(cardinal, order)
        plugin._process_order(cardinal, order)

        self.assertEqual(cardinal.account.refunds, ["123"])
        self.assertEqual(len(self.blocked), 1)

    def test_refund_failure_leaves_keys_active_by_default(self):
        order = FakeOrder(stars=1, keys=[key("A")])
        cardinal = FakeCardinal(order)
        cardinal.account.fail = True

        plugin._process_order(cardinal, order)

        self.assertEqual(self.blocked, [])
        record = plugin._data["orders"]["123"]
        self.assertEqual(record["refund"]["status"], "failed")
        self.assertEqual(record["block"]["status"], "waiting-refund")

    def test_refund_failure_can_still_block_when_configured(self):
        plugin._config["blockWhenRefundFails"] = True
        order = FakeOrder(stars=1, keys=[key("A")])
        cardinal = FakeCardinal(order)
        cardinal.account.fail = True

        plugin._process_order(cardinal, order)

        self.assertEqual(len(self.blocked), 1)

    def test_already_refunded_order_is_not_refunded_again(self):
        order = FakeOrder(stars=1, keys=[key("A")], status="REFUNDED")
        cardinal = FakeCardinal(order)

        plugin._process_order(cardinal, order)

        self.assertEqual(cardinal.account.refunds, [])
        record = plugin._data["orders"]["123"]
        self.assertEqual(record["refund"]["status"], "already")
        self.assertEqual(record["block"]["status"], "ok")

    def test_review_above_threshold_is_ignored(self):
        plugin._config["badReviewMaxStars"] = 2
        order = FakeOrder(stars=3, keys=[key("A")])
        cardinal = FakeCardinal(order)

        plugin._process_order(cardinal, order)

        self.assertEqual(cardinal.account.refunds, [])
        self.assertEqual(self.blocked, [])

    def test_bad_review_without_keys_still_refunds(self):
        order = FakeOrder(stars=1, keys=[])
        cardinal = FakeCardinal(order)

        plugin._process_order(cardinal, order)

        self.assertEqual(cardinal.account.refunds, ["123"])
        self.assertEqual(self.blocked, [])
        self.assertEqual(plugin._data["orders"]["123"]["block"]["status"], "no-keys")

    def test_dry_run_changes_nothing(self):
        plugin._config["dryRun"] = True
        order = FakeOrder(stars=1, keys=[key("A")])
        cardinal = FakeCardinal(order)

        plugin._process_order(cardinal, order)

        self.assertEqual(cardinal.account.refunds, [])
        self.assertEqual(self.blocked, [])
        self.assertEqual(plugin._data["orders"]["123"]["refund"]["status"], "dry-run")


if __name__ == "__main__":
    unittest.main()
