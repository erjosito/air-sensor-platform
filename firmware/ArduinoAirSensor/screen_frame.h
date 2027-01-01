#pragma once

#include <cstddef>
#include <cstdint>
#include <cstring>

namespace touchscreen {
template<class Send>
bool sendChangedRows(const uint16_t* frame, uint16_t* previous, int width, int height, Send send) {
    constexpr int bandHeight = 16;
    const std::size_t rowBytes = static_cast<std::size_t>(width) * sizeof(*frame);
    int start = -1;
    for (int y = 0; y < height;) {
        const int rows = height - y < bandHeight ? height - y : bandHeight;
        const auto offset = static_cast<std::size_t>(y) * width;
        if (std::memcmp(frame + offset, previous + offset, rows * rowBytes) != 0) {
            if (start < 0) start = y;
        } else if (start >= 0) {
            const auto first = static_cast<std::size_t>(start) * width;
            if (!send(start, y, frame + first)) return false;
            std::memcpy(previous + first, frame + first, (y - start) * rowBytes);
            start = -1;
        }
        y += rows;
    }
    if (start >= 0) {
        const auto first = static_cast<std::size_t>(start) * width;
        if (!send(start, height, frame + first)) return false;
        std::memcpy(previous + first, frame + first, (height - start) * rowBytes);
    }
    return true;
}
}
