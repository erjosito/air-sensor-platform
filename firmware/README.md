# Air sensor firmware

PlatformIO firmware for an Adafruit ESP32 Feather V2 or Waveshare ESP32-S3-Touch-LCD-4.3 connected to a Sensirion SEN66 through the Adafruit SEN6x breakout. It sends readings every 60 seconds by default to the project's IoT Hub using MQTT over TLS, a device-scoped SAS token, and QoS 1.

The JSON payload matches `cloud/telemetry.schema.json`: it includes UTC `capturedAt`, schema version 1, and SEN66 readings. The Waveshare omits unavailable CO₂, VOC and NOx startup values. Device identity comes from IoT Hub event metadata, so the payload does not include a device ID.

## Waveshare ESP32-S3 touchscreen

This target is for the **4.3**, SKU **25948**, not the 4.3B or 4.3C. It uses
GPIO8/SDA and GPIO9/SCL, a 16 MB flash layout and octal PSRAM. It leaves the
default Feather target unchanged.

1. Select the intended Azure subscription and confirm the device slot isn't in use.
   With PowerShell 7 and an Azure CLI login authorized for the IoT Hub registry, run
   `.\Register-Waveshare.ps1` to check `airq-sensor-02`. If unregistered,
   rerun with `-Register`. Registration does not replace or rotate an existing
   identity. Never connect two boards with the same identity.
2. Copy `ArduinoAirSensor/waveshare_secrets.example.h` to the Git-ignored
   `ArduinoAirSensor/waveshare_secrets.h`, if it doesn't exist yet. Set `WIFI_SSID`,
   `WIFI_PASSWORD`, and `IOT_DEVICE_KEY_BASE64` (the device's primary symmetric
   key). Use a 2.4 GHz Wi-Fi network. Don't copy the Feather's credentials.
3. Publish the `cloud` Function App update. The new GET
   `/api/touchscreen/telemetry` route uses **Function** authorization. Create a
   dedicated named key on **`get_touchscreen_telemetry`**, not a host or master
   key, and set `TOUCHSCREEN_FUNCTION_KEY` locally. Send it only in the
   `x-functions-key` header. Keep the firmware image private; revoke this
   function key and rotate the IoT key if a device or image is lost.
   The endpoint only reads `DASHBOARD_DEVICE_IDS` (which includes `airq-sensor-02`
   by default). If the web dashboard uses a private `DASHBOARD_LAYOUT_JSON`,
   map `roomNames["airq-sensor-02"]` to `Parents' room` there while preserving the
   remaining names and layout.
4. Build and flash with PlatformIO. Use the COM port of the Waveshare's **UART**
   connector and close any serial monitor before uploading.

   ```powershell
   pio run -e waveshare_lcd_43
   pio run -e waveshare_lcd_43 -t upload --upload-port COM9
   pio device monitor --port COM9 --baud 115200
   ```

The dashboard shows live local readings even without Wi-Fi. Tap a named room to
see its latest readings and tap a reading card to see that metric's history.
`TOUCHSCREEN_REMOTE_ROOMS` maps the two visible remote tabs to their IoT Hub IDs;
leave uninstalled rooms out of the local configuration. The cloud chart
shows 48 half-hour bins including the current partial bin, with gaps for
missing data. After Wi-Fi and time sync, the screen preloads all configured
rooms and metrics in a background worker. It keeps the last successful chart
for each room and metric so switching tabs doesn't wait on the network.
The local chart falls back to up to an hour of in-memory samples
if cloud history is unavailable; these samples are lost on reboot. Remote
readings are marked stale if the reading is over ten minutes old or data has
not refreshed for three minutes. An unconfigured or unavailable remote room
has no inferred values. Serial output reports TLS, MQTT and HTTP failures
without printing the keys.

In **Settings → Idle screensaver**, choose **Black screen** (the default) or
**Photo slideshow**. After two minutes without touch, the screen turns off or
starts today's photo playlist. A missing relay, offline Wi-Fi, an empty playlist
or a failed photo load falls back to screen off. The choice survives a reboot.
Tap once to wake or leave the screensaver; that tap doesn't select a room or
metric. Sensing, uploads and history refresh continue in either mode.
Open **Settings** and use **Display appearance** to switch between light and
dark themes. **Back** returns to the previous view. The Waveshare remembers the
choice after a reboot.
The display skips unchanged frames and updates only changed bands of rows
to reduce visible tearing during periodic refreshes.

Under **Settings → Photo slideshow**, use the **Ken Burns effect** switch to
enable slow pan and zoom. It is off by default and the choice survives a reboot.
**Preview slideshow** uses a built-in synthetic landscape without Wi-Fi or
OneDrive. Tap **Done** to return to Settings. The built-in preview never starts
automatically.

To use a configured photo relay instead of the preview, set `PHOTO_RELAY_URL`
and `PHOTO_RELAY_FUNCTION_KEY` in the ignored `waveshare_secrets.h` before
building. Use the relay's HTTPS `/api/photos` base URL and a dedicated
`display_photos` function key, not a host or admin key. **Start slideshow**
then loads today's playlist; multiple photos advance automatically and can
also be browsed with **Previous** and **Next**. The relay must serve baseline
800x480 JPEGs (up to 384 KiB). OneDrive sign-in and photo import are handled
outside the device and are not enabled by flashing this firmware.

