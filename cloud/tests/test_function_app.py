import json
import os
import unittest
from datetime import datetime, timezone
from unittest.mock import patch

from azure.functions import HttpRequest
from azure.core.exceptions import ResourceNotFoundError

from function_app import (
    _cors_headers,
    _five_minute_average,
    _is_bound_dashboard_user,
    build_entity,
    load_dashboard_samples,
)


class BuildEntityTests(unittest.TestCase):
    def setUp(self) -> None:
        self.payload = {
            "schemaVersion": 1,
            "capturedAt": "2026-04-01T12:30:45.123Z",
            "readings": {
                "pm2_5_ug_m3": 8.2,
                "temperature_c": 21.5,
                "relative_humidity_pct": 45,
            },
        }
        self.metadata = {"connection-device-id": "living-room-sensor"}
        self.enqueued_time = datetime(2026, 4, 1, 12, 30, 46, tzinfo=timezone.utc)

    def build(self, **overrides):
        args = {
            "body": json.dumps(self.payload).encode("utf-8"),
            "iothub_metadata": self.metadata,
            "sequence_number": 17,
            "enqueued_time": self.enqueued_time,
        }
        args.update(overrides)
        return build_entity(**args)

    def test_uses_trusted_device_identity_and_stable_time_keys(self):
        entity = self.build()
        self.assertEqual(entity["deviceId"], "living-room-sensor")
        self.assertEqual(len(entity["PartitionKey"]), 64)
        self.assertEqual(
            entity["RowKey"],
            "20260401T123045.123000Z_00000000000000000017",
        )
        self.assertEqual(entity["capturedAt"], "2026-04-01T12:30:45.123000Z")
        self.assertEqual(entity["ingestedAt"], "2026-04-01T12:30:46Z")
        self.assertEqual(
            json.loads(entity["readingsJson"]),
            self.payload["readings"],
        )

    def test_rejects_device_id_from_payload_when_metadata_is_missing(self):
        self.payload["deviceId"] = "untrusted-device"
        with self.assertRaisesRegex(ValueError, "metadata is missing"):
            self.build(iothub_metadata=None)

    def test_rejects_readings_outside_the_schema(self):
        self.payload["readings"]["relative_humidity_pct"] = 101
        with self.assertRaisesRegex(ValueError, "schema validation failed"):
            self.build()

    def test_rejects_timestamp_without_timezone(self):
        self.payload["capturedAt"] = "2026-04-01T12:30:45"
        with self.assertRaisesRegex(ValueError, "must include a UTC offset"):
            self.build()

    def test_requires_sequence_number_for_idempotent_key(self):
        with self.assertRaisesRegex(ValueError, "sequence number is missing"):
            self.build(sequence_number=None)

    def test_treats_service_enqueue_time_without_offset_as_utc(self):
        entity = self.build(
            enqueued_time=datetime(2026, 4, 1, 12, 30, 46),
        )
        self.assertEqual(entity["ingestedAt"], "2026-04-01T12:30:46Z")


class DashboardApiTests(unittest.TestCase):
    @patch("function_app._get_dashboard_users_client")
    def test_initial_email_binding_is_replaced_by_stable_subject_lookup(
        self, get_users_client
    ):
        entities = {}

        class FakeUsersClient:
            def get_entity(self, partition_key, row_key):
                try:
                    return entities[(partition_key, row_key)]
                except KeyError as error:
                    raise ResourceNotFoundError("not found") from error

            def create_entity(self, entity):
                entities[(entity["PartitionKey"], entity["RowKey"])] = entity

        get_users_client.return_value = FakeUsersClient()
        with patch.dict(
            os.environ,
            {"DASHBOARD_BOOTSTRAP_EMAILS": "owner@example.com"},
            clear=False,
        ):
            self.assertTrue(_is_bound_dashboard_user("stable-oid-1", "owner@example.com"))
            self.assertTrue(_is_bound_dashboard_user("stable-oid-1", "new-alias@example.com"))
            self.assertFalse(_is_bound_dashboard_user("different-oid", "owner@example.com"))

    def test_five_minute_history_averages_bucket_values_and_keeps_latest_time(self):
        samples = [
            {
                "deviceId": "airq-sensor-00",
                "telemetry": {
                    "schemaVersion": 1,
                    "capturedAt": captured_at,
                    "readings": {"co2_ppm": co2},
                },
            }
            for captured_at, co2 in (
                ("2026-04-01T12:00:00Z", 800),
                ("2026-04-01T12:04:59Z", 1000),
            )
        ]
        averaged = _five_minute_average(samples)
        self.assertEqual(len(averaged), 1)
        self.assertEqual(averaged[0]["telemetry"]["capturedAt"], "2026-04-01T12:04:59Z")
        self.assertEqual(averaged[0]["telemetry"]["readings"]["co2_ppm"], 900)

    def test_cors_only_allows_the_configured_origin(self):
        request = HttpRequest(
            method="GET",
            url="https://example.test/api/telemetry",
            headers={"Origin": "https://dashboard.example.test"},
            body=b"",
        )
        with patch.dict(
            os.environ,
            {"DASHBOARD_ALLOWED_ORIGIN": "https://dashboard.example.test"},
        ):
            headers = _cors_headers(request)
        self.assertEqual(
            headers["Access-Control-Allow-Origin"],
            "https://dashboard.example.test",
        )

    def test_rejected_origin_has_no_allow_header(self):
        request = HttpRequest(
            method="GET",
            url="https://example.test/api/telemetry",
            headers={"Origin": "https://untrusted.example.test"},
            body=b"",
        )
        with patch.dict(
            os.environ,
            {"DASHBOARD_ALLOWED_ORIGIN": "https://dashboard.example.test"},
        ):
            headers = _cors_headers(request)
        self.assertNotIn("Access-Control-Allow-Origin", headers)

    @patch("function_app._get_table_client")
    def test_dashboard_samples_are_bounded_and_include_trusted_device_id(
        self, get_table_client
    ):
        get_table_client.return_value.query_entities.return_value = [
            {
                "deviceId": "airq-sensor-00",
                "capturedAt": "2026-04-01T12:30:45Z",
                "readingsJson": '{"co2_ppm":850}',
            }
        ]
        with patch.dict(
            os.environ,
            {"DASHBOARD_DEVICE_IDS": "airq-sensor-00"},
            clear=False,
        ):
            samples = load_dashboard_samples()
        self.assertEqual(samples[0]["deviceId"], "airq-sensor-00")
        self.assertEqual(samples[0]["telemetry"]["readings"]["co2_ppm"], 850)

    @patch("function_app._get_table_client")
    def test_latest_dashboard_sample_is_not_averaged(self, get_table_client):
        get_table_client.return_value.query_entities.return_value = [
            {
                "deviceId": "airq-sensor-00",
                "capturedAt": "2026-04-01T12:00:00Z",
                "readingsJson": '{"co2_ppm":800}',
            },
            {
                "deviceId": "airq-sensor-00",
                "capturedAt": "2026-04-01T12:04:59Z",
                "readingsJson": '{"co2_ppm":1000}',
            },
        ]
        with patch.dict(
            os.environ,
            {"DASHBOARD_DEVICE_IDS": "airq-sensor-00"},
            clear=False,
        ):
            samples = load_dashboard_samples()
        self.assertEqual(samples[-1]["telemetry"]["readings"]["co2_ppm"], 1000)


if __name__ == "__main__":
    unittest.main()
