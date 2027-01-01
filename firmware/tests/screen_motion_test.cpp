#include "../ArduinoAirSensor/screen_motion.h"

#include <cassert>
#include <initializer_list>

int main() {
    using namespace touchscreen;
    const auto still = photoCrop(800, 480, 5000, false, false);
    assert(still.x == 0 && still.y == 0 && still.width == 800 && still.height == 480);
    const auto start = photoCrop(800, 480, 0, true, false);
    const auto end = photoCrop(800, 480, photoDurationMs, true, false);
    assert(end.width < start.width && end.height < start.height && end.x > start.x);
    const auto reverse = photoCrop(800, 480, photoDurationMs, true, true);
    assert(reverse.x < end.x);
    for (bool direction : {false, true}) {
        for (uint32_t t = 0; t <= photoDurationMs + motionFrameMs; t += motionFrameMs) {
            const auto crop = photoCrop(800, 480, t, true, direction);
            assert(crop.x >= 0 && crop.y >= 0 && crop.width > 0 && crop.height > 0);
            assert(crop.x + crop.width <= 800 && crop.y + crop.height <= 480);
        }
    }
    const uint16_t source[]{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12};
    uint16_t target[12]{}, columns[4]{};
    renderPhoto(source, target, 4, 3, {1, 1, 2, 2}, columns);
    assert(target[0] == 6 && target[3] == 7 && target[8] == 10 && target[11] == 11);
    renderPhoto(source, target, 4, 3, {0, 0, 4, 3}, columns);
    for (int i = 0; i < 12; ++i) assert(target[i] == source[i]);
}
