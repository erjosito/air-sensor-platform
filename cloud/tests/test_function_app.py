import json
import unittest
from datetime import datetime, timezone

from function_app import build_entity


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
        self.metadata = {"connectionDeviceId": "living-room-sensor"}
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


if __name__ == "__main__":
    unittest.main()
