import hashlib
import json
import logging
import os
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path
from typing import Any, Mapping

import azure.functions as func
import jwt
from azure.data.tables import TableClient, UpdateMode
from azure.core.exceptions import AzureError, ResourceExistsError, ResourceModifiedError, ResourceNotFoundError
from azure.identity import DefaultAzureCredential
from jwt import PyJWKClient
from jsonschema import Draft202012Validator, FormatChecker

import web_push


app = func.FunctionApp()
SCHEMA_PATH = Path(__file__).with_name("telemetry.schema.json")
with SCHEMA_PATH.open(encoding="utf-8") as schema_file:
    TELEMETRY_SCHEMA = json.load(schema_file)
Draft202012Validator.check_schema(TELEMETRY_SCHEMA)
TELEMETRY_VALIDATOR = Draft202012Validator(
    TELEMETRY_SCHEMA,
    format_checker=FormatChecker(),
)
MICROSOFT_PERSONAL_TENANT_ID = "9188040d-6c67-4c5b-b112-36a304b66dad"
MICROSOFT_JWKS_URL = (
    "https://login.microsoftonline.com/common/discovery/v2.0/keys"
)


def _device_id_from_iot_hub_metadata(metadata: Mapping[str, Any] | None) -> str:
    if metadata is None:
        raise ValueError("IoT Hub device metadata is missing")

    for key in (
        "connectionDeviceId",
        "connection-device-id",
        "iothub-connection-device-id",
    ):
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
        ingested_at = ingested_at.replace(tzinfo=timezone.utc)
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


@lru_cache(maxsize=1)
def _get_dashboard_users_client() -> TableClient:
    endpoint = os.environ["STORAGE_TABLE_ENDPOINT"]
    client = TableClient(
        endpoint=endpoint,
        table_name=os.environ.get("DASHBOARD_USERS_TABLE_NAME", "DashboardUsers"),
        credential=DefaultAzureCredential(),
    )
    try:
        client.create_table()
    except ResourceExistsError:
        pass
    return client


@lru_cache(maxsize=1)
def _get_jwk_client() -> PyJWKClient:
    return PyJWKClient(MICROSOFT_JWKS_URL, cache_keys=True)


def _cors_headers(request: func.HttpRequest) -> dict[str, str]:
    allowed_origin = os.environ.get("DASHBOARD_ALLOWED_ORIGIN", "").rstrip("/")
    request_origin = request.headers.get("Origin", "").rstrip("/")
    if not allowed_origin or not request_origin or request_origin != allowed_origin:
        return {"Vary": "Origin"}
    return {
        "Access-Control-Allow-Origin": allowed_origin,
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, Accept, Content-Type",
        "Access-Control-Max-Age": "600",
        "Vary": "Origin",
    }


def _dashboard_error(
    request: func.HttpRequest, status_code: int, message: str
) -> func.HttpResponse:
    return func.HttpResponse(
        json.dumps({"error": message}, separators=(",", ":")),
        status_code=status_code,
        mimetype="application/json",
        headers=_cors_headers(request),
    )


def _is_bound_dashboard_user(subject_id: str, email: str | None) -> bool:
    client = _get_dashboard_users_client()
    subject_partition = hashlib.sha256(f"subject:{subject_id}".encode()).hexdigest()
    try:
        binding = client.get_entity(
            partition_key=subject_partition,
            row_key="binding",
        )
        return binding.get("subjectId") == subject_id
    except ResourceNotFoundError:
        pass

    bootstrap_emails = {
        item.strip().lower()
        for item in os.environ.get("DASHBOARD_BOOTSTRAP_EMAILS", "").split(",")
        if item.strip()
    }
    if email is None or email.strip().lower() not in bootstrap_emails:
        return False

    normalized_email = email.strip().lower()
    email_partition = hashlib.sha256(f"email:{normalized_email}".encode()).hexdigest()
    try:
        email_binding = client.get_entity(
            partition_key=email_partition,
            row_key="binding",
        )
        if email_binding.get("subjectId") != subject_id:
            logging.warning("A previously bound dashboard email was used by another subject")
            return False
    except ResourceNotFoundError:
        try:
            client.create_entity(
                {
                    "PartitionKey": email_partition,
                    "RowKey": "binding",
                    "subjectId": subject_id,
                }
            )
        except ResourceExistsError:
            email_binding = client.get_entity(
                partition_key=email_partition,
                row_key="binding",
            )
            if email_binding.get("subjectId") != subject_id:
                return False

    try:
        client.create_entity(
            {
                "PartitionKey": subject_partition,
                "RowKey": "binding",
                "subjectId": subject_id,
                "emailHash": hashlib.sha256(normalized_email.encode()).hexdigest(),
            }
        )
    except ResourceExistsError:
        binding = client.get_entity(
            partition_key=subject_partition,
            row_key="binding",
        )
        return binding.get("subjectId") == subject_id
    return True


