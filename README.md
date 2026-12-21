# Air sensor platform

Cloud infrastructure, ingestion code, and portable sensor firmware for the indoor air-quality sensor prototype.

## Architecture

```text
ESP32 devices -- MQTT/TLS + per-device SAS --> IoT Hub (Classic profile)
    --> built-in Event Hubs-compatible endpoint --> Azure Function
    --> Azure Table Storage

Function App -- VNet integration --> Storage private endpoints (Blob and Table)
Function App --> Optional Application Insights + Log Analytics (host and worker diagnostics)
```

The Function validates telemetry, takes the device ID from IoT Hub event metadata (not from the device payload), and writes idempotent time-series entities. It uses a dedicated IoT Hub service policy for its trigger connection and a user-assigned managed identity for Azure Storage access. No keys or connection strings belong in source control.

Storage public network access is disabled. A dedicated VNet provides the Flex Consumption integration subnet, Storage private endpoints, and private DNS zones for Blob and Table. The device-to-IoT Hub MQTT/TLS endpoint remains public for sensor connectivity.

## Repository layout

- `infra/main.bicep` provisions IoT Hub, a Flex Consumption Function App, Storage account/table, identity role assignments, and the private network path to Storage.
- `infra/monitoring.bicep` optionally provisions a workspace-based Application Insights component and Log Analytics workspace separately, without replacing existing Function App settings.
- `cloud/` contains the Python Function, telemetry schema, dependencies, and focused unit tests.
- `firmware/` contains the PlatformIO project for the Adafruit ESP32 Feather V2 and Sensirion SEN66.
- The dashboard/read API is not implemented yet.

## Telemetry contract

Each device-to-cloud message is a JSON object with `schemaVersion: 1`, a timezone-qualified `capturedAt` timestamp, and a `readings` object. Supported readings are `pm1_0_ug_m3`, `pm2_5_ug_m3`, `pm4_0_ug_m3`, `pm10_0_ug_m3`, `temperature_c`, `relative_humidity_pct`, `co2_ppm`, `voc_index`, and `nox_index`. Readings are optional individually, but at least one must be present. The authoritative contract is `cloud/telemetry.schema.json`.

The Table partition key is a SHA-256 hash of the trusted device ID. Its row key is the UTC capture time followed by the Event Hubs sequence number, allowing time-range queries and deterministic upserts. Room names stay out of device identity and can be mapped later in a protected API or dashboard.

## Sensor firmware

The Arduino IDE/PlatformIO-compatible firmware project and setup instructions are in [`firmware/README.md`](firmware/README.md). It publishes schema-version-1 JSON over MQTT/TLS to IoT Hub using a per-device SAS token; Wi-Fi credentials and the device key stay in the ignored local `firmware/ArduinoAirSensor/secrets.h`. A 60-second reporting interval is the initial default and can be changed in the firmware.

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

## Deployment status and setup notes

The prototype resources are being deployed in Germany West Central with IoT Hub `F1`. The Function plan is Flex Consumption. The Storage account is governed by a policy that disables public network access; the private endpoints keep Function-to-Storage traffic compliant. Current list-price estimates put the two private endpoints and two private DNS zones at about $15.60/month, before DNS queries and private-link data processing. Application Insights and its Log Analytics workspace are usage-billed and are not included in that estimate; the workspace is capped at 0.1 GB/day with 30-day retention.

After infrastructure deployment, finish the following before publishing the Function package:

1. Create each device identity with its own SAS key; provision keys to devices through a secure out-of-band process.
2. Set `IOTHUB_EVENTHUB_NAME` to the built-in endpoint path shown by `az iot hub show --name <hub-name> --query properties.eventHubEndpoints.events.path --output tsv`.
3. Add `IOTHUB_TRIGGER_CONNECTION` as a protected Function App setting. It must be the built-in Event Hubs-compatible endpoint connection string, authorized by the `functionIngest` policy (`ServiceConnect`); do not use the device connection string or commit the policy key.
4. Publish the Function package only after the two settings above are present.

Function-to-Storage access and Function host storage use the Function's managed identity. The IoT Hub trigger still requires a secret-bearing connection string, stored only in the Function App configuration. Table retention/cleanup, rejected-message handling, a protected read API, room mapping, and the dashboard remain follow-up work; Table Storage does not provide automatic TTL for these rows.

Deploy `infra/monitoring.bicep` separately to avoid replacing the core Function App settings (including the IoT Hub trigger connection):

```powershell
az deployment group create --resource-group rg-air-sensor-platform --name air-sensor-monitoring --template-file infra/monitoring.bicep --parameters location=germanywestcentral namePrefix=airq
$monitoring = az deployment group show --resource-group rg-air-sensor-platform --name air-sensor-monitoring --query properties.outputs --output json | ConvertFrom-Json
$connectionString = az monitor app-insights component show --resource-group rg-air-sensor-platform --app $monitoring.applicationInsightsName.value --query connectionString --output tsv
az functionapp config appsettings set --resource-group rg-air-sensor-platform --name $monitoring.functionAppName.value --settings "APPLICATIONINSIGHTS_CONNECTION_STRING=$connectionString" --output none
Remove-Variable connectionString
```
