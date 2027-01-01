#pragma once

#include <cmath>
#include <cstddef>
#include <cstdint>

namespace touchscreen {
constexpr uint16_t missingCo2 = UINT16_MAX;

struct Co2Filter {
    uint16_t update(uint16_t value) {
        if (value == 0 || value == missingCo2) {
            pendingDirection = 0;
            return missingCo2;
        }
        const int change = last == missingCo2 ? 0 : static_cast<int>(value) - last;
        const int direction = change >= 400 ? 1 : change <= -400 ? -1 : 0;
        if (direction && direction != pendingDirection) {
            pendingDirection = direction;
            return missingCo2;
        }
        pendingDirection = 0;
        return last = value;
    }

private:
    uint16_t last = missingCo2;
    int pendingDirection = 0;
};

struct AlertLimit { std::size_t metric; float limit; bool inclusive; };
constexpr AlertLimit alertLimits[] = {{0, 1000, true}, {1, 15, true}, {3, 60, false}};

inline bool exceeds(float value, const AlertLimit& limit) {
    return std::isfinite(value) && (limit.inclusive ? value >= limit.limit : value > limit.limit);
}
}
