# Air sensor platform

Cloud infrastructure and ingestion code for the indoor air-quality sensor prototype. Sensor firmware is being developed separately and is not included here yet.

## Provisional architecture

```text
ESP32 devices -- MQTT/TLS + per-device SAS --> IoT Hub (Classic profile)
    --> built-in Event Hubs-compatible endpoint --> Azure Function
    --> Azure Table Storage
```

The Function validates telemetry, takes the device ID from IoT Hub event metadata (not from the device payload), and writes idempotent time-series entities. It uses a dedicated IoT Hub service policy for its trigger connection and a user-assigned managed identity for Azure Storage access. No keys or connection strings belong in source control.

## Repository layout

- `infra/main.bicep` provisions a parameterized IoT Hub, a Flex Consumption Function App, a Storage account/table, and the minimum identity role assignments.
- `cloud/` contains the Python Function, telemetry schema, dependencies, and focused unit tests.
- Firmware and the dashboard/read API are not implemented in this cloud workstream.

## Telemetry contract

Each device-to-cloud message is a JSON object with `schemaVersion: 1`, a timezone-qualified `capturedAt` timestamp, and a `readings` object. Supported readings are `pm1_0_ug_m3`, `pm2_5_ug_m3`, `pm4_0_ug_m3`, `pm10_0_ug_m3`, `temperature_c`, `relative_humidity_pct`, `co2_ppm`, `voc_index`, and `nox_index`. Readings are optional individually, but at least one must be present. The authoritative contract is `cloud/telemetry.schema.json`.

The Table partition key is a SHA-256 hash of the trusted device ID. Its row key is the UTC capture time followed by the Event Hubs sequence number, allowing time-range queries and deterministic upserts. Room names stay out of device identity and can be mapped later in a protected API or dashboard.

## Local checks

From `cloud/`:

```powershell
python -m pip install -r requirements.txt
python -m unittest discover -s tests -v
```

Build the infrastructure template from the repository root:

```powershell
az bicep build --file infra/main.bicep
```

## Deployment gates and setup notes

No Azure resources have been deployed. Before deployment, choose and review the Azure region and IoT Hub tier; `F1` and paid `B1` are both accepted template inputs. The Function plan is Flex Consumption. Estimate current regional costs and verify quotas before approving a deployment.

After infrastructure deployment, finish the following before publishing the Function package:

1. Create each device identity with its own SAS key; provision keys to devices through a secure out-of-band process.
2. Set `IOTHUB_EVENTHUB_NAME` to the built-in endpoint path shown by `az iot hub show --name <hub-name> --query properties.eventHubEndpoints.events.path --output tsv`.
3. Add `IOTHUB_TRIGGER_CONNECTION` as a protected Function App setting. It must be the built-in Event Hubs-compatible endpoint connection string, authorized by the `functionIngest` policy (`ServiceConnect`); do not use the device connection string or commit the policy key.
4. Publish the Function package only after the two settings above are present.

Function-to-Storage access and Function host storage use the Function's managed identity. The IoT Hub trigger still requires a secret-bearing connection string, stored only in the Function App configuration. Table retention/cleanup, rejected-message handling, a protected read API, room mapping, and the dashboard remain follow-up work; Table Storage does not provide automatic TTL for these rows.