def _validate_dashboard_token(token: str) -> Mapping[str, Any]:
    client_id = os.environ["DASHBOARD_API_CLIENT_ID"]
    signing_key = _get_jwk_client().get_signing_key_from_jwt(token).key
    claims = jwt.decode(
        token,
        signing_key,
        algorithms=["RS256"],
        audience=[client_id, f"api://{client_id}"],
        issuer=(
            f"https://login.microsoftonline.com/"
            f"{MICROSOFT_PERSONAL_TENANT_ID}/v2.0"
        ),
        options={
            "require": ["exp", "iat", "nbf", "iss", "aud", "azp", "tid", "scp"],
        },
    )
    if claims.get("tid") != MICROSOFT_PERSONAL_TENANT_ID:
        raise jwt.InvalidTokenError("The token is not from a personal Microsoft account")
    if "access_as_user" not in str(claims.get("scp", "")).split():
        raise jwt.InvalidTokenError("The token lacks the telemetry scope")

    allowed_subjects = {
        item.strip()
        for item in os.environ.get("DASHBOARD_ALLOWED_SUBJECT_IDS", "").split(",")
        if item.strip()
    }
    subject_id = claims.get("oid") or claims.get("sub")
    if not isinstance(subject_id, str) or not subject_id:
        raise jwt.InvalidTokenError("The token has no stable subject identifier")
    if subject_id in allowed_subjects:
        return claims

    email = claims.get("email") or claims.get("preferred_username")
    if not isinstance(email, str) or not _is_bound_dashboard_user(subject_id, email):
        raise PermissionError("The signed-in account is not authorized")
    return claims


def _dashboard_device_ids() -> list[str]:
    configured = os.environ.get(
        "DASHBOARD_DEVICE_IDS",
        "airq-sensor-00,airq-sensor-01,airq-sensor-02,airq-sensor-03",
    )
    device_ids = [item.strip() for item in configured.split(",") if item.strip()]
    if not device_ids or len(device_ids) > 20:
        raise ValueError("DASHBOARD_DEVICE_IDS must contain between 1 and 20 IDs")
    return device_ids


def _five_minute_average(samples: list[dict[str, Any]]) -> list[dict[str, Any]]:
    buckets: dict[int, list[dict[str, Any]]] = {}
    for sample in samples:
        captured_at = datetime.fromisoformat(
            sample["telemetry"]["capturedAt"].replace("Z", "+00:00")
        )
        bucket = int(captured_at.timestamp()) // 300 * 300
        buckets.setdefault(bucket, []).append(sample)

    averaged: list[dict[str, Any]] = []
    for bucket_samples in buckets.values():
        readings_by_key: dict[str, list[int | float]] = {}
        for sample in bucket_samples:
            for key, value in sample["telemetry"]["readings"].items():
                readings_by_key.setdefault(key, []).append(value)
        latest = max(
            bucket_samples,
            key=lambda sample: sample["telemetry"]["capturedAt"],
        )
        averaged.append(
            {
                "deviceId": latest["deviceId"],
                "telemetry": {
                    "schemaVersion": 1,
                    "capturedAt": latest["telemetry"]["capturedAt"],
                    "readings": {
                        key: round(sum(values) / len(values), 3)
                        for key, values in readings_by_key.items()
                    },
                },
            }
        )
    return sorted(
        averaged,
        key=lambda sample: sample["telemetry"]["capturedAt"],
    )


