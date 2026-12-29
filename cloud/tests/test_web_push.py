import json
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import Mock, patch

import azure.functions as func

import function_app
import web_push


class WebPushTests(unittest.TestCase):
    def test_room_signal_requires_distinct_recent_readings_and_resets_below_band(self):
        now = datetime(2026, 12, 29, 15, tzinfo=timezone.utc)

        def reading(minutes_ago, co2):
            return {
                "capturedAt": (now - timedelta(minutes=minutes_ago)).isoformat(),
                "readingsJson": json.dumps({"co2_ppm": co2}),
            }

        samples = [reading(0, 1000), reading(1, 1000), reading(2, 1000)]
        self.assertEqual(web_push.room_signal(samples, now), "high")
        self.assertIsNone(web_push.room_signal([samples[0], samples[0], samples[1]], now))
        self.assertIsNone(web_push.room_signal([reading(0, 970), *samples[1:]], now))
        self.assertEqual(web_push.room_signal([reading(0, 949), *samples[1:]], now), "clear")
        self.assertEqual(web_push.room_signal([reading(4, 1400)], now), "clear")

    def test_single_room_delivery_and_no_repeat_until_reset(self):
        phone = {"room": "a"}
        with patch.object(web_push, "send", return_value=True) as send, \
                patch.object(web_push, "update_phone") as update:
            web_push.deliver_room_alerts(phone, {"a": "high", "b": "high"})
            self.assertEqual([call.args[1]["room"] for call in send.call_args_list], ["a"])
            delivered = update.call_args.args[1]
            self.assertEqual(json.loads(delivered["deliveredRooms"]), ["a"])
            phone.update(delivered)
            send.reset_mock()
            web_push.deliver_room_alerts(phone, {"a": "high", "b": "high"})
            send.assert_not_called()
            web_push.deliver_room_alerts(phone, {"a": "clear"})
            self.assertEqual(json.loads(update.call_args.args[1]["deliveredRooms"]), [])

    def test_all_rooms_retries_unaccepted_alerts(self):
        with patch.object(web_push, "send", side_effect=[True, False]) as send, \
                patch.object(web_push, "update_phone") as update:
            web_push.deliver_room_alerts({"room": "all"}, {"a": "high", "b": "high"})
            self.assertEqual([call.args[1]["room"] for call in send.call_args_list], ["a", "b"])
            self.assertEqual(json.loads(update.call_args.args[1]["deliveredRooms"]), ["a"])

    def test_only_supported_https_provider_endpoints_are_accepted(self):
        self.assertTrue(web_push.endpoint_key("https://web.push.apple.com/a"))
        self.assertTrue(web_push.endpoint_key("https://fcm.googleapis.com/fcm/send/a"))
        for endpoint in (
            "http://web.push.apple.com/a",
            "https://fcm.googleapis.com:5000/a",
            "https://fcm.googleapis.com@127.0.0.1/a",
            "https://web.push.apple.com.example.com/a",
        ):
            with self.subTest(endpoint=endpoint), self.assertRaises(ValueError):
                web_push.endpoint_key(endpoint)

    def test_cannot_test_another_accounts_subscription(self):
        origin = "https://example.com"
        endpoint = "https://fcm.googleapis.com/fcm/send/a"
        request = func.HttpRequest(
            method="POST", url=f"{origin}/api/notifications",
            headers={"Origin": origin, "Authorization": "Bearer fake"},
            body=json.dumps({"action": "test", "endpoint": endpoint}).encode(),
        )
        table = Mock()
        table.get_entity.return_value = {"owner": "other"}
        with patch.dict(function_app.os.environ, {
            "DASHBOARD_ALLOWED_ORIGIN": origin, "WEB_PUSH_VAPID_PRIVATE_KEY": "fake",
        }), patch.object(function_app, "_validate_dashboard_token", return_value={"sub": "approved"}), \
                patch.object(web_push, "table", return_value=table), patch.object(web_push, "send") as send:
            self.assertEqual(function_app.dashboard_notifications(request).status_code, 403)
            send.assert_not_called()

    def test_private_layout_requires_approved_account(self):
        origin = "https://example.com"
        url = f"{origin}/api/dashboard-layout"
        layout = '{"roomNames":{"a":"private"}}'
        with patch.dict(function_app.os.environ, {
            "DASHBOARD_ALLOWED_ORIGIN": origin, "DASHBOARD_LAYOUT_JSON": layout,
        }), patch.object(function_app, "_validate_dashboard_token", return_value={"sub": "approved"}):
            unsigned = func.HttpRequest(method="GET", url=url, headers={"Origin": origin}, body=b"")
            self.assertEqual(function_app.dashboard_layout(unsigned).status_code, 401)
            signed = func.HttpRequest(method="GET", url=url,
                                      headers={"Origin": origin, "Authorization": "Bearer fake"}, body=b"")
            result = function_app.dashboard_layout(signed)
            self.assertEqual(result.get_body().decode(), layout)
            self.assertEqual(result.headers["Cache-Control"], "no-store")
