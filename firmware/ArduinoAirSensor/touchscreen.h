#pragma once

#include <Arduino.h>

namespace touchscreen {
constexpr size_t metricCount = 9;
constexpr size_t remoteRoomCount = 2;
using Values = float[metricCount];
struct Room { const char* id; const char* label; };

bool begin(Room local, const Room (&remote)[remoteRoomCount], bool photoRelayConfigured);
void update(const Values& values);
void tick();
void pollWeather();
void pollCloud(const char* url, const char* functionKey, const char* rootCa);
void pollPhotos(const char* url, const char* functionKey, const char* rootCa);
}