def load_dashboard_samples(history_hours: int | None = None) -> list[dict[str, Any]]:
    if history_hours is None:
        history_hours = int(os.environ.get("DASHBOARD_HISTORY_HOURS", "168"))
    history_hours = max(1, min(24 * 7, history_hours))
    max_per_device = max(
        1,
        min(
            2_500,
            int(os.environ.get("DASHBOARD_MAX_SAMPLES_PER_DEVICE", "2100")),
        ),
    )
    start = datetime.now(timezone.utc).timestamp() - history_hours * 60 * 60
    start_time = datetime.fromtimestamp(start, timezone.utc)
    row_prefix = start_time.strftime("%Y%m%dT%H%M%S.000000Z")
    table_client = _get_table_client()
    samples: list[dict[str, Any]] = []

    for device_id in _dashboard_device_ids():
        partition_key = hashlib.sha256(device_id.encode("utf-8")).hexdigest()
        query_filter = (
            f"PartitionKey eq '{partition_key}' "
            f"and RowKey ge '{row_prefix}'"
        )
        entities = sorted(
            (
                {
                    "deviceId": entity["deviceId"],
                    "telemetry": {
                        "schemaVersion": 1,
                        "capturedAt": entity["capturedAt"],
                        "readings": json.loads(entity["readingsJson"]),
                    },
                }
                for entity in table_client.query_entities(
                    query_filter=query_filter,
                    select=["deviceId", "capturedAt", "readingsJson"],
                )
            ),
            key=lambda sample: sample["telemetry"]["capturedAt"],
        )
        if entities:
            averaged = _five_minute_average(entities)[-max_per_device:]
            averaged[-1] = entities[-1]
            samples.extend(averaged)

    samples.sort(key=lambda sample: (sample["deviceId"], sample["telemetry"]["capturedAt"]))
    return samples


@app.route(
    route="telemetry",
    methods=["GET", "OPTIONS"],
    auth_level=func.AuthLevel.ANONYMOUS,
)
def get_telemetry(req: func.HttpRequest) -> func.HttpResponse:
    if req.method == "OPTIONS":
        return func.HttpResponse(
            status_code=204,
            headers=_cors_headers(req),
        )
    if "Access-Control-Allow-Origin" not in _cors_headers(req):
        return _dashboard_error(req, 403, "Origin is not allowed")

    try:
        requested_hours = int(req.params.get("hours", "168"))
    except ValueError:
        return _dashboard_error(req, 400, "hours must be 24 or 168")
    if requested_hours not in (24, 168):
        return _dashboard_error(req, 400, "hours must be 24 or 168")

    authorization = req.headers.get("Authorization", "")
    if not authorization.startswith("Bearer "):
        return _dashboard_error(req, 401, "A bearer access token is required")
    try:
        _validate_dashboard_token(authorization.removeprefix("Bearer ").strip())
    except PermissionError as error:
        return _dashboard_error(req, 403, str(error))
    except (jwt.PyJWTError, KeyError, ValueError):
        return _dashboard_error(req, 401, "The access token is invalid")

    try:
        samples = load_dashboard_samples(requested_hours)
    except (KeyError, ValueError, json.JSONDecodeError):
        logging.exception("Unable to load dashboard telemetry")
        return _dashboard_error(req, 500, "Telemetry is temporarily unavailable")

    return func.HttpResponse(
        json.dumps(samples, separators=(",", ":"), allow_nan=False),
        status_code=200,
        mimetype="application/json",
        headers=_cors_headers(req),
    )


@app.route(
    route="dashboard-layout",
    methods=["GET", "OPTIONS"],
    auth_level=func.AuthLevel.ANONYMOUS,
)
def dashboard_layout(req: func.HttpRequest) -> func.HttpResponse:
    headers = {**_cors_headers(req), "Cache-Control": "no-store"}
    if req.method == "OPTIONS":
        return func.HttpResponse(status_code=204, headers=headers)
    claims = _authorize_dashboard_request(req, headers)
    if isinstance(claims, func.HttpResponse):
        return claims
    layout = os.environ.get("DASHBOARD_LAYOUT_JSON")
    if not layout:
        return func.HttpResponse(status_code=204, headers=headers)
    return func.HttpResponse(layout, mimetype="application/json", headers=headers)


def _authorize_dashboard_request(req, headers):
    if "Access-Control-Allow-Origin" not in headers:
        return _dashboard_error(req, 403, "Origin is not allowed")
    authorization = req.headers.get("Authorization", "")
    if not authorization.startswith("Bearer "):
        return _dashboard_error(req, 401, "A bearer access token is required")
    try:
        return _validate_dashboard_token(authorization.removeprefix("Bearer ").strip())
    except PermissionError as error:
        return _dashboard_error(req, 403, str(error))
    except (jwt.PyJWTError, KeyError, ValueError):
        return _dashboard_error(req, 401, "The access token is invalid")


