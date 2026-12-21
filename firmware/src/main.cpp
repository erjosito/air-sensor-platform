#include <Arduino.h>
#include <ArduinoJson.h>
#include <ArduinoMqttClient.h>
#include <SensirionI2cSen66.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <Wire.h>
#include <math.h>
#include <mbedtls/base64.h>
#include <mbedtls/md.h>
#include <string.h>
#include <time.h>

#include "azure_iot_root_ca.h"

#if __has_include("secrets.h")
#include "secrets.h"
#else
#include "secrets.example.h"
#endif

#ifdef NO_ERROR
#undef NO_ERROR
#endif
#define NO_ERROR 0

namespace {

constexpr uint32_t kTelemetryIntervalMs = 60000UL;
constexpr uint32_t kNetworkRetryMs = 10000UL;
constexpr uint32_t kSasTokenLifetimeSeconds = 3600;
constexpr uint32_t kSasRefreshBeforeExpiryMs = 45UL * 60UL * 1000UL;
constexpr time_t kMinimumValidEpoch = 1700000000;

SensirionI2cSen66 sensor;
WiFiClientSecure tlsClient;
MqttClient mqttClient(tlsClient);

uint32_t nextWifiAttemptMs = 0;
uint32_t nextMqttAttemptMs = 0;
uint32_t mqttConnectedAtMs = 0;
uint32_t lastTelemetryAtMs = 0;
bool sensorReady = false;
bool clockSyncRequested = false;
bool configurationValid = false;

struct SensorReadings {
    float pm1;
    float pm25;
    float pm4;
    float pm10;
    float humidity;
    float temperature;
    float vocIndex;
    float noxIndex;
    uint16_t co2;
};

bool timeReached(uint32_t deadline) {
    return static_cast<int32_t>(millis() - deadline) >= 0;
}

void reportSensorError(const char* operation, int16_t error) {
    char message[64] = {};
    errorToString(error, message, sizeof(message));
    Serial.printf("%s failed: %s (%d)\n", operation, message, error);
}

bool configurationIsValid() {
    const bool placeholdersPresent =
        strcmp(WIFI_SSID, "replace-with-wifi-name") == 0 ||
        strcmp(WIFI_PASSWORD, "replace-with-wifi-password") == 0 ||
        strcmp(IOT_DEVICE_ID, "replace-with-registered-device-id") == 0 ||
        strcmp(IOT_DEVICE_KEY_BASE64, "replace-with-device-primary-key") == 0;

    if (placeholdersPresent) {
        Serial.println(
            "Create include/secrets.h from secrets.example.h and set the Wi-Fi "
            "and registered device credentials.");
        return false;
    }

    if (strlen(IOT_HUB_HOST) == 0 || strlen(IOT_DEVICE_ID) == 0 ||
        strlen(IOT_DEVICE_KEY_BASE64) == 0) {
        Serial.println("IoT Hub configuration is incomplete.");
        return false;
    }

    return true;
}

bool initializeSensor() {
    sensor.begin(Wire, SEN66_I2C_ADDR_6B);

    int16_t error = sensor.deviceReset();
    if (error != NO_ERROR) {
        reportSensorError("deviceReset", error);
        return false;
    }

    delay(1200);
    error = sensor.startContinuousMeasurement();
    if (error != NO_ERROR) {
        reportSensorError("startContinuousMeasurement", error);
        return false;
    }

    delay(1100);
    Serial.println("SEN66 measurement started.");
    return true;
}

bool readSensor(SensorReadings& readings) {
    int16_t error = sensor.readMeasuredValues(
        readings.pm1, readings.pm25, readings.pm4, readings.pm10,
        readings.humidity, readings.temperature, readings.vocIndex,
        readings.noxIndex, readings.co2);
    if (error != NO_ERROR) {
        reportSensorError("readMeasuredValues", error);
        return false;
    }

    const bool finiteValues =
        isfinite(readings.pm1) && isfinite(readings.pm25) &&
        isfinite(readings.pm4) && isfinite(readings.pm10) &&
        isfinite(readings.humidity) && isfinite(readings.temperature) &&
        isfinite(readings.vocIndex) && isfinite(readings.noxIndex);
    const bool schemaRangesValid =
        readings.pm1 >= 0 && readings.pm25 >= 0 && readings.pm4 >= 0 &&
        readings.pm10 >= 0 && readings.humidity >= 0 &&
        readings.humidity <= 100 && readings.vocIndex >= 0 &&
        readings.noxIndex >= 0;

    if (!finiteValues || !schemaRangesValid) {
        Serial.println("SEN66 returned readings outside the telemetry schema.");
        return false;
    }

    return true;
}

String urlEncode(const String& input) {
    static constexpr char kHex[] = "0123456789ABCDEF";
    String output;
    output.reserve(input.length() * 3);

    for (size_t i = 0; i < input.length(); ++i) {
        const uint8_t value = static_cast<uint8_t>(input[i]);
        const bool unreserved =
            (value >= 'a' && value <= 'z') ||
            (value >= 'A' && value <= 'Z') ||
            (value >= '0' && value <= '9') || value == '-' || value == '_' ||
            value == '.' || value == '~';

        if (unreserved) {
            output += static_cast<char>(value);
        } else {
            output += '%';
            output += kHex[value >> 4];
            output += kHex[value & 0x0F];
        }
    }

    return output;
}

bool createSasToken(String& token) {
    const time_t now = time(nullptr);
    if (now < kMinimumValidEpoch) {
        Serial.println("Waiting for synchronized UTC time before SAS auth.");
        return false;
    }

    uint8_t decodedKey[128] = {};
    size_t decodedKeyLength = 0;
    const int decodeResult = mbedtls_base64_decode(
        decodedKey, sizeof(decodedKey), &decodedKeyLength,
        reinterpret_cast<const unsigned char*>(IOT_DEVICE_KEY_BASE64),
        strlen(IOT_DEVICE_KEY_BASE64));
    if (decodeResult != 0 || decodedKeyLength == 0) {
        memset(decodedKey, 0, sizeof(decodedKey));
        Serial.printf("Device key is not valid base64 (error %d).\n", decodeResult);
        return false;
    }

    String resourceUri =
        String(IOT_HUB_HOST) + "/devices/" + String(IOT_DEVICE_ID);
    resourceUri.toLowerCase();
    const String encodedResourceUri = urlEncode(resourceUri);

    const uint64_t expiry =
        static_cast<uint64_t>(now) + kSasTokenLifetimeSeconds;
    char expiryText[24] = {};
    snprintf(expiryText, sizeof(expiryText), "%llu",
             static_cast<unsigned long long>(expiry));
    const String stringToSign = encodedResourceUri + "\n" + expiryText;

    const mbedtls_md_info_t* sha256 =
        mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
    uint8_t signature[32] = {};
    const int hmacResult =
        sha256 == nullptr
            ? -1
            : mbedtls_md_hmac(
                  sha256, decodedKey, decodedKeyLength,
                  reinterpret_cast<const unsigned char*>(stringToSign.c_str()),
                  stringToSign.length(), signature);
    memset(decodedKey, 0, sizeof(decodedKey));
    if (hmacResult != 0) {
        Serial.println("Unable to create the device SAS signature.");
        return false;
    }

    unsigned char encodedSignature[64] = {};
    size_t encodedSignatureLength = 0;
    if (mbedtls_base64_encode(
            encodedSignature, sizeof(encodedSignature), &encodedSignatureLength,
            signature, sizeof(signature)) != 0) {
        Serial.println("Unable to encode the device SAS signature.");
        return false;
    }

    const String signatureBase64(
        reinterpret_cast<const char*>(encodedSignature),
        encodedSignatureLength);
    token = "SharedAccessSignature sr=" + encodedResourceUri +
            "&sig=" + urlEncode(signatureBase64) + "&se=" + expiryText;
    return true;
}

bool clockIsSynchronized() {
    return time(nullptr) >= kMinimumValidEpoch;
}

bool connectMqtt() {
    String sasToken;
    if (!createSasToken(sasToken)) {
        return false;
    }

    const String username =
        String(IOT_HUB_HOST) + "/" + IOT_DEVICE_ID +
        "/?api-version=2021-04-12";
    mqttClient.setId(IOT_DEVICE_ID);
    mqttClient.setUsernamePassword(username, sasToken);

    if (!mqttClient.connect(IOT_HUB_HOST, 8883)) {
        Serial.printf("IoT Hub MQTT connection failed (code %d).\n",
                      mqttClient.connectError());
        mqttClient.stop();
        return false;
    }

    mqttConnectedAtMs = millis();
    lastTelemetryAtMs = mqttConnectedAtMs - kTelemetryIntervalMs;
    Serial.println("Connected to IoT Hub over MQTT/TLS.");
    return true;
}

bool buildTelemetry(const SensorReadings& readings, String& payload) {
    const time_t now = time(nullptr);
    struct tm utcTime = {};
    if (now < kMinimumValidEpoch || gmtime_r(&now, &utcTime) == nullptr) {
        Serial.println("Cannot create telemetry without a valid UTC timestamp.");
        return false;
    }

    char capturedAt[21] = {};
    if (strftime(capturedAt, sizeof(capturedAt), "%Y-%m-%dT%H:%M:%SZ",
                 &utcTime) == 0) {
        Serial.println("Unable to format the telemetry timestamp.");
        return false;
    }

    JsonDocument document;
    document["schemaVersion"] = 1;
    document["capturedAt"] = capturedAt;
    JsonObject values = document["readings"].to<JsonObject>();
    values["pm1_0_ug_m3"] = readings.pm1;
    values["pm2_5_ug_m3"] = readings.pm25;
    values["pm4_0_ug_m3"] = readings.pm4;
    values["pm10_0_ug_m3"] = readings.pm10;
    values["temperature_c"] = readings.temperature;
    values["relative_humidity_pct"] = readings.humidity;
    values["co2_ppm"] = readings.co2;
    values["voc_index"] = readings.vocIndex;
    values["nox_index"] = readings.noxIndex;

    payload.reserve(measureJson(document) + 1);
    serializeJson(document, payload);
    return payload.length() > 0;
}

bool publishTelemetry() {
    SensorReadings readings = {};
    if (!readSensor(readings)) {
        return false;
    }

    String payload;
    if (!buildTelemetry(readings, payload)) {
        return false;
    }

    const String topic =
        "devices/" + String(IOT_DEVICE_ID) +
        "/messages/events/$.ct=application%2Fjson%3Bcharset%3Dutf-8";
    if (!mqttClient.beginMessage(topic, payload.length(), false, 1, false)) {
        Serial.println("Unable to begin the QoS 1 telemetry publish.");
        return false;
    }

    const size_t written = mqttClient.write(
        reinterpret_cast<const uint8_t*>(payload.c_str()), payload.length());
    if (written != payload.length()) {
        Serial.println("Telemetry payload write was incomplete.");
        mqttClient.stop();
        return false;
    }

    if (!mqttClient.endMessage()) {
        Serial.println("Telemetry publish did not receive a QoS 1 acknowledgment.");
        mqttClient.stop();
        return false;
    }

    Serial.println("Telemetry published and acknowledged by IoT Hub.");
    Serial.println(payload);
    return true;
}

void startWifi() {
    WiFi.mode(WIFI_STA);
    WiFi.setAutoReconnect(true);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    nextWifiAttemptMs = millis() + kNetworkRetryMs;
    Serial.println("Connecting to Wi-Fi.");
}

}  // namespace

