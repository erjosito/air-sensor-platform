#include "../ArduinoAirSensor/screen_frame.h"

#include <cassert>
#include <utility>
#include <vector>

int main() {
    constexpr int width = 8, height = 50;
    uint16_t frame[width * height]{};
    uint16_t displayed[width * height]{};
    using Band = std::pair<int, int>;
    std::vector<Band> sent;
    const auto send = [&](int top, int bottom, const uint16_t* pixels) {
        assert(pixels == frame + top * width);
        assert(top < bottom && bottom <= height);
        sent.emplace_back(top, bottom);
        return true;
    };

    assert(touchscreen::sendChangedRows(frame, displayed, width, height, send));
    assert(sent.empty());

    frame[15 * width + 2] = 1;
    frame[16 * width + 3] = 2;
    frame[49 * width + 7] = 3;
    assert(touchscreen::sendChangedRows(frame, displayed, width, height, send));
    assert((sent == std::vector<Band>{{0, 32}, {48, 50}}));
    assert(std::memcmp(frame, displayed, sizeof(frame)) == 0);

    sent.clear();
    frame[201] = 4;
    const auto fail = [](int, int, const uint16_t*) { return false; };
    assert(!touchscreen::sendChangedRows(frame, displayed, width, height, fail));
    assert(displayed[201] == 0);
    assert(touchscreen::sendChangedRows(frame, displayed, width, height, send));
    assert((sent == std::vector<Band>{{16, 32}}));
    assert(displayed[201] == 4);
}