Tap **Weather** for Munich conditions and forecasts from [Open-Meteo](https://open-meteo.com/).
Weather uses the whole dashboard area; tap **Sensors** to return to your room and chart.
**Now** shows conditions, temperature, humidity, wind, precipitation, cloud cover
and sunrise/sunset. **Today** shows 09:00, 15:00 and 21:00; **Next 3 days** starts
tomorrow. All times are Munich local time. Weather refreshes in the background.
Tap **Alerts** for fresh readings over the display's thresholds across all
three rooms: CO2 at or above 1,000 ppm, PM2.5 at or above 15 ug/m3, or humidity
above 60%. Matching cards are highlighted. These are household action cues,
not safety limits; changing a browser alert setting does not affect the display.

An abrupt CO2 change of 400 ppm or more is withheld until another sensor sample
confirms the direction of the change. The Waveshare omits unconfirmed local
CO2 from uploads, and checks distinct cloud samples before highlighting a
remote spike. Existing cloud history and the other sensors' uploads are unchanged.

## Before building

1. Register a device identity in the project's IoT Hub using symmetric-key authentication. Use a distinct identity and key for each sensor. The device identity must exist before it can connect.
2. On the laptop that will build and flash the board, open `ArduinoAirSensor/secrets.example.h` and save a copy as `ArduinoAirSensor/secrets.h`. Set the Wi-Fi network and password, the registered device ID, and that device's **primary key** (base64). Keep `secrets.h` private; it is excluded from Git. Do not use the Function's `functionIngest` key.
3. Connect the SEN66 to the breakout using its JST-GH cable, then connect the breakout's STEMMA QT port to the Feather. The firmware uses `Wire.begin()` and the SEN66 address `0x6B`.

The SEN66 can draw a brief peak current of up to 350 mA. Use a supply path rated for the sensor and verify the Feather/breakout power arrangement; do not assume the Feather's 3.3 V output has sufficient headroom. See Adafruit's [SEN6x breakout guide](https://learn.adafruit.com/adafruit-sen6x-breakout).

## Build and flash with Arduino IDE

1. Open Arduino IDE, select **Tools → Board → Boards Manager**, and install **esp32 by Espressif Systems 2.x**.
2. In **Tools → Manage Libraries**, install:
   - **ArduinoMqttClient**
   - **ArduinoJson**
   - **Sensirion Core**
   - **Sensirion I2C SEN66**
3. Open `ArduinoAirSensor/ArduinoAirSensor.ino`, copy `secrets.example.h` to `secrets.h` in that same folder, and enter the Wi-Fi and device credentials.
4. Select **Adafruit ESP32 Feather V2**, port `/dev/cu.usbserial-5B8E6155391` (or the current listed port), and click **Upload**.
5. Open **Tools → Serial Monitor**, set it to `115200 baud`, and check for the MQTT/TLS and telemetry acknowledgment messages.

## Build and flash with PlatformIO

Install PlatformIO Core (or the PlatformIO IDE extension), open PowerShell in this `firmware` directory, and run:

```powershell
pio run
pio device list
pio run --target upload --upload-port /dev/cu.usbserial-5B8E6155391
pio device monitor --baud 115200 --port /dev/cu.usbserial-5B8E6155391
```

Replace the example port with the port shown for the Feather. The project compiles with example placeholders if `secrets.h` is absent, but it will not connect until the local credentials are set.

The serial monitor reports sensor errors, Wi-Fi/MQTT connection status, and whether IoT Hub acknowledged a telemetry publish. It never prints the device key or SAS token.

## Connection and credential notes

- The hub hostname is set in `secrets.example.h`; it is not a connection string and contains no secret.
- Firmware generates a one-hour, device-scoped SAS token from the device primary key and refreshes the MQTT connection after 45 minutes. Keep the system clock synchronized; NTP is used only to obtain UTC time for SAS expiry and telemetry timestamps.
- The device key is compiled into the firmware image. Treat the image and device as sensitive, and rotate the key if the image is exposed. Telemetry is not buffered offline; after a network outage, the next scheduled reading is sent when the connection returns.
- TLS verifies IoT Hub with the DigiCert Global Root G2 and Microsoft RSA Root CA 2017 certificates from Microsoft's [IoT MQTT sample bundle](https://github.com/Azure-Samples/IoTMQTTSample/blob/master/IoTHubRootCA.crt.pem). The firmware does not disable certificate or hostname validation.
- IoT Hub supports only one active MQTT connection per device, so do not run two copies with the same device identity at once.
- If the key is exposed, rotate the device key in IoT Hub and update the local `secrets.h`.

References: [IoT Hub MQTT protocol](https://learn.microsoft.com/azure/iot-hub/iot-mqtt-connect-to-iot-hub), [SAS token authentication](https://learn.microsoft.com/azure/iot-hub/authenticate-authorize-sas), and [Sensirion SEN66 Arduino library](https://github.com/Sensirion/arduino-i2c-sen66).
