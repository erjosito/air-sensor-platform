#include "../ArduinoAirSensor/screen_readings.h"

#include <cassert>

int main() {
    using namespace touchscreen;
    Co2Filter filter;
    assert(filter.update(missingCo2) == missingCo2);
    assert(filter.update(0) == missingCo2);
    assert(filter.update(800) == 800);
    assert(filter.update(2200) == missingCo2);
    assert(filter.update(830) == 830);
    assert(filter.update(1250) == missingCo2);
    assert(filter.update(1320) == 1320);
    assert(filter.update(800) == missingCo2);
    assert(filter.update(missingCo2) == missingCo2);
    assert(filter.update(810) == missingCo2);
    assert(filter.update(820) == 820);

    assert(!exceeds(NAN, alertLimits[0]));
    assert(!exceeds(999, alertLimits[0]));
    assert(exceeds(1000, alertLimits[0]));
    assert(!exceeds(14.9f, alertLimits[1]));
    assert(exceeds(15, alertLimits[1]));
    assert(!exceeds(60, alertLimits[2]));
    assert(exceeds(60.1f, alertLimits[2]));
}