void setup() {
    Serial.begin(115200);
    delay(100);
    Serial.println("\nAir sensor firmware starting.");

    configurationValid = configurationIsValid();
    if (!configurationValid) {
        return;
    }

    Wire.begin();
    sensorReady = initializeSensor();

    tlsClient.setCACert(AZURE_IOT_ROOT_CA);
    mqttClient.setKeepAliveInterval(60000);
    mqttClient.setConnectionTimeout(15000);
    startWifi();
}

void loop() {
    if (!configurationValid) {
        delay(1000);
        return;
    }

    if (!sensorReady) {
        sensorReady = initializeSensor();
        if (!sensorReady) {
            delay(kNetworkRetryMs);
            return;
        }
    }

    if (WiFi.status() != WL_CONNECTED) {
        if (mqttClient.connected()) {
            mqttClient.stop();
        }
        if (timeReached(nextWifiAttemptMs)) {
            startWifi();
        }
        delay(100);
        return;
    }

    if (!clockSyncRequested) {
        configTime(0, 0, "time.cloudflare.com", "pool.ntp.org");
        clockSyncRequested = true;
    }
    if (!clockIsSynchronized()) {
        delay(250);
        return;
    }

    if (!mqttClient.connected()) {
        if (timeReached(nextMqttAttemptMs)) {
            nextMqttAttemptMs = millis() + kNetworkRetryMs;
            connectMqtt();
        }
        delay(10);
        return;
    }

    mqttClient.poll();
    const uint32_t now = millis();
    if (now - mqttConnectedAtMs >= kSasRefreshBeforeExpiryMs) {
        Serial.println("Refreshing the time-limited IoT Hub SAS connection.");
        mqttClient.stop();
        return;
    }

    if (now - lastTelemetryAtMs >= kTelemetryIntervalMs) {
        lastTelemetryAtMs = now;
        publishTelemetry();
    }

    delay(10);
}
