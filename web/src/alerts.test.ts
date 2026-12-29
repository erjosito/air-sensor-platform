import { describe, expect, it } from 'vitest'
import { alertsFor, defaultThresholds, metricSeverityFor, metricStatusFor, parseThresholds, referenceComparison, referenceForMetric, statusFor, validRange } from './alerts'
import type { Device, Readings } from './types'

const now = Date.parse('2026-01-01T12:00:00Z')
const device = (co2: number, pm25 = 5, capturedAt = '2026-01-01T12:00:00Z'): Device => ({
  id: 'one', room: 'Study', samples: [], latest: { schemaVersion: 1, capturedAt, readings: { co2_ppm: co2, pm2_5_ug_m3: pm25 } },
})
describe('configurable alerts', () => {
  it('triggers at configured thresholds and suggests checking outdoor air for particles', () => {
    const alerts = alertsFor([device(1000, 15)], defaultThresholds, now)
    expect(alerts).toHaveLength(2)
    expect(alerts[0].detail).toContain('At threshold')
    expect(alerts[1].detail).toContain('At threshold')
    expect(alerts[0].detail).toContain('outdoor conditions')
    expect(alerts[1].detail).toContain('outdoor air')
    expect(alertsFor([device(1000)], { ...defaultThresholds, co2: 1200 }, now)).toHaveLength(0)
  })
  it('compares measurements to the configured reference in units and percent', () => {
    expect(referenceComparison(1200, 1000, 'ppm')).toMatch(/200 ppm above threshold .*20%/)
    expect(referenceComparison(12, 15, 'µg/m³')).toMatch(/3 µg\/m³ below threshold .*20%/)
    expect(referenceComparison(15, 15, 'µg/m³')).toBe('At threshold (15 µg/m³)')
    expect(referenceComparison(15.01, 15, 'µg/m³')).toContain('0.01 µg/m³ above')
    expect(referenceComparison(undefined, 15, 'µg/m³')).toBeUndefined()
    expect(referenceComparison(15, 0, 'µg/m³')).toBeUndefined()
    expect(referenceForMetric('co2_ppm', { ...defaultThresholds, co2: 1200 })).toBe(1200)
    expect(referenceForMetric('voc_index', defaultThresholds)).toBeUndefined()
    expect(alertsFor([device(1200, 18)], defaultThresholds, now)[0].detail).toContain('200 ppm above threshold')
  })
  it('does not present old or future samples as current alerts', () => {
    expect(statusFor(device(2000, 5, '2026-01-01T11:49:00Z'), defaultThresholds, now)).toBe('stale')
    expect(alertsFor([device(2000, 5, '2026-01-01T12:02:00Z')], defaultThresholds, now)).toHaveLength(0)
    expect(statusFor({ id: 'x', room: 'x', samples: [] }, defaultThresholds, now)).toBe('no data')
    expect(statusFor({ id: 'x', room: 'x', samples: [], latest: { schemaVersion: 1, capturedAt: '2026-01-01T12:00:00Z', readings: { voc_index: 20 } } }, defaultThresholds, now)).toBe('not assessed')
  })
})

