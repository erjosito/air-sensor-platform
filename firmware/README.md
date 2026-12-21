# Air sensor firmware

PlatformIO firmware for an Adafruit ESP32 Feather V2 connected to a Sensirion SEN66 through the Adafruit SEN6x breakout. It sends readings every 60 seconds by default to the project's IoT Hub using MQTT over TLS, a device-scoped SAS token, and QoS 1.

The JSON payload matches `cloud/telemetry.schema.json`: it includes UTC `capturedAt`, schema version 1, and all nine SEN66 readings. Device identity comes from IoT Hub event metadata, so the payload does not include a device ID.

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