@app.route(
    route="notifications",
    methods=["GET", "POST", "OPTIONS"],
    auth_level=func.AuthLevel.ANONYMOUS,
)
def dashboard_notifications(req: func.HttpRequest) -> func.HttpResponse:
    headers = {**_cors_headers(req), "Cache-Control": "no-store"}
    if req.method == "OPTIONS":
        return func.HttpResponse(status_code=204, headers=headers)
    claims = _authorize_dashboard_request(req, headers)
    if isinstance(claims, func.HttpResponse):
        return claims
    owner = claims.get("oid") or claims["sub"]
    if not os.environ.get("WEB_PUSH_VAPID_PRIVATE_KEY"):
        return _dashboard_error(req, 503, "Background notifications are not configured")
    if req.method == "GET":
        return func.HttpResponse(
            json.dumps({"publicKey": web_push.public_key()}),
            mimetype="application/json", headers=headers,
        )

    try:
        if len(req.get_body()) > 4096:
            raise ValueError("Subscription request is too large")
        body = req.get_json()
        if not isinstance(body, dict):
            raise ValueError("A subscription request object is required")
        action = body.get("action")
        if action not in ("status", "save", "disable", "test"):
            raise ValueError("Invalid subscription action")
        endpoint = body.get("endpoint")
        key = web_push.endpoint_key(endpoint)
        room = body.get("room")
        if action == "save":
            if room not in ["all", *_dashboard_device_ids()]:
                raise ValueError("Choose a room or all rooms")
            keys = web_push.subscription_keys(body.get("keys"))
    except ValueError as error:
        return _dashboard_error(req, 400, str(error))

    try:
        try:
            phone = web_push.table().get_entity(web_push.PARTITION, key)
        except ResourceNotFoundError:
            phone = None
        if phone is not None and phone["owner"] != owner:
            return _dashboard_error(req, 403, "This browser is subscribed under another account")
        if action == "save":
            web_push.save_phone(endpoint, keys, owner, room, phone)
        elif action == "status":
            return func.HttpResponse(
                json.dumps({"room": phone["room"] if phone is not None else None}),
                mimetype="application/json", headers=headers,
            )
        elif action == "disable" and phone is not None:
            web_push.delete_phone(phone)
        elif action == "test":
            if phone is None:
                return _dashboard_error(req, 409, "Enable notifications on this phone first")
            previous = phone.get("lastTestAt")
            now = datetime.now(timezone.utc)
            if previous and now - datetime.fromisoformat(previous) < timedelta(seconds=30):
                return _dashboard_error(req, 429, "Wait 30 seconds before sending another test")
            web_push.update_phone(phone, {"lastTestAt": now.isoformat()})
            phone = web_push.table().get_entity(web_push.PARTITION, key)
            if not web_push.send(phone, {
                "title": "Airspace test notification",
                "body": "Background notifications are working on this phone.",
                "tag": "airspace-test",
            }, "airspace-test"):
                return _dashboard_error(req, 502, "Push service did not accept the test")
    except (ResourceExistsError, ResourceModifiedError, ResourceNotFoundError):
        return _dashboard_error(req, 409, "Subscription changed; try again")
    except AzureError:
        logging.exception("Unable to manage dashboard push subscription")
        return _dashboard_error(req, 503, "Notification storage is temporarily unavailable")
    return func.HttpResponse(status_code=204, headers=headers)


@app.timer_trigger(schedule="0 * * * * *", arg_name="timer")
def send_dashboard_alerts(timer: func.TimerRequest) -> None:
    if not os.environ.get("WEB_PUSH_VAPID_PRIVATE_KEY"):
        return
    phones = list(web_push.table().query_entities("PartitionKey eq 'phones'"))
    if not phones:
        return
    now = datetime.now(timezone.utc)
    start = (now - timedelta(minutes=10)).strftime("%Y%m%dT%H%M%S.%fZ")
    end = (now + timedelta(seconds=20)).strftime("%Y%m%dT%H%M%S.%fZ")
    signals = {}
    for room in _dashboard_device_ids():
        partition = hashlib.sha256(room.encode()).hexdigest()
        readings = _get_table_client().query_entities(
            "PartitionKey eq @partition and RowKey ge @start and RowKey lt @end",
            parameters={"partition": partition, "start": start, "end": end},
            select=["capturedAt", "readingsJson"],
        )
        signals[room] = web_push.room_signal(readings, now)
    allowed = {
        subject.strip() for subject in os.environ.get("DASHBOARD_ALLOWED_SUBJECT_IDS", "").split(",")
    }
    for phone in phones:
        if phone["owner"] in allowed or _is_bound_dashboard_user(phone["owner"], None):
            web_push.deliver_room_alerts(phone, signals)


@app.event_hub_message_trigger(
    arg_name="events",
    event_hub_name="%IOTHUB_EVENTHUB_NAME%",
    connection="IOTHUB_TRIGGER_CONNECTION",
    consumer_group="%IOTHUB_CONSUMER_GROUP%",
    cardinality="many",
)
def ingest_iot_hub_events(events) -> None:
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
