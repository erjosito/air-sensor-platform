import base64
import hashlib
import json
import logging
import os
import re
from datetime import datetime, timedelta
from functools import lru_cache
from urllib.parse import urlsplit

import requests
from azure.core import MatchConditions
from azure.core.exceptions import ResourceExistsError, ResourceModifiedError, ResourceNotFoundError
from azure.data.tables import TableClient, UpdateMode
from azure.identity import DefaultAzureCredential
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from py_vapid import Vapid
from pywebpush import WebPushException, webpush


PARTITION = "phones"
CO2_THRESHOLD = 1000
CO2_RESET = 950
MAX_GAP = timedelta(minutes=3)
PUSH_TTL = 120


def endpoint_key(endpoint):
    if not isinstance(endpoint, str) or not 1 <= len(endpoint) <= 2048:
        raise ValueError("Invalid push endpoint")
    if not endpoint.isascii() or any(ord(c) <= 32 for c in endpoint) or "\\" in endpoint:
        raise ValueError("Invalid push endpoint")
    url = urlsplit(endpoint)
    host = url.hostname or ""
    supported = (
        host in {"fcm.googleapis.com", "updates.push.services.mozilla.com"}
        or host.endswith(".push.apple.com")
    )
    if (url.scheme != "https" or not supported or url.username is not None
            or url.port not in (None, 443) or url.fragment or not url.path.startswith("/")):
        raise ValueError("Unsupported browser push endpoint")
    return hashlib.sha256(endpoint.encode()).hexdigest()


def subscription_keys(keys):
    if not isinstance(keys, dict):
        raise ValueError("Push encryption keys are required")
    for name, size in (("p256dh", 65), ("auth", 16)):
        value = keys.get(name)
        if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,87}", value):
            raise ValueError("Invalid push encryption key")
        decoded = base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
        if len(decoded) != size:
            raise ValueError("Invalid push encryption key")
        if name == "p256dh":
            ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), decoded)
    return {name: keys[name] for name in ("p256dh", "auth")}


@lru_cache(maxsize=1)
def table():
    client = TableClient(
        endpoint=os.environ["STORAGE_TABLE_ENDPOINT"],
        table_name="DashboardPush",
        credential=DefaultAzureCredential(),
    )
    try:
        client.create_table()
    except ResourceExistsError:
        pass
    return client


@lru_cache(maxsize=1)
def vapid():
    return Vapid.from_string(os.environ["WEB_PUSH_VAPID_PRIVATE_KEY"])


def public_key():
    key = vapid().public_key.public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )
    return base64.urlsafe_b64encode(key).decode().rstrip("=")


def save_phone(endpoint, keys, owner, room, existing):
    entity = {
        "PartitionKey": PARTITION,
        "RowKey": endpoint_key(endpoint),
        "endpoint": endpoint,
        "keys": json.dumps(keys),
        "owner": owner,
        "room": room,
    }
    if existing is None:
        table().create_entity(entity)
    else:
        update_phone(existing, entity)


def update_phone(phone, properties):
    table().update_entity(
        {**properties, "PartitionKey": PARTITION, "RowKey": phone["RowKey"]},
        mode=UpdateMode.MERGE,
        etag=phone.metadata["etag"],
        match_condition=MatchConditions.IfNotModified,
    )


def delete_phone(phone):
    table().delete_entity(
        PARTITION, phone["RowKey"],
        etag=phone.metadata["etag"], match_condition=MatchConditions.IfNotModified,
    )


class PushSession(requests.Session):
    def request(self, method, url, **kwargs):
        endpoint_key(url)
        return super().request(method, url, **{**kwargs, "allow_redirects": False})


def send(phone, message, topic):
    try:
        with PushSession() as session:
            response = webpush(
                subscription_info={"endpoint": phone["endpoint"], "keys": json.loads(phone["keys"])},
                data=json.dumps(message),
                vapid_private_key=vapid(),
                vapid_claims={"sub": os.environ["DASHBOARD_ALLOWED_ORIGIN"]},
                ttl=PUSH_TTL,
                headers={"Topic": topic},
                timeout=5,
                requests_session=session,
            )
        status = response.status_code
    except WebPushException as error:
        status = error.response.status_code if error.response is not None else None
    except requests.RequestException:
        status = None

    if status in (404, 410):
        try:
            delete_phone(phone)
        except (ResourceModifiedError, ResourceNotFoundError):
            pass
        return False
    if status is None or not 200 <= status < 300:
        # Provider errors can contain the subscription URL; log only its status.
        logging.warning("Web Push was not accepted (status %s)", status)
        return False
    return True


def room_signal(entities, now):
    """Return 'high', 'clear', or None (retain the current episode)."""
    samples = {}
    for entity in entities:
        timestamp = datetime.fromisoformat(entity["capturedAt"].replace("Z", "+00:00"))
        co2 = json.loads(entity["readingsJson"]).get("co2_ppm")
        samples[timestamp] = co2
    recent = sorted(samples.items(), reverse=True)[:3]
    if not recent or now - recent[0][0] > MAX_GAP:
        return "clear"
    if recent[0][1] is not None and recent[0][1] < CO2_RESET:
        return "clear"
    if len(recent) < 3:
        return None
    if all(value is not None and value >= CO2_THRESHOLD for _, value in recent) and all(
        newer[0] - older[0] <= MAX_GAP for newer, older in zip(recent, recent[1:])
    ):
        return "high"
    return None


def deliver_room_alerts(phone, signals):
    active = set(json.loads(phone.get("deliveredRooms", "[]")))
    updated = active.copy()
    for room, signal in signals.items():
        if signal == "clear":
            updated.discard(room)
        elif signal == "high" and room not in active and phone["room"] in ("all", room):
            topic = hashlib.sha256(room.encode()).hexdigest()[:24]
            if send(phone, {
                "title": "Airspace: check ventilation",
                "body": "CO2 has stayed elevated. Open Airspace for details.",
                "room": room,
                "tag": topic,
            }, topic):
                updated.add(room)
    if updated != active:
        try:
            update_phone(phone, {"deliveredRooms": json.dumps(sorted(updated))})
        except (ResourceModifiedError, ResourceNotFoundError):
            logging.info("Push subscription changed while processing alerts")
