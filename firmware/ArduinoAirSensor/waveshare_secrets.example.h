#pragma once
#include "touchscreen.h"

static constexpr char WIFI_SSID[] = "replace-with-wifi-name";
static constexpr char WIFI_PASSWORD[] = "replace-with-wifi-password";
static constexpr char IOT_HUB_HOST[] = "airq-hub-vhxpgmr5we662.azure-devices.net";
static constexpr char IOT_DEVICE_ID[] = "airq-sensor-02";
static constexpr char IOT_DEVICE_KEY_BASE64[] = "replace-with-device-primary-key";
static constexpr char TOUCHSCREEN_LOCAL_LABEL[] = "Local room";

static constexpr char TOUCHSCREEN_API_URL[] =
    "https://airq-func-vhxpgmr5we662.azurewebsites.net/api/touchscreen/telemetry";
static constexpr char TOUCHSCREEN_FUNCTION_KEY[] = "";

// Optional: relay base URL including /api/photos, with no trailing slash.
// Use a function-level display_photos key, never a host or admin key.
// #define PHOTO_RELAY_URL "https://your-relay.azurewebsites.net/api/photos"
// #define PHOTO_RELAY_FUNCTION_KEY "replace-with-photo-relay-function-key"

// Only configured room tabs are shown. Keep actual room names in the local file.
static constexpr touchscreen::Room TOUCHSCREEN_REMOTE_ROOMS[] = {
    {"airq-sensor-00", "Room 1"},
    {"airq-sensor-01", "Room 2"},
};
