#pragma once

#include <stdint.h>

namespace touchscreen {
constexpr uint32_t photoDurationMs = 12000;
constexpr uint32_t motionFrameMs = 100;

struct PhotoCrop {
    int x, y, width, height;
};

inline PhotoCrop photoCrop(int width, int height, uint32_t elapsed, bool enabled, bool reverse) {
    if (!enabled) return {0, 0, width, height};
    const uint32_t time = elapsed < photoDurationMs ? elapsed : photoDurationMs;
    constexpr int scale = 1024;
    const int progress = time * scale / photoDurationMs;
    const int eased = progress * progress * (3 * scale - 2 * progress) / (scale * scale);
    const int zoom = scale + 120 + eased * 110 / scale;
    const int w = width * scale / zoom;
    const int h = height * scale / zoom;
    const int pan = reverse ? scale - eased : eased;
    return {(width - w) * (scale + 2 * pan) / (4 * scale),
            (height - h) * (3 * scale - 2 * pan) / (4 * scale), w, h};
}

inline void renderPhoto(const uint16_t* source, uint16_t* target, int width, int height,
                        const PhotoCrop& crop, uint16_t* columns) {
    const uint32_t stepX = (static_cast<uint32_t>(crop.width) << 16) / width;
    const uint32_t stepY = (static_cast<uint32_t>(crop.height) << 16) / height;
    for (int x = 0; x < width; ++x) columns[x] = crop.x + ((x * stepX) >> 16);
    for (int y = 0; y < height; ++y) {
        const auto* row = source + (crop.y + ((y * stepY) >> 16)) * width;
        for (int x = 0; x < width; ++x) *target++ = row[columns[x]];
    }
}
}