describe('minimum and maximum reference ranges', () => {
  const withReadings = (readings: Readings): Device => ({
    ...device(500), latest: { schemaVersion: 1, capturedAt: new Date(now).toISOString(), readings },
  })

  it('compares humidity in percentage points, including both boundaries', () => {
    const range = referenceForMetric('relative_humidity_pct', defaultThresholds)!
    expect(referenceComparison(35, range, '%')).toBe('5 percentage points below minimum (40–60 %)')
    expect(referenceComparison(65, range, '%')).toBe('5 percentage points above maximum (40–60 %)')
    for (const value of [40, 50, 60]) {
      expect(referenceComparison(value, range, '%')).toBe('Within target range (40–60 %)')
      expect(statusFor(withReadings({ relative_humidity_pct: value }), defaultThresholds, now)).toBe('normal')
      expect(alertsFor([withReadings({ relative_humidity_pct: value })], defaultThresholds, now)).toEqual([])
    }
    expect(referenceComparison(undefined, range, '%')).toBeUndefined()
    expect(referenceComparison(NaN, range, '%')).toBeUndefined()
    expect(referenceComparison(65, { min: 60, max: 40 }, '%')).toBeUndefined()
  })

  it('produces current humidity and temperature alerts on either side, but not for stale data', () => {
    const thresholds = { ...defaultThresholds, temperatureEnabled: true }
    for (const readings of [
      { relative_humidity_pct: 35, temperature_c: 17 },
      { relative_humidity_pct: 65, temperature_c: 27 },
    ]) {
      const current = withReadings(readings)
      expect(statusFor(current, thresholds, now)).toBe('attention')
      const alerts = alertsFor([current], thresholds, now)
      expect(alerts).toHaveLength(2)
      expect(alerts[0].detail).toContain('5 percentage points')
      expect(alerts[1].detail).toContain('1 °C')
      expect(alertsFor([current], thresholds, now + 11 * 60_000)).toEqual([])
    }
    expect(alertsFor([withReadings({ relative_humidity_pct: 65 })], { ...defaultThresholds, humidityMax: 70 }, now)).toEqual([])
    expect(referenceComparison(-5, { min: 0, max: 10 }, '°C')).toBe('5 °C below minimum (0–10 °C)')
  })

  it('requires explicit opt-in for temperature references, status and alerts', () => {
    const current = withReadings({ co2_ppm: 500, temperature_c: 30 })
    expect(referenceForMetric('temperature_c', defaultThresholds)).toBeUndefined()
    expect(statusFor(current, defaultThresholds, now)).toBe('normal')
    expect(alertsFor([current], defaultThresholds, now)).toEqual([])
    expect(parseThresholds({ temperatureMin: 20, temperatureMax: 25 }).temperatureEnabled).toBe(false)
    expect(parseThresholds({ temperatureEnabled: 'true' }).temperatureEnabled).toBe(false)
    const enabled = parseThresholds({ temperatureEnabled: true, temperatureMin: 20, temperatureMax: 25 })
    expect(referenceForMetric('temperature_c', enabled)).toEqual({ min: 20, max: 25 })
    expect(statusFor(current, enabled, now)).toBe('attention')
    expect(alertsFor([current], enabled, now)[0].detail).toContain('5 °C above maximum')
  })

  it('classifies only the selected overview metric without hiding missing data or inventing reference levels', () => {
    const current = withReadings({ co2_ppm: 1500, pm2_5_ug_m3: 5, relative_humidity_pct: 65, temperature_c: 25, voc_index: 200 })
    expect(statusFor(current, defaultThresholds, now)).toBe('attention')
    expect(metricStatusFor(current, 'pm2_5_ug_m3', defaultThresholds, now)).toBe('normal')
    expect(metricStatusFor(current, 'co2_ppm', defaultThresholds, now)).toBe('attention')
    expect(metricStatusFor(current, 'relative_humidity_pct', defaultThresholds, now)).toBe('attention')
    expect(metricStatusFor(current, 'temperature_c', defaultThresholds, now)).toBe('no threshold')
    expect(metricStatusFor(current, 'voc_index', defaultThresholds, now)).toBe('no threshold')
    expect(metricStatusFor(current, 'nox_index', defaultThresholds, now)).toBe('no data')
    expect(metricStatusFor(current, 'pm2_5_ug_m3', defaultThresholds, now + 11 * 60_000)).toBe('stale')
    expect(metricStatusFor({ id: 'empty', room: 'empty', samples: [] }, 'co2_ppm', defaultThresholds, now)).toBe('no data')
    for (const metric of ['pm1_0_ug_m3', 'pm4_0_ug_m3', 'pm10_0_ug_m3'] as const) {
      const unassessed = withReadings({ [metric]: 30 })
      expect(statusFor(unassessed, defaultThresholds, now)).toBe('not assessed')
      expect(metricStatusFor(unassessed, metric, defaultThresholds, now)).toBe('no threshold')
      expect(metricStatusFor(unassessed, metric, defaultThresholds, now + 11 * 60_000)).toBe('stale')
      expect(alertsFor([unassessed], defaultThresholds, now)).toEqual([])
    }
  })

  it('migrates old settings and rejects invalid range pairs without losing other valid settings', () => {
    expect(parseThresholds({ co2: 1200, pm25: 10, staleMinutes: 5 })).toEqual({
      ...defaultThresholds, co2: 1200, pm25: 10, staleMinutes: 5,
    })
    for (const saved of [null, [], 'invalid']) expect(parseThresholds(saved)).toEqual(defaultThresholds)
    expect(parseThresholds({ co2: 1200, humidityMin: 70, humidityMax: 60, temperatureMin: -5, temperatureMax: 0 })).toEqual({
      ...defaultThresholds, co2: 1200, temperatureMin: -5, temperatureMax: 0,
    })
    expect(parseThresholds({ humidityMin: -1, humidityMax: 101, temperatureMin: 30, temperatureMax: 20 })).toEqual(defaultThresholds)
    expect(validRange({ min: 50, max: 50 }, true)).toBe(false)
    expect(validRange({ min: 0, max: 100 }, true)).toBe(true)
    expect(validRange({ min: 0, max: Infinity })).toBe(false)
  })

  it('grades scalar deviations using the saved threshold and preserves the at-threshold alert boundary', () => {
    for (const [value, expected] of [[999, 'normal'], [1000, 'warning'], [1249.99, 'warning'], [1250, 'high']] as const) {
      expect(metricSeverityFor(withReadings({ co2_ppm: value }), 'co2_ppm', defaultThresholds, now)).toBe(expected)
    }
    expect(metricSeverityFor(withReadings({ co2_ppm: 1250 }), 'co2_ppm', { ...defaultThresholds, co2: 1200 }, now)).toBe('warning')
    expect(metricSeverityFor(withReadings({ co2_ppm: 1500 }), 'co2_ppm', { ...defaultThresholds, co2: 1200 }, now)).toBe('high')
    expect(metricSeverityFor(withReadings({ pm2_5_ug_m3: 18.75 }), 'pm2_5_ug_m3', defaultThresholds, now)).toBe('high')
    expect(metricSeverityFor(withReadings({ pm2_5_ug_m3: 0 }), 'pm2_5_ug_m3', defaultThresholds, now)).toBe('normal')
  })

  it('grades both ends of a range by its width, including ranges spanning zero', () => {
    for (const [value, expected] of [[35, 'high'], [35.01, 'warning'], [40, 'normal'], [60, 'normal'], [64.99, 'warning'], [65, 'high']] as const) {
      expect(metricSeverityFor(withReadings({ relative_humidity_pct: value }), 'relative_humidity_pct', defaultThresholds, now)).toBe(expected)
    }
    const thresholds = { ...defaultThresholds, temperatureEnabled: true, temperatureMin: -5, temperatureMax: 5 }
    for (const value of [-7.5, 7.5]) expect(metricSeverityFor(withReadings({ temperature_c: value }), 'temperature_c', thresholds, now)).toBe('high')
    for (const value of [-7.49, 7.49]) expect(metricSeverityFor(withReadings({ temperature_c: value }), 'temperature_c', thresholds, now)).toBe('warning')
    expect(metricSeverityFor(withReadings({ temperature_c: 0 }), 'temperature_c', thresholds, now)).toBe('normal')
  })

  it('does not grade stale, future, missing, invalid or unconfigured readings as within thresholds', () => {
    const current = withReadings({ co2_ppm: 1500, temperature_c: 30, voc_index: 200, pm10_0_ug_m3: 100 })
    for (const metric of ['temperature_c', 'voc_index', 'pm10_0_ug_m3', 'nox_index'] as const) {
      expect(metricSeverityFor(current, metric, defaultThresholds, now)).toBe('neutral')
    }
    expect(metricSeverityFor(current, 'co2_ppm', defaultThresholds, now + 11 * 60_000)).toBe('neutral')
    expect(metricSeverityFor(current, 'co2_ppm', defaultThresholds, now - 2 * 60_000)).toBe('neutral')
    expect(metricSeverityFor(withReadings({ co2_ppm: NaN }), 'co2_ppm', defaultThresholds, now)).toBe('neutral')
    expect(metricSeverityFor({ id: 'empty', room: 'empty', samples: [] }, 'co2_ppm', defaultThresholds, now)).toBe('neutral')
  })
})
