#ifdef AIR_SENSOR_WAVESHARE

#include "touchscreen.h"
#include "screen_frame.h"
#include "screen_motion.h"
#include "screen_readings.h"
#include "weather_root_ca.h"

#include <Adafruit_GFX.h>
#include <Fonts/FreeSans9pt7b.h>
#include <Fonts/FreeSans12pt7b.h>
#include <Fonts/FreeSans18pt7b.h>
#include <Fonts/FreeSansBold18pt7b.h>
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <JPEGDEC.h>
#include <Preferences.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <Wire.h>
#include <esp_lcd_panel_ops.h>
#include <esp_lcd_panel_rgb.h>
#include <math.h>
#include <memory>
#include <new>
#include <time.h>

namespace touchscreen {
namespace {
constexpr int width = 800;
constexpr int height = 480;
constexpr size_t frameBytes = width * height * sizeof(uint16_t);
constexpr size_t bins = 48;
constexpr size_t localCapacity = 60;
constexpr size_t roomCount = remoteRoomCount + 1;
constexpr int historyCount = roomCount * metricCount;
constexpr uint32_t screenIdleMs = 120000;
constexpr uint32_t photoLoadTimeoutMs = 25000;
constexpr uint32_t snapshotRefreshMs = 120000;
constexpr uint32_t selectedRefreshMs = 300000;
constexpr uint32_t historyRefreshMs = 1800000;
constexpr uint32_t retryMs = 30000;
constexpr int tabX = 24, tabY = 76, tabWidth = 242, tabHeight = 47, tabStep = 255;
constexpr int cardX = 24, cardY = 173, cardWidth = 116, cardHeight = 83;
constexpr int cardStepX = 125, cardStepY = 94;
constexpr int headerY = 19, headerHeight = 42, viewWidth = 103;
constexpr int weatherX = 221, alertsX = 332, settingsX = 443;
constexpr int settingsBackX = width - 24 - viewWidth;
constexpr int themeX = 546, themeWidth = 206, themeHeight = 48;
constexpr int themeY = 92, screensaverY = 190, slideshowY = 288, motionY = 386;
constexpr int photoControlsY = 423, photoControlsHeight = 48;
constexpr uint32_t weatherRefreshMs = 1800000, weatherMaxAgeMs = 5400000;
constexpr char weatherUrl[] =
    "https://api.open-meteo.com/v1/forecast?latitude=48.1374&longitude=11.5755"
    "&current=temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m,precipitation,cloud_cover,weather_code,is_day"
    "&hourly=temperature_2m,weather_code,precipitation_probability"
    "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset"
    "&timezone=Europe%2FBerlin&forecast_days=4";
constexpr int weatherTabCount = 3;
constexpr const char* daypartTimes[] = {"09:00", "15:00", "21:00"};
constexpr const char* daypartNames[] = {"Morning", "Afternoon", "Evening"};
struct Palette {
    uint16_t background, surface, ink, muted, accent, onAccent, tint, border;
    uint16_t alertBg, alertInk;
};
constexpr uint16_t rgb565(uint32_t rgb) {
    return ((rgb >> 8) & 0xF800) | ((rgb >> 5) & 0x07E0) | ((rgb >> 3) & 0x001F);
}
constexpr Palette light{0xEFBF, 0xFFFF, 0x112D, 0x52CF, rgb565(0x087363), 0xFFFF, 0xD77B, 0xCEBA,
                        rgb565(0xFFF0E3), rgb565(0x8B3513)};
constexpr Palette dark{rgb565(0x101820), rgb565(0x1C2834), rgb565(0xF1F6FA),
                       rgb565(0xB4C4D0), rgb565(0x67E0C1), rgb565(0x102720),
                       rgb565(0x20463F), rgb565(0x465A68), rgb565(0x462B20), rgb565(0xFFD09E)};
constexpr char themeKey[] = "dark-mode";
constexpr char motionKey[] = "ken-burns";
constexpr char screensaverKey[] = "idle-photos";

struct Metric { const char* key; const char* label; const char* units; };
constexpr Metric metrics[metricCount] = {
    {"co2_ppm", "CO2", "ppm"}, {"pm2_5_ug_m3", "PM2.5", "ug/m3"},
    {"temperature_c", "Temperature", "C"}, {"relative_humidity_pct", "Humidity", "%"},
    {"pm1_0_ug_m3", "PM1", "ug/m3"}, {"pm4_0_ug_m3", "PM4", "ug/m3"},
    {"pm10_0_ug_m3", "PM10", "ug/m3"}, {"voc_index", "VOC", "index"},
    {"nox_index", "NOx", "index"},
};
constexpr size_t cardOrder[] = {2, 3, 0, 4, 1, 5, 6, 7, 8};

struct CloudData {
    enum State : uint8_t { Pending, Unavailable, Ready } state = Pending;
    bool hasSamples = false;
    float series[bins]{};
};
struct RoomSnapshot { uint32_t fetched = 0; time_t at = 0; Values readings{}; };
struct LocalSample { uint32_t at; Values values; };
struct DayForecast {
    char date[11]{};
    int code = -1, rain = -1;
    float low = NAN, high = NAN;
};
struct WeatherPeriod {
    float temperature = NAN;
    int code = -1, rain = -1;
};
struct Forecast {
    DayForecast days[4];
    WeatherPeriod periods[3];
    float temperature = NAN, humidity = NAN, wind = NAN, precipitation = NAN;
    int utcOffset = 0, code = -1, direction = -1, clouds = -1;
    bool daylight = true;
    char sunrise[6]{}, sunset[6]{};
    uint32_t fetched = 0;
    bool attempted = false;
};
enum class View { History, Weather, Alerts, Settings, Photos };
enum class PhotoState { Loading, Ready, Empty, Unavailable };

struct PhotoReply {
    PhotoState state = PhotoState::Loading;
    uint16_t* frame = nullptr;
    int count = 0, position = 0;
};

Room rooms[roomCount];
esp_lcd_panel_handle_t panel = nullptr;
uint16_t* pixels = nullptr;
uint16_t* previousFrame = nullptr;
bool framePresented = false;
uint8_t touchAddress = 0;
int room = 0;
int metric = 0;
View view = View::History;
View viewBeforeSettings = View::History;
View viewBeforePhotos = View::Settings;
int weatherTab = 0;
bool fingerDown = false;
bool screenAsleep = false;
bool darkMode = false;
bool kenBurns = false, relayConfigured = false, photoLoading = false;
bool idlePhotos = false, automaticPhotos = false;
uint16_t* photoFrame = nullptr;
uint32_t photoStarted = 0, photoRequestedAt = 0;
int photoCount = 0, photoPosition = 0;
PhotoState photoState = PhotoState::Loading;
portMUX_TYPE photoLock = portMUX_INITIALIZER_UNLOCKED;
uint32_t photoGeneration = 0;
bool photoRequested = false, photoReplyReady = false;
int photoDirection = 0;
PhotoReply photoReply;
bool themeStorageReady = false;
Preferences themeStorage;
uint32_t lastActivity = 0;
uint32_t nextTouch = 0;
uint32_t nextDraw = 0;
bool localReady = false;
Values local;
uint32_t localAt = 0;
LocalSample localHistory[localCapacity];
size_t localCount = 0;
size_t localWrite = 0;
portMUX_TYPE cloudLock = portMUX_INITIALIZER_UNLOCKED;
int requestedSelection = 0;
CloudData histories[historyCount];
RoomSnapshot roomSnapshots[roomCount];
Forecast forecast;

class Screen : public Adafruit_GFX {
public:
    Screen() : Adafruit_GFX(800, 480) {}
    void drawPixel(int16_t x, int16_t y, uint16_t color) override {
        if (x >= 0 && x < width() && y >= 0 && y < height()) pixels[y * width() + x] = color;
    }
    void fillScreen(uint16_t color) override {
        const int count = width() * height();
        for (int i = 0; i < count; ++i) pixels[i] = color;
    }
} screen;

bool expanderWrite(uint8_t address, uint8_t data) {
    Wire.beginTransmission(address);
    Wire.write(data);
    const auto status = Wire.endTransmission();
    if (status == 0) return true;
    Serial.printf("LCD expander command 0x%02X failed (%u).\n", address, status);
    return false;
}

bool setBacklight(bool enabled) {
    return expanderWrite(0x38, enabled ? 0xFF : 0xFB);
}

bool panelCheck(const char* operation, esp_err_t result) {
    if (result == ESP_OK) return true;
    Serial.printf("LCD %s failed: %s\n", operation, esp_err_to_name(result));
    return false;
}

bool startPanel() {
    if (!psramFound() || !(pixels = static_cast<uint16_t*>(ps_malloc(frameBytes))) ||
        !(previousFrame = static_cast<uint16_t*>(ps_malloc(frameBytes)))) {
        free(pixels);
        pixels = nullptr;
        Serial.println("LCD requires octal PSRAM for RGB565 framebuffers.");
        return false;
    }
    // EXIO3 resets LCD; EXIO2 enables backlight. Leave other expander outputs high.
    if (!expanderWrite(0x38, 0xF3) || !expanderWrite(0x24, 0x01)) return false;
    delay(10);
    if (!expanderWrite(0x38, 0xFB)) return false;
    delay(100);

    esp_lcd_rgb_panel_config_t config{};
    config.clk_src = LCD_CLK_SRC_PLL160M;
    config.timings.pclk_hz = 16000000;
    config.timings.h_res = width;
    config.timings.v_res = height;
    config.timings.hsync_pulse_width = config.timings.vsync_pulse_width = 4;
    config.timings.hsync_back_porch = config.timings.hsync_front_porch = 8;
    config.timings.vsync_back_porch = config.timings.vsync_front_porch = 8;
    config.timings.flags.pclk_active_neg = true;
    config.data_width = 16;
    config.psram_trans_align = 64;
    config.hsync_gpio_num = 46;
    config.vsync_gpio_num = 3;
    config.de_gpio_num = 5;
    config.pclk_gpio_num = 7;
    config.disp_gpio_num = -1;
    constexpr int pins[] = {14, 38, 18, 17, 10, 39, 0, 45, 48, 47, 21, 1, 2, 42, 41, 40};
    for (size_t i = 0; i < config.data_width; ++i) config.data_gpio_nums[i] = pins[i];
    config.flags.fb_in_psram = true;
    return panelCheck("create", esp_lcd_new_rgb_panel(&config, &panel)) &&
           panelCheck("reset", esp_lcd_panel_reset(panel)) &&
           panelCheck("initialize", esp_lcd_panel_init(panel));
}

bool presentFrame() {
    const auto send = [](int top, int bottom, const uint16_t* frame) {
        return panelCheck("draw", esp_lcd_panel_draw_bitmap(panel, 0, top, width, bottom, frame));
    };
    if (framePresented) return sendChangedRows(pixels, previousFrame, width, height, send);
    if (!send(0, height, pixels)) return false;
    memcpy(previousFrame, pixels, frameBytes);
    framePresented = true;
    return true;
}

void requestPhoto(int direction) {
    portENTER_CRITICAL(&photoLock);
    ++photoGeneration;
    photoDirection = direction;
    photoRequested = true;
    portEXIT_CRITICAL(&photoLock);
    if (!photoFrame) photoState = PhotoState::Loading;
    photoLoading = true;
    nextDraw = photoRequestedAt = millis();
}

void closePhotos() {
    portENTER_CRITICAL(&photoLock);
    ++photoGeneration;
    photoRequested = false;
    auto* discarded = photoReply.frame;
    photoReply.frame = nullptr;
    photoReplyReady = false;
    portEXIT_CRITICAL(&photoLock);
    free(discarded);
    free(photoFrame);
    photoFrame = nullptr;
    photoCount = 0;
    photoLoading = false;
    automaticPhotos = false;
    view = viewBeforePhotos;
    nextDraw = millis();
}

void startPhotos(bool automatic = false) {
    viewBeforePhotos = view;
    view = View::Photos;
    automaticPhotos = automatic;
    if (relayConfigured) {
        requestPhoto(0);
        return;
    }
    photoFrame = static_cast<uint16_t*>(ps_malloc(frameBytes));
    if (!photoFrame) {
        Serial.println("Unable to allocate slideshow preview frame.");
        photoState = PhotoState::Unavailable;
    } else {
        for (int y = 0; y < height; ++y) {
            screen.drawFastHLine(0, y, width, rgb565(0x719AB5 - (y / 4) * 0x0100));
        }
        screen.fillCircle(555, 124, 54, rgb565(0xFFE399));
        screen.fillTriangle(-60, 385, 225, 100, 558, 385, rgb565(0x3E5777));
        screen.fillTriangle(175, 149, 225, 100, 293, 159, rgb565(0xDCE8F3));
        screen.fillTriangle(290, 385, 570, 191, 862, 385, rgb565(0x315C6B));
        screen.fillRect(0, 371, width, 109, rgb565(0x246688));
        for (int i = 0; i < 12; ++i) {
            screen.drawFastHLine(455 - i * 8, 378 + i * 7, 82 + i * 16, rgb565(0x5C91A7));
        }
        memcpy(photoFrame, pixels, frameBytes);
        photoState = PhotoState::Ready;
        photoStarted = millis();
        photoPosition = 0;
        Serial.printf("Synthetic slideshow preview ready (Ken Burns %s).\n", kenBurns ? "on" : "off");
    }
    nextDraw = millis();
}

bool touchRead(uint16_t reg, uint8_t* data, size_t size) {
    Wire.beginTransmission(touchAddress);
    Wire.write(reg >> 8);
    Wire.write(reg & 0xFF);
    if (Wire.endTransmission(false) != 0 ||
        Wire.requestFrom(touchAddress, size) != size) return false;
    for (size_t i = 0; i < size; ++i) data[i] = Wire.read();
    return true;
}

int tabAt(int x, int y, int count) {
    if (x < tabX || y < tabY || y >= tabY + tabHeight) return -1;
    const int offset = x - tabX;
    if (offset % tabStep >= tabWidth || offset / tabStep >= count) return -1;
    return offset / tabStep;
}

void updateTouch() {
    uint8_t status;
    if (!touchAddress || !touchRead(0x814E, &status, 1) || !(status & 0x80)) return;
    uint8_t point[5];
    const bool pressed = (status & 0x0F) != 0;
    const bool pointRead = pressed && !fingerDown && touchRead(0x814F, point, sizeof(point));
    Wire.beginTransmission(touchAddress);
    Wire.write(0x81);
    Wire.write(0x4E);
    Wire.write(0);
    if (Wire.endTransmission() != 0) {
        Serial.println("GT911 status could not be cleared.");
        return;
    }
    fingerDown = pressed;
    if (pressed) lastActivity = millis();
    if (pressed && screenAsleep) {
        if (setBacklight(true)) {
            screenAsleep = false;
            nextDraw = lastActivity;
            Serial.println("Touchscreen woke on touch.");
        }
        return;
    }
    if (pressed && automaticPhotos) {
        closePhotos();
        return;
    }
    if (!pointRead) return;
    const int x = point[1] | (point[2] << 8);
    const int y = point[3] | (point[4] << 8);
    if (view == View::Photos) {
        if (y >= photoControlsY && y < photoControlsY + photoControlsHeight) {
            if (x >= 660 && x < 776) closePhotos();
            else if (!photoLoading && photoCount > 1) {
                if (x >= 24 && x < 140) requestPhoto(-1);
                else if (x >= 152 && x < 268) requestPhoto(1);
            }
        }
        return;
    }
    if (view == View::Settings) {
        if (x >= settingsBackX && x < settingsBackX + viewWidth &&
            y >= headerY && y < headerY + headerHeight) {
            view = viewBeforeSettings;
            nextDraw = millis();
        } else if (x >= themeX && x < themeX + themeWidth) {
            if (y >= themeY && y < themeY + themeHeight) {
                darkMode = !darkMode;
                if (themeStorageReady && themeStorage.putBool(themeKey, darkMode) == 0) {
                    Serial.println("Unable to save touchscreen theme.");
                }
                nextDraw = millis();
            } else if (y >= screensaverY && y < screensaverY + themeHeight) {
                idlePhotos = !idlePhotos;
                if (themeStorageReady && themeStorage.putBool(screensaverKey, idlePhotos) == 0) {
                    Serial.println("Unable to save idle screensaver setting.");
                }
                nextDraw = millis();
            } else if (y >= motionY && y < motionY + themeHeight) {
                kenBurns = !kenBurns;
                if (themeStorageReady && themeStorage.putBool(motionKey, kenBurns) == 0) {
                    Serial.println("Unable to save slideshow motion setting.");
                }
                nextDraw = millis();
            } else if (y >= slideshowY && y < slideshowY + themeHeight) {
                startPhotos();
            }
        }
        return;
    }
    if (y >= headerY && y < headerY + headerHeight) {
        if (x >= settingsX && x < settingsX + viewWidth) {
            viewBeforeSettings = view;
            view = View::Settings;
            nextDraw = millis();
            return;
        }
        const auto target = x >= weatherX && x < weatherX + viewWidth ? View::Weather :
                            x >= alertsX && x < alertsX + viewWidth ? View::Alerts : View::History;
        if (target != View::History) {
            view = view == target ? View::History : target;
            nextDraw = millis();
            return;
        }
    }
    if (view == View::Weather) {
        const int selected = tabAt(x, y, weatherTabCount);
        if (selected >= 0) {
            weatherTab = selected;
            nextDraw = millis();
        }
        return;
    }
    const int previous = room * metricCount + metric;
    const int selectedRoom = tabAt(x, y, roomCount);
    if (selectedRoom >= 0) room = selectedRoom;
    if (x >= cardX && y >= cardY) {
        const int dx = x - cardX, dy = y - cardY;
        const int col = dx / cardStepX, row = dy / cardStepY;
        if (col < 3 && row < 3 && dx % cardStepX < cardWidth && dy % cardStepY < cardHeight) {
            metric = cardOrder[row * 3 + col];
            view = View::History;
            nextDraw = millis();
        }
    }
    const int selection = room * metricCount + metric;
    if (selection != previous) {
        portENTER_CRITICAL(&cloudLock);
        requestedSelection = selection;
        portEXIT_CRITICAL(&cloudLock);
        nextDraw = millis();
    }
}

void text(int x, int y, const GFXfont& font, uint16_t color, const char* label) {
    screen.setFont(&font);
    screen.setCursor(x, y);
    screen.setTextColor(color);
    screen.print(label);
}

void viewButton(const Palette& colors, int x, const char* label, bool active, bool centered = false) {
    screen.fillRoundRect(x, headerY, viewWidth, headerHeight, 13, active ? colors.accent : colors.surface);
    if (!active) screen.drawRoundRect(x, headerY, viewWidth, headerHeight, 13, colors.border);
    int labelX = x + 12, labelY = headerY + 27;
    if (centered) {
        int16_t left, top;
        uint16_t labelWidth, labelHeight;
        screen.setFont(&FreeSans9pt7b);
        screen.getTextBounds(label, 0, 0, &left, &top, &labelWidth, &labelHeight);
        labelX = x + (viewWidth - labelWidth) / 2 - left;
        labelY = headerY + (headerHeight - labelHeight) / 2 - top;
    }
    text(labelX, labelY, FreeSans9pt7b, active ? colors.onAccent : colors.ink, label);
}

void drawSettings(const Palette& colors) {
    text(25, 48, FreeSansBold18pt7b, colors.ink, "Settings");
    viewButton(colors, settingsBackX, "Back", false, true);
    const auto panel = [&](int y, int h) {
        screen.fillRoundRect(24, y, 752, h, 15, colors.surface);
        screen.drawRoundRect(24, y, 752, h, 15, colors.border);
    };
    const auto row = [&](int y, const char* title, const char* detail, const char* action) {
        text(48, y + 13, FreeSans12pt7b, colors.ink, title);
        text(48, y + 42, FreeSans9pt7b, colors.muted, detail);
        screen.fillRoundRect(themeX, y, themeWidth, themeHeight, 13, colors.accent);
        text(themeX + 16, y + 30, FreeSans9pt7b, colors.onAccent, action);
    };
    panel(themeY - 20, 88);
    row(themeY, "Display appearance", darkMode ? "Current theme: Dark" : "Current theme: Light",
        darkMode ? "Use light mode" : "Use dark mode");
    panel(screensaverY - 20, 88);
    row(screensaverY, "Idle screensaver",
        idlePhotos ? (relayConfigured ? "Photo slideshow after 2 minutes" : "Photo slideshow - relay not configured") :
                     "Black screen after 2 minutes",
        idlePhotos ? "Use black screen" : "Use photo slideshow");
    panel(slideshowY - 20, motionY - slideshowY + 88);
    row(slideshowY, "Photo slideshow", relayConfigured ? "Show photos from today's playlist" :
        "Synthetic image only - photo relay not configured",
        relayConfigured ? "Start slideshow" : "Preview slideshow");
    screen.drawFastHLine(48, motionY - 18, 704, colors.border);
    text(64, motionY + 13, FreeSans9pt7b, colors.ink, "Ken Burns effect");
    text(64, motionY + 42, FreeSans9pt7b, colors.muted, "Slow pan and zoom");
    constexpr int switchX = themeX + themeWidth - 68, switchWidth = 68;
    constexpr int switchY = motionY + 7, switchHeight = 34;
    text(switchX - 36, motionY + 30, FreeSans9pt7b, colors.ink, kenBurns ? "On" : "Off");
    screen.fillRoundRect(switchX, switchY, switchWidth, switchHeight, 17,
                         kenBurns ? colors.accent : colors.background);
    screen.drawRoundRect(switchX, switchY, switchWidth, switchHeight, 17,
                         kenBurns ? colors.accent : colors.border);
    screen.fillCircle(switchX + (kenBurns ? switchWidth - 17 : 17), switchY + 17, 12,
                      kenBurns ? colors.onAccent : colors.muted);
}

bool drawPhotos(const Palette& colors, uint32_t now) {
    if (photoState == PhotoState::Ready && photoFrame) {
        if (kenBurns) {
            static uint16_t columns[width];
            uint32_t elapsed = now - photoStarted;
            if (photoCount <= 1) {
                elapsed %= 2 * photoDurationMs;
                if (elapsed > photoDurationMs) elapsed = 2 * photoDurationMs - elapsed;
            }
            const auto crop = photoCrop(width, height, elapsed, true, photoPosition % 2 != 0);
            renderPhoto(photoFrame, pixels, width, height, crop, columns);
        } else {
            memcpy(pixels, photoFrame, frameBytes);
        }
    } else if (automaticPhotos) {
        screen.fillScreen(0);
    } else {
        screen.fillScreen(colors.background);
        const char* status = photoState == PhotoState::Empty ? "No photos for today" :
                             photoState == PhotoState::Unavailable ? "Slideshow unavailable" :
                             WiFi.status() != WL_CONNECTED ? "Waiting for Wi-Fi..." : "Loading today's photos...";
        text(30, 100, FreeSansBold18pt7b, colors.ink, status);
    }
    const auto button = [&](int x, const char* label) {
        screen.fillRoundRect(x, photoControlsY, 116, photoControlsHeight, 13, colors.surface);
        text(x + 15, photoControlsY + 30, FreeSans9pt7b, colors.ink, label);
    };
    if (!automaticPhotos) {
        button(660, "Done");
        if (!photoLoading && photoCount > 1) {
            button(24, "Previous");
            button(152, "Next");
        }
        if (!relayConfigured && photoState == PhotoState::Ready) {
            screen.fillRoundRect(24, photoControlsY, 186, photoControlsHeight, 13, colors.surface);
            text(39, photoControlsY + 30, FreeSans9pt7b, colors.ink, "Synthetic preview");
        }
    }
    if (!kenBurns || photoState != PhotoState::Ready) return presentFrame();
    framePresented = false;
    return panelCheck("photo draw", esp_lcd_panel_draw_bitmap(panel, 0, 0, width, height, pixels));
}

bool matchesLocalDate(const Forecast& data, time_t utc) {
    const time_t localTime = utc + data.utcOffset;
    struct tm berlin;
    char today[11];
    return data.days[0].date[0] && gmtime_r(&localTime, &berlin) &&
           strftime(today, sizeof(today), "%Y-%m-%d", &berlin) && strcmp(data.days[0].date, today) == 0;
}

const char* weatherDescription(int code) {
    if (code == 0) return "Clear";
    if (code == 1 || code == 2) return "Partly cloudy";
    if (code == 3) return "Overcast";
    if (code == 45 || code == 48) return "Fog";
    if (code >= 51 && code <= 57) return "Drizzle";
    if (code >= 61 && code <= 67) return "Rain";
    if (code >= 71 && code <= 77) return "Snow";
    if (code >= 80 && code <= 82) return "Rain showers";
    if (code == 85 || code == 86) return "Snow showers";
    if (code >= 95) return "Thunderstorms";
    return "No condition data";
}

void weatherIcon(const Palette& colors, int x, int y, int scale, int code, bool daylight, bool windy = false) {
    if (code < 0) return;
    const auto circle = [=](int dx, int dy, int radius, uint16_t color) {
        screen.fillCircle(x + dx * scale, y + dy * scale, radius * scale, color);
    };
    const auto line = [=](int x0, int y0, int x1, int y1, uint16_t color) {
        const bool horizontal = abs(x1 - x0) >= abs(y1 - y0);
        for (int i = 0; i < scale; ++i) {
            const int dx = horizontal ? 0 : i - scale / 2;
            const int dy = horizontal ? i - scale / 2 : 0;
            screen.drawLine(x + x0 * scale + dx, y + y0 * scale + dy,
                            x + x1 * scale + dx, y + y1 * scale + dy, color);
        }
    };
    if (code == 0 && !daylight) {
        circle(0, 0, 11, colors.accent);
        circle(5, -5, 9, colors.surface);
    } else if (code <= 2) {
        const int s = code ? -5 : 0;
        circle(s, s, 7, colors.accent);
        circle(s, s, 6, colors.surface);
        for (const int dx : {-1, 0, 1}) for (const int dy : {-1, 0, 1}) {
            if (dx || dy) line(s + dx * 10, s + dy * 10, s + dx * 14, s + dy * 14, colors.accent);
        }
    }
    if (code != 0) {
        const int cy = code <= 2 ? 4 : -2;
        circle(-6, cy, 5, colors.muted);
        circle(0, cy - 4, 7, colors.muted);
        circle(7, cy, 5, colors.muted);
        screen.fillRoundRect(x - 11 * scale, y + cy * scale, 23 * scale, 6 * scale, 3 * scale, colors.muted);
        if (code == 45 || code == 48) {
            line(-9, 8, 9, 8, colors.muted);
            line(-6, 12, 6, 12, colors.muted);
        } else if ((code >= 71 && code <= 77) || code == 85 || code == 86) {
            for (const int dx : {-7, 0, 7}) circle(dx, 10, 2, colors.accent);
        } else if (code >= 95) {
            line(3, 4, -3, 10, colors.accent);
            line(-3, 10, 3, 10, colors.accent);
            line(3, 10, -1, 15, colors.accent);
        } else if (code >= 51) {
            for (const int dx : {-7, 0, 7}) line(dx, 8, dx - 2, 13, colors.accent);
        }
    }
    if (windy) {
        line(-10, 18, 8, 18, colors.accent);
        line(-5, 22, 12, 22, colors.accent);
    }
}

void drawWeather(const Palette& colors, const Forecast& data, uint32_t now, time_t utc) {
    constexpr const char* tabs[weatherTabCount] = {"Now", "Today", "Next 3 days"};
    for (int i = 0; i < weatherTabCount; ++i) {
        const int x = tabX + i * tabStep;
        const bool active = weatherTab == i;
        screen.fillRoundRect(x, tabY, tabWidth, tabHeight, 13, active ? colors.accent : colors.surface);
        if (!active) screen.drawRoundRect(x, tabY, tabWidth, tabHeight, 13, colors.border);
        text(x + 16, tabY + 30, FreeSans12pt7b, active ? colors.onAccent : colors.ink, tabs[i]);
    }
    const auto panel = [&colors](int x, int w) {
        screen.fillRoundRect(x, 146, w, 294, 15, colors.surface);
        screen.drawRoundRect(x, 146, w, 294, 15, colors.border);
    };
    if (!matchesLocalDate(data, utc) || now - data.fetched >= weatherMaxAgeMs) {
        panel(tabX, 752);
        const char* message = WiFi.status() != WL_CONNECTED ? "Waiting for Wi-Fi" :
                              data.attempted ? "Forecast unavailable" : "Loading forecast...";
        text(49, 213, FreeSans18pt7b, colors.ink, message);
    } else if (weatherTab == 0) {
        panel(tabX, 372);
        panel(410, 366);
        text(48, 183, FreeSans9pt7b, colors.muted, data.days[0].date);
        char line[48];
        weatherIcon(colors, 124, 269, 4, data.code, data.daylight, data.wind >= 35);
        snprintf(line, sizeof(line), "%.1f C", data.temperature);
        text(196, 264, FreeSansBold18pt7b, colors.ink, line);
        text(196, 301, FreeSans12pt7b, colors.ink, weatherDescription(data.code));
        snprintf(line, sizeof(line), "Low %.0f C  /  High %.0f C", data.days[0].low, data.days[0].high);
        text(48, 397, FreeSans12pt7b, colors.muted, line);
        text(434, 189, FreeSans18pt7b, colors.ink, "Conditions");
        snprintf(line, sizeof(line), "Humidity %.0f%%", data.humidity);
        text(434, 230, FreeSans12pt7b, colors.ink, line);
        snprintf(line, sizeof(line), "Cloud cover %d%%", data.clouds);
        text(434, 266, FreeSans12pt7b, colors.ink, line);
        constexpr const char* directions[] = {"N", "NE", "E", "SE", "S", "SW", "W", "NW"};
        snprintf(line, sizeof(line), "Wind %s %.0f km/h", directions[((data.direction + 22) / 45) % 8], data.wind);
        text(434, 302, FreeSans12pt7b, colors.ink, line);
        snprintf(line, sizeof(line), "Precip. %.1f mm (15 min)", data.precipitation);
        text(434, 338, FreeSans12pt7b, colors.ink, line);
        snprintf(line, sizeof(line), "Sunrise %s  /  Sunset %s", data.sunrise, data.sunset);
        text(434, 374, FreeSans12pt7b, colors.ink, line);
    } else {
        const bool hourly = weatherTab == 1;
        for (int i = 0; i < weatherTabCount; ++i) {
            const auto& day = data.days[i + 1];
            const auto& period = data.periods[i];
            const int x = tabX + i * tabStep;
            panel(x, tabWidth);
            text(x + 20, 190, FreeSans12pt7b, colors.ink, hourly ? daypartNames[i] : day.date);
            if (hourly) text(x + 20, 218, FreeSans9pt7b, colors.muted, daypartTimes[i]);
            const int code = hourly ? period.code : day.code;
            weatherIcon(colors, x + 84, 279, 3, code, !hourly || i != 2);
            text(x + 20, 349, FreeSans12pt7b, colors.ink, weatherDescription(code));
            char summary[32];
            if (!hourly) {
                snprintf(summary, sizeof(summary), "%.0f to %.0f C", day.low, day.high);
            } else if (isfinite(period.temperature)) {
                snprintf(summary, sizeof(summary), "%.0f C", period.temperature);
            } else {
                snprintf(summary, sizeof(summary), "--");
            }
            text(x + 20, 388, FreeSans18pt7b, colors.ink, summary);
            const int chance = hourly ? period.rain : day.rain;
            if (chance >= 0) {
                snprintf(summary, sizeof(summary), "Precipitation %d%%%s", chance, hourly ? "" : " max");
                text(x + 20, 418, FreeSans9pt7b, colors.muted, summary);
            }
        }
    }
    text(tabX, 469, FreeSans9pt7b, colors.muted, "Forecast: Open-Meteo  /  Munich local time");
}

void drawAlerts(const Palette& colors, const float* const (&current)[roomCount], int count) {
    text(434, 173, FreeSansBold18pt7b, colors.ink, "Current alerts");
    text(434, 196, FreeSans9pt7b, colors.muted, "CO2 >=1000 / PM2.5 >=15 / RH >60%");
    int y = 222;
    unsigned freshRooms = 0;
    for (size_t r = 0; r < roomCount; ++r) {
        if (!current[r]) continue;
        ++freshRooms;
        for (const auto& limit : alertLimits) {
            const float value = current[r][limit.metric];
            if (!exceeds(value, limit)) continue;
            screen.fillRoundRect(429, y - 15, 332, 21, 5, colors.alertBg);
            text(436, y, FreeSans9pt7b, colors.alertInk, rooms[r].label);
            char reading[40];
            snprintf(reading, sizeof(reading), "%s %.*f %s", metrics[limit.metric].label,
                     limit.metric == 0 ? 0 : 1, value, metrics[limit.metric].units);
            text(588, y, FreeSans9pt7b, colors.alertInk, reading);
            y += 22;
        }
    }
    if (!count) {
        text(434, 255, FreeSans12pt7b, colors.muted, freshRooms ? "No current alerts" : "No fresh readings yet");
    }
    char coverage[40];
    snprintf(coverage, sizeof(coverage), "Fresh readings from %u of %u rooms",
             freshRooms, static_cast<unsigned>(roomCount));
    text(434, 425, FreeSans9pt7b, colors.muted, coverage);
}

void plot(const Palette& colors, const float* values, size_t count, const char* startLabel) {
    constexpr int left = 480, right = 749, top = 264, bottom = 394;
    float low = INFINITY, high = -INFINITY;
    for (size_t i = 0; i < count; ++i) {
        if (isfinite(values[i])) {
            low = fminf(low, values[i]);
            high = fmaxf(high, values[i]);
        }
    }
    if (!isfinite(low)) {
        text(455, 330, FreeSans12pt7b, colors.muted, "No history yet");
        return;
    }
    if (high - low < 0.1f) { low -= 0.1f; high += 0.1f; }
    for (int i = 0; i < 3; ++i) {
        const int y = top + (bottom - top) * i / 2;
        const float value = high - (high - low) * i / 2;
        char axis[16];
        const int decimals = fabsf(value) >= 100 ? 0 : 1;
        snprintf(axis, sizeof(axis), "%.*f", decimals, value);
        screen.setFont(nullptr);
        screen.setTextColor(colors.muted);
        screen.setCursor(left - 9 - 6 * strlen(axis), y - 3);
        screen.print(axis);
        screen.drawFastHLine(left, y, right - left + 1, colors.border);
    }
    int previousX = -1, previousY = 0;
    for (size_t i = 0; i < count; ++i) {
        if (!isfinite(values[i])) { previousX = -1; continue; }
        const int x = count > 1 ? left + (right - left) * i / (count - 1) : right;
        const int y = bottom - lroundf((bottom - top) * (values[i] - low) / (high - low));
        if (previousX >= 0) {
            screen.drawLine(previousX, previousY, x, y, colors.accent);
            screen.drawLine(previousX, previousY + 1, x, y + 1, colors.accent);
        }
        screen.fillCircle(x, y, 2, colors.accent);
        previousX = x;
        previousY = y;
    }
    text(left, 425, FreeSans9pt7b, colors.muted, startLabel);
    text(right - 34, 425, FreeSans9pt7b, colors.muted, "Now");
}

void drawHistory(const Palette& colors, const CloudData& data, uint32_t now);

bool render() {
    const Palette& colors = darkMode ? dark : light;
    if (view == View::Photos) return drawPhotos(colors, millis());
    screen.fillScreen(colors.background);
    if (view == View::Settings) {
        drawSettings(colors);
        return presentFrame();
    }
    CloudData data;
    RoomSnapshot snapshots[roomCount];
    Forecast today;
    portENTER_CRITICAL(&cloudLock);
    data = histories[room * metricCount + metric];
    memcpy(snapshots, roomSnapshots, sizeof(snapshots));
    today = forecast;
    portEXIT_CRITICAL(&cloudLock);
    const uint32_t now = millis();
    const time_t utc = time(nullptr);
    const float* current[roomCount]{};
    if (localReady && now - localAt <= 15000) current[0] = local;
    for (size_t i = 1; i < roomCount; ++i) {
        const auto& snapshot = snapshots[i];
        const time_t age = utc - snapshot.at;
        if (snapshot.at && age >= 0 && age <= 600 && now - snapshot.fetched <= 180000) {
            current[i] = snapshot.readings;
        }
    }
    int alertCount = 0;
    for (const auto* readings : current) {
        if (readings) for (const auto& limit : alertLimits) alertCount += exceeds(readings[limit.metric], limit);
    }
    const float* values = room == 0 ? (localReady ? local : nullptr) :
                          (snapshots[room].at ? snapshots[room].readings : nullptr);

    const bool showWeather = view == View::Weather;
    text(25, 48, FreeSansBold18pt7b, colors.ink, showWeather ? "Munich" : "Air quality");
    viewButton(colors, weatherX, showWeather ? "Sensors" : "Weather", showWeather);
    char alertLabel[20];
    snprintf(alertLabel, sizeof(alertLabel), "Alerts (%d)", alertCount);
    viewButton(colors, alertsX, alertLabel, view == View::Alerts);
    viewButton(colors, settingsX, "Settings", false);
    if (showWeather) {
        drawWeather(colors, today, now, utc);
        return presentFrame();
    }
    for (size_t i = 0; i < roomCount; ++i) {
        const int x = tabX + i * tabStep;
        const bool selected = static_cast<int>(i) == room;
        screen.fillRoundRect(x, tabY, tabWidth, tabHeight, 13, selected ? colors.accent : colors.surface);
        if (!selected) screen.drawRoundRect(x, tabY, tabWidth, tabHeight, 13, colors.border);
        text(x + 16, tabY + 30, FreeSans12pt7b, selected ? colors.onAccent : colors.ink, rooms[i].label);
    }
    const bool fresh = current[room] != nullptr;
    const char* state = room == 0 ? (fresh ? "Live sensor" : localReady ? "Last reading" : "Starting sensor") :
                        (fresh ? "Up to date" : values ? "Last reading" : "Waiting for data");
    screen.fillRoundRect(590, 23, 186, 33, 15, fresh ? colors.tint : colors.surface);
    screen.fillCircle(606, 39, 4, fresh ? colors.accent : colors.muted);
    text(619, 45, FreeSans9pt7b, colors.ink, state);
    text(cardX, 155, FreeSans12pt7b, colors.ink, "Current readings");
    for (size_t slot = 0; slot < metricCount; ++slot) {
        const size_t i = cardOrder[slot];
        const int x = cardX + (slot % 3) * cardStepX;
        const int y = cardY + (slot / 3) * cardStepY;
        const bool selected = static_cast<int>(i) == metric;
        bool alert = false;
        if (fresh) for (const auto& limit : alertLimits) {
            if (limit.metric == i) alert = exceeds(values[i], limit);
        }
        screen.fillRoundRect(x, y, cardWidth, cardHeight, 10,
                             alert ? colors.alertBg : selected ? colors.tint : colors.surface);
        screen.drawRoundRect(x, y, cardWidth, cardHeight, 10,
                             selected ? colors.accent : alert ? colors.alertInk : colors.border);
        text(x + 10, y + 21, FreeSans9pt7b, alert ? colors.alertInk : colors.muted, metrics[i].label);
        char value[24] = "--";
        if (values && isfinite(values[i])) {
            snprintf(value, sizeof(value), "%.*f", i == 0 || fabsf(values[i]) >= 1000 ? 0 : 1, values[i]);
        }
        text(x + 10, y + 53, FreeSans18pt7b, alert ? colors.alertInk : colors.ink, value);
        text(x + 10, y + 73, FreeSans9pt7b, alert ? colors.alertInk : colors.muted, metrics[i].units);
        if (alert) text(x + cardWidth - 14, y + 21, FreeSans9pt7b, colors.alertInk, "!");
    }
    text(cardX, 469, FreeSans9pt7b, colors.muted, "Tap a room or reading to explore");
    screen.fillRoundRect(414, 139, 362, 305, 15, colors.surface);
    screen.drawRoundRect(414, 139, 362, 305, 15, colors.border);
    if (view == View::Alerts) {
        drawAlerts(colors, current, alertCount);
    } else {
        drawHistory(colors, data, now);
    }
    return presentFrame();
}

void drawHistory(const Palette& colors, const CloudData& data, uint32_t now) {
    const bool useCloudHistory = data.state == CloudData::Ready && data.hasSamples;
    text(434, 169, FreeSans9pt7b, colors.muted, "HISTORY");
    char chartTitle[32];
    snprintf(chartTitle, sizeof(chartTitle), "%s (%s)", metrics[metric].label, metrics[metric].units);
    text(433, 205, FreeSansBold18pt7b, colors.ink, chartTitle);
    text(434, 234, FreeSans9pt7b, colors.muted, useCloudHistory ?
         "24 hours / 30-min averages" : room == 0 ?
         "Past hour / on this device" : "Cloud history");
    if (useCloudHistory) {
        plot(colors, data.series, bins, "24h ago");
    } else if (room == 0) {
        float points[localCapacity];
        for (auto& point : points) point = NAN;
        for (size_t i = 0; i < localCount; ++i) {
            const uint32_t minutesAgo = (now - localHistory[i].at) / 60000;
            if (minutesAgo < localCapacity) {
                points[localCapacity - 1 - minutesAgo] = localHistory[i].values[metric];
            }
        }
        plot(colors, points, localCapacity, "1h ago");
    } else if (data.state == CloudData::Ready) {
        plot(colors, nullptr, 0, "");
    } else {
        const char* message = WiFi.status() != WL_CONNECTED ? "Waiting for Wi-Fi" :
                              data.state == CloudData::Pending ? "Loading history..." : "History unavailable";
        text(455, 330, FreeSans12pt7b, colors.muted, message);
    }
}

class ResponseBuffer : public Stream {
public:
    ResponseBuffer(char* storage, size_t capacity) : data(storage), capacity(capacity) {}
    using Print::write;
    int available() override { return 0; }
    int read() override { return -1; }
    int peek() override { return -1; }
    size_t write(uint8_t value) override { return write(&value, 1); }
    size_t write(const uint8_t* bytes, size_t size) override {
        if (size > capacity - used) return 0;
        memcpy(data + used, bytes, size);
        used += size;
        return size;
    }
    char* const data;
    const size_t capacity;
    size_t used = 0;
};

constexpr int maxPhotos = 12;

bool validPhotoId(const char* id) {
    if (!id || !*id) return false;
    for (size_t i = 0; id[i]; ++i) {
        const char c = id[i];
        if (i >= 64 || !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-')) return false;
    }
    return true;
}

int decodePhotoBlock(JPEGDRAW* block) {
    if (block->x < 0 || block->x >= width || block->y < 0 || block->y >= height) return 0;
    const int w = min(width - block->x, block->iWidthUsed);
    const int h = min(height - block->y, block->iHeight);
    auto* frame = static_cast<uint16_t*>(block->pUser);
    for (int row = 0; row < h; ++row) {
        memcpy(frame + (block->y + row) * width + block->x,
               block->pPixels + row * block->iWidth, w * sizeof(uint16_t));
    }
    return 1;
}

uint16_t* fetchPhoto(const String& url, const char* functionKey, const char* rootCa) {
    constexpr size_t capacity = 384 * 1024;
    std::unique_ptr<char, decltype(&free)> storage(static_cast<char*>(ps_malloc(capacity)), free);
    if (!storage) {
        Serial.println("Unable to allocate JPEG response buffer.");
        return nullptr;
    }
    WiFiClientSecure tls;
    tls.setCACert(rootCa);
    tls.setHandshakeTimeout(5);
    HTTPClient http;
    http.setConnectTimeout(4000);
    http.setTimeout(5000);
    if (!http.begin(tls, url)) {
        Serial.println("Unable to initialize photo HTTPS request.");
        return nullptr;
    }
    http.addHeader("x-functions-key", functionKey);
    const char* headers[] = {"Content-Type"};
    http.collectHeaders(headers, 1);
    const int status = http.GET();
    const int expected = http.getSize();
    ResponseBuffer buffer(storage.get(), capacity);
    const int received = status == HTTP_CODE_OK && expected <= static_cast<int>(capacity) &&
                         http.header("Content-Type") == "image/jpeg" ? http.writeToStream(&buffer) : 0;
    http.end();
    if (received <= 0 || static_cast<size_t>(received) != buffer.used || (expected >= 0 && received != expected)) {
        Serial.printf("Slideshow image request failed (HTTP %d, body %d).\n", status, received);
        return nullptr;
    }
    auto decoder = std::unique_ptr<JPEGDEC>(new (std::nothrow) JPEGDEC);
    if (!decoder || !decoder->openRAM(reinterpret_cast<uint8_t*>(storage.get()), received, decodePhotoBlock)) {
        Serial.println("Unable to open slideshow JPEG.");
        return nullptr;
    }
    auto* frame = decoder->getWidth() == width && decoder->getHeight() == height ?
                  static_cast<uint16_t*>(ps_malloc(frameBytes)) : nullptr;
    if (frame) {
        decoder->setPixelType(RGB565_LITTLE_ENDIAN);
        decoder->setUserPointer(frame);
        if (!decoder->decode(0, 0, 0)) {
            free(frame);
            frame = nullptr;
        }
    }
    decoder->close();
    if (!frame) Serial.println("Slideshow JPEG decode failed; expected an 800x480 baseline JPEG.");
    return frame;
}

float readNumber(JsonVariantConst value) {
    return value.is<float>() ? value.as<float>() : NAN;
}

bool fetchJson(const String& url, const char* rootCa, const char* functionKey,
               const char* source, JsonDocument& body, size_t capacity = 4096) {
    std::unique_ptr<char[]> storage(new (std::nothrow) char[capacity]);
    if (!storage) {
        Serial.printf("Unable to allocate %s response buffer.\n", source);
        return false;
    }
    WiFiClientSecure tls;
    tls.setCACert(rootCa);
    tls.setHandshakeTimeout(5);
    HTTPClient http;
    http.setConnectTimeout(4000);
    http.setTimeout(5000);
    if (!http.begin(tls, url)) {
        Serial.printf("Unable to initialize %s HTTPS request.\n", source);
        return false;
    }
    if (functionKey) http.addHeader("x-functions-key", functionKey);
    const int status = http.GET();
    ResponseBuffer buffer(storage.get(), capacity);
    const int size = status == HTTP_CODE_OK ? http.writeToStream(&buffer) : 0;
    http.end();
    if (status != HTTP_CODE_OK || size <= 0 || static_cast<size_t>(size) != buffer.used) {
        Serial.printf("%s request failed (HTTP %d, body %d).\n", source, status, size);
        return false;
    }
    if (deserializeJson(body, static_cast<const char*>(buffer.data), buffer.used)) {
        Serial.printf("%s response was not valid JSON.\n", source);
        return false;
    }
    return true;
}

bool loadForecast(Forecast& data) {
    JsonDocument body;
    if (!fetchJson(weatherUrl, weatherRootCa, nullptr, "Munich weather", body, 8192)) return false;
    const auto daily = body["daily"].as<JsonObjectConst>();
    const auto current = body["current"].as<JsonObjectConst>();
    data.utcOffset = body["utc_offset_seconds"] | 0;
    data.code = current["weather_code"] | -1;
    data.daylight = (current["is_day"] | 1) != 0;
    data.direction = current["wind_direction_10m"] | -1;
    data.clouds = current["cloud_cover"] | -1;
    data.temperature = readNumber(current["temperature_2m"]);
    data.humidity = readNumber(current["relative_humidity_2m"]);
    data.wind = readNumber(current["wind_speed_10m"]);
    data.precipitation = readNumber(current["precipitation"]);
    for (size_t i = 0; i < 4; ++i) {
        auto& day = data.days[i];
        const char* date = daily["time"][i] | "";
        day.code = daily["weather_code"][i] | -1;
        day.rain = daily["precipitation_probability_max"][i] | -1;
        day.low = readNumber(daily["temperature_2m_min"][i]);
        day.high = readNumber(daily["temperature_2m_max"][i]);
        if (strlen(date) != 10 || day.code < 0 || !isfinite(day.low) ||
            !isfinite(day.high) || day.low > day.high || day.rain < -1 || day.rain > 100) {
            Serial.println("Munich weather response has incomplete daily forecasts.");
            return false;
        }
        memcpy(day.date, date, sizeof(day.date));
    }
    const char* sunrise = daily["sunrise"][0] | "";
    const char* sunset = daily["sunset"][0] | "";
    if ((data.utcOffset != 3600 && data.utcOffset != 7200) || !matchesLocalDate(data, time(nullptr)) ||
        data.code < 0 || data.direction < 0 || data.direction > 360 || data.clouds < 0 ||
        data.clouds > 100 || !isfinite(data.temperature) || !(data.humidity >= 0 && data.humidity <= 100) ||
        !isfinite(data.wind) || data.wind < 0 || !isfinite(data.precipitation) || data.precipitation < 0 ||
        strlen(sunrise) != 16 || strlen(sunset) != 16) {
        Serial.println("Munich weather response has incomplete current conditions or an unexpected local date.");
        return false;
    }
    memcpy(data.sunrise, sunrise + 11, sizeof(data.sunrise));
    memcpy(data.sunset, sunset + 11, sizeof(data.sunset));
    const auto hourly = body["hourly"].as<JsonObjectConst>();
    const auto times = hourly["time"].as<JsonArrayConst>();
    size_t i = 0;
    for (const auto timeValue : times) {
        const char* stamp = timeValue | "";
        if (strlen(stamp) == 16 && strncmp(stamp, data.days[0].date, 10) == 0) {
            for (size_t part = 0; part < 3; ++part) {
                if (strcmp(stamp + 11, daypartTimes[part]) != 0) continue;
                auto& period = data.periods[part];
                period.temperature = readNumber(hourly["temperature_2m"][i]);
                period.code = hourly["weather_code"][i] | -1;
                const int rain = hourly["precipitation_probability"][i] | -1;
                if (rain >= 0 && rain <= 100) period.rain = rain;
            }
        }
        ++i;
    }
    unsigned periods = 0;
    for (const auto& period : data.periods) periods += isfinite(period.temperature);
    data.fetched = millis();
    data.attempted = true;
    Serial.printf("Munich weather loaded for %s (current, %u dayparts, 3 future days).\n",
                  data.days[0].date, periods);
    return true;
}

bool loadCloud(const char* url, const char* functionKey, const char* rootCa, int selection,
               CloudData& result, RoomSnapshot& snapshot) {
    const char* id = rooms[selection / metricCount].id;
    const char* key = metrics[selection % metricCount].key;
    JsonDocument body;
    if (!fetchJson(String(url) + "?device=" + id + "&metric=" + key,
                   rootCa, functionKey, "Touchscreen history", body)) return false;
    const char* returnedId = body["deviceId"] | "";
    const char* returnedMetric = body["metric"] | "";
    const auto series = body["series"].as<JsonArrayConst>();
    if (strcmp(id, returnedId) || strcmp(key, returnedMetric) || series.size() != bins) {
        Serial.println("Touchscreen history response does not match the request.");
        return false;
    }
    result.state = CloudData::Ready;
    snapshot.fetched = millis();
    snapshot.at = body["latest"]["at"] | 0L;
    for (size_t i = 0; i < metricCount; ++i) {
        snapshot.readings[i] = readNumber(body["latest"]["readings"][metrics[i].key]);
    }
    unsigned samples = 0;
    for (size_t i = 0; i < bins; ++i) {
        result.series[i] = readNumber(series[i]);
        if (isfinite(result.series[i])) ++samples;
    }
    result.hasSamples = samples != 0;
    Serial.printf("Touchscreen history loaded for %s (%s): %u populated bins.\n", id, key, samples);
    return true;
}
}

bool begin(Room local, const Room (&remote)[remoteRoomCount], bool photoRelayConfigured) {
    relayConfigured = photoRelayConfigured;
    rooms[0] = local;
    for (size_t i = 0; i < remoteRoomCount; ++i) rooms[i + 1] = remote[i];
    if (!startPanel()) return false;
    for (const uint8_t address : {0x5D, 0x14}) {
        touchAddress = address;
        uint8_t product[3];
        if (touchRead(0x8140, product, sizeof(product)) && !memcmp(product, "911", 3)) break;
        touchAddress = 0;
    }
    if (!touchAddress) Serial.println("GT911 not found; room and metric selection unavailable.");
    themeStorageReady = themeStorage.begin("air-screen");
    if (themeStorageReady) {
        darkMode = themeStorage.getBool(themeKey, false);
        kenBurns = themeStorage.getBool(motionKey, false);
        idlePhotos = themeStorage.getBool(screensaverKey, false);
    } else {
        Serial.println("Unable to open touchscreen settings storage; changes won't survive reboot.");
    }
    screen.setTextWrap(false);
    if (!render() || !setBacklight(true)) return false;
    lastActivity = millis();
    Serial.printf("Touchscreen ready (GT911: 0x%02X).\n", touchAddress);
    return true;
}

void update(const Values& values) {
    localAt = millis();
    localReady = true;
    memcpy(local, values, sizeof(local));
    const size_t last = (localWrite + localCapacity - 1) % localCapacity;
    if (localCount == 0 || localAt - localHistory[last].at >= 60000) {
        auto& entry = localHistory[localWrite];
        entry.at = localAt;
        memcpy(entry.values, values, sizeof(values));
        localWrite = (localWrite + 1) % localCapacity;
        if (localCount < localCapacity) ++localCount;
    }
}

void tick() {
    uint32_t now = millis();
    if (static_cast<int32_t>(now - nextTouch) >= 0) {
        nextTouch = now + 50;
        updateTouch();
        now = millis();
    }
    if (view == View::Photos) {
        PhotoReply reply;
        portENTER_CRITICAL(&photoLock);
        const bool ready = photoReplyReady;
        if (ready) {
            reply = photoReply;
            photoReply.frame = nullptr;
            photoReplyReady = false;
        }
        portEXIT_CRITICAL(&photoLock);
        if (ready) {
            free(photoFrame);
            photoFrame = reply.frame;
            photoState = reply.state;
            photoLoading = false;
            photoCount = reply.count;
            photoPosition = reply.position;
            photoStarted = nextDraw = now;
        }
    }
    if (touchAddress && !screenAsleep && !fingerDown && now - lastActivity >= screenIdleMs) {
        const bool photoFailed = view == View::Photos &&
            (photoState == PhotoState::Empty || photoState == PhotoState::Unavailable ||
             (photoLoading && now - photoRequestedAt >= photoLoadTimeoutMs));
        if (idlePhotos && relayConfigured && !photoFailed && WiFi.status() == WL_CONNECTED) {
            if (view != View::Photos) {
                startPhotos(true);
            } else if (!automaticPhotos) {
                automaticPhotos = true;
                nextDraw = now;
            }
        } else if (setBacklight(false)) {
            screenAsleep = true;
            if (view == View::Photos) closePhotos();
            Serial.println("Touchscreen backlight off (idle).");
        } else {
            lastActivity = now - screenIdleMs + 3000;
        }
    }
    if (view == View::Photos && !photoLoading && photoState == PhotoState::Ready &&
        photoCount > 1 && now - photoStarted >= photoDurationMs) {
        requestPhoto(1);
        now = millis();
    }
    if (!screenAsleep && static_cast<int32_t>(now - nextDraw) >= 0) {
        const bool animate = view == View::Photos && photoState == PhotoState::Ready && kenBurns && !photoLoading;
        nextDraw = now + (animate ? motionFrameMs : 3000);
        render();
    }
}

void pollPhotos(const char* url, const char* functionKey, const char* rootCa) {
    static char ids[maxPhotos][65];
    static int count = 0, cursor = 0;
    portENTER_CRITICAL(&photoLock);
    const bool requested = photoRequested;
    const uint32_t generation = photoGeneration;
    const int direction = photoDirection;
    photoRequested = false;
    portEXIT_CRITICAL(&photoLock);
    if (!requested) return;

    PhotoReply reply;
    reply.state = PhotoState::Unavailable;
    const String base(url);
    if (!base.startsWith("https://") || !base.endsWith("/api/photos") || !*functionKey) {
        Serial.println("Slideshow relay requires an HTTPS /api/photos URL and a display key.");
    } else {
        bool valid = true;
        if (direction == 0) {
            JsonDocument playlist;
            count = cursor = 0;
            valid = fetchJson(base + "/playlist", rootCa, functionKey, "Slideshow playlist", playlist);
            if (valid) {
                const auto items = playlist["photos"].as<JsonArrayConst>();
                valid = !items.isNull() && items.size() <= maxPhotos;
                for (const auto item : items) {
                    const char* id = item["id"].as<const char*>();
                    if (!valid || !validPhotoId(id)) { valid = false; break; }
                    strcpy(ids[count++], id);
                }
                if (!valid) Serial.println("Slideshow playlist has invalid photo IDs or size.");
            }
        }
        if (valid && count == 0) reply.state = PhotoState::Empty;
        if (valid && count > 0) {
            const int position = (cursor + direction + count) % count;
            reply.frame = fetchPhoto(base + "/image/" + ids[position], functionKey, rootCa);
            if (reply.frame) {
                cursor = position;
                reply.state = PhotoState::Ready;
            }
            reply.count = count;
            reply.position = cursor;
        }
    }
    portENTER_CRITICAL(&photoLock);
    if (generation == photoGeneration) {
        photoReply = reply;
        photoReplyReady = true;
        reply.frame = nullptr;
    }
    portEXIT_CRITICAL(&photoLock);
    free(reply.frame);
}

void pollWeather() {
    static uint32_t next = 0;
    const uint32_t now = millis();
    if (static_cast<int32_t>(now - next) < 0) return;
    Forecast data;
    const bool loaded = loadForecast(data);
    uint32_t interval = 300000;
    if (loaded) {
        const auto localEpoch = time(nullptr) + data.utcOffset;
        const uint32_t untilMidnight = (86400 - localEpoch % 86400) * 1000;
        interval = min(weatherRefreshMs, untilMidnight);
    }
    next = millis() + interval;
    portENTER_CRITICAL(&cloudLock);
    if (loaded) forecast = data;
    else forecast.attempted = true;
    portEXIT_CRITICAL(&cloudLock);
}

void pollCloud(const char* url, const char* functionKey, const char* rootCa) {
    if (!*functionKey || strncmp(url, "https://", 8) != 0) return;
    struct Attempt { uint32_t finished; bool tried; bool success; };
    static Attempt attempts[historyCount]{};
    static uint32_t lastRequest = 0;
    static uint32_t requestSpacing = 0;
    static int cursor = 0;
    static Co2Filter remoteCo2[roomCount];
    int selected;
    portENTER_CRITICAL(&cloudLock);
    selected = requestedSelection;
    portEXIT_CRITICAL(&cloudLock);
    const uint32_t now = millis();
    if (now - lastRequest < requestSpacing) return;
    const auto due = [now](int index, uint32_t refresh) {
        const auto& attempt = attempts[index];
        return !attempt.tried || now - attempt.finished >= (attempt.success ? refresh : retryMs);
    };
    int selection = -1;
    const auto refreshFor = [](int index) {
        return index % metricCount == 0 ? snapshotRefreshMs : selectedRefreshMs;
    };
    if (due(selected, refreshFor(selected))) selection = selected;
    for (int i = 0; selection < 0 && i < historyCount; i += metricCount) {
        if (due(i, snapshotRefreshMs)) selection = i;
    }
    for (int i = 0; selection < 0 && i < historyCount; ++i) {
        const int index = (cursor + i) % historyCount;
        if (due(index, historyRefreshMs)) {
            selection = index;
            cursor = (index + 1) % historyCount;
        }
    }
    if (selection < 0) return;
    const auto selectedRoom = selection / metricCount;
    const char* id = rooms[selectedRoom].id;
    CloudData data;
    RoomSnapshot snapshot;
    bool loaded = false;
    if (!*id || strspn(id, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_") != strlen(id)) {
        Serial.println("Touchscreen history requires a room ID containing letters, digits, '-' or '_'.");
    } else {
        loaded = loadCloud(url, functionKey, rootCa, selection, data, snapshot);
    }
    lastRequest = millis();
    attempts[selection] = {lastRequest, true, loaded};
    requestSpacing = loaded ? 250 : 2000;
    portENTER_CRITICAL(&cloudLock);
    if (loaded) {
        histories[selection] = data;
        auto& cached = roomSnapshots[selectedRoom];
        if (snapshot.at > cached.at) {
            if (selectedRoom != 0) {
                if (snapshot.at - cached.at > 600) remoteCo2[selectedRoom] = {};
                const float raw = snapshot.readings[0];
                const uint16_t co2 = remoteCo2[selectedRoom].update(
                    raw > 0 && raw < missingCo2 ? static_cast<uint16_t>(raw) : missingCo2);
                snapshot.readings[0] = co2 == missingCo2 ? NAN : co2;
            }
            cached = snapshot;
        } else if (snapshot.at == cached.at) {
            cached.fetched = snapshot.fetched;
        }
    } else if (histories[selection].state == CloudData::Pending) {
        histories[selection].state = CloudData::Unavailable;
    }
    portEXIT_CRITICAL(&cloudLock);
}
}

#endif
