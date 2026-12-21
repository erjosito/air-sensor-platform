import hashlib
import json
import logging
import os
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
from typing import Any, Mapping

import azure.functions as func
from azure.data.tables import TableClient, UpdateMode
from azure.identity import DefaultAzureCredential
from jsonschema import Draft202012Validator, FormatChecker


app = func.FunctionApp()
SCHEMA_PATH = Path(__file__).with_name("telemetry.schema.json")
with SCHEMA_PATH.open(encoding="utf-8") as schema_file:
    TELEMETRY_SCHEMA = json.load(schema_file)
Draft202012Validator.check_schema(TELEMETRY_SCHEMA)
TELEMETRY_VALIDATOR = Draft202012Validator(
    TELEMETRY_SCHEMA,
    format_checker=FormatChecker(),
)


def _device_id_from_iot_hub_metadata(metadata: Mapping[str, Any] | None) -> str:
    if metadata is None:
        raise ValueError("IoT Hub device metadata is missing")

    for key in ("connectionDeviceId", "iothub-connection-device-id"):
        value = metadata.get(key)
        if isinstance(value, str) and value:
            return value

    raise ValueError("IoT Hub device ID is missing from trusted event metadata")


def build_entity(
    body: bytes,
    iothub_metadata: Mapping[str, Any] | None,
    sequence_number: int | None,
    enqueued_time: datetime | None,
) -> dict[str, Any]:
    device_id = _device_id_from_iot_hub_metadata(iothub_metadata)
    if sequence_number is None:
        raise ValueError("Event Hub sequence number is missing")

    payload = json.loads(body)
    errors = sorted(
        TELEMETRY_VALIDATOR.iter_errors(payload),
        key=lambda error: list(error.absolute_path),
    )
    if errors:
        raise ValueError(
            f"Telemetry schema validation failed at {list(errors[0].absolute_path)}"
        )

    captured_at = datetime.fromisoformat(payload["capturedAt"].replace("Z", "+00:00"))
    if captured_at.utcoffset() is None:
        raise ValueError("capturedAt must include a UTC offset")
    captured_at = captured_at.astimezone(timezone.utc)
    ingested_at = enqueued_time or datetime.now(timezone.utc)
    if ingested_at.utcoffset() is None:
        raise ValueError("Event Hub enqueue time must include a UTC offset")
    ingested_at = ingested_at.astimezone(timezone.utc)

    row_timestamp = captured_at.strftime("%Y%m%dT%H%M%S.%fZ")
    return {
        "PartitionKey": hashlib.sha256(device_id.encode("utf-8")).hexdigest(),
        "RowKey": f"{row_timestamp}_{sequence_number:020d}",
        "deviceId": device_id,
        "capturedAt": captured_at.isoformat().replace("+00:00", "Z"),
        "ingestedAt": ingested_at.isoformat().replace("+00:00", "Z"),
        "readingsJson": json.dumps(payload["readings"], separators=(",", ":"), allow_nan=False),
    }


@lru_cache(maxsize=1)
def _get_table_client() -> TableClient:
    endpoint = os.environ["STORAGE_TABLE_ENDPOINT"]
    table_name = os.environ.get("READINGS_TABLE_NAME", "AirReadings")
    return TableClient(
        endpoint=endpoint,
        table_name=table_name,
        credential=DefaultAzureCredential(),
    )


@app.event_hub_message_trigger(
    arg_name="events",
    event_hub_name="%IOTHUB_EVENTHUB_NAME%",
    connection="IOTHUB_TRIGGER_CONNECTION",
    consumer_group="%IOTHUB_CONSUMER_GROUP%",
    cardinality="many",
)
def ingest_iot_hub_events(events: list[func.EventHubEvent]) -> None:
    table_client = _get_table_client()
    for event in events:
        try:
            entity = build_entity(
                body=event.get_body(),
                iothub_metadata=event.iothub_metadata,
                sequence_number=event.sequence_number,
                enqueued_time=event.enqueued_time,
            )
            table_client.upsert_entity(entity=entity, mode=UpdateMode.REPLACE)
        except Exception:
            logging.exception(
                "Failed to ingest IoT Hub event at sequence number %s",
                event.sequence_number,
            )
            raise
