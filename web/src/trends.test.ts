import { describe, expect, it } from 'vitest'
import { trendPoints, trendScale, trendSegments } from './trends'
import type { Telemetry } from './types'

const now = Date.parse('2026-01-08T12:00:00Z')
const sample = (hoursAgo: number, readings: Telemetry['readings']): Telemetry => ({
  schemaVersion: 1, capturedAt: new Date(now - hoursAgo * 3_600_000).toISOString(), readings,
})

describe('room history', () => {
  it('filters by metric and requested window, including its boundaries, and sorts by capture time', () => {
    const samples = [sample(0, { temperature_c: -2 }), sample(25, { temperature_c: 3 }), sample(24, { temperature_c: 2 }), sample(1, { co2_ppm: 800 }), sample(-1, { temperature_c: 99 })]
    expect(trendPoints(samples, 'temperature_c', 24, now).map(point => point.value)).toEqual([2, -2])
    expect(trendPoints(samples, 'temperature_c', 168, now).map(point => point.value)).toEqual([3, 2, -2])
    expect(trendPoints(samples, 'pm2_5_ug_m3', 24, now)).toEqual([])
  })
  it('splits the line at missing periods instead of connecting them', () => {
    const points = trendPoints([sample(0, { co2_ppm: 1 }), sample(1, { co2_ppm: 2 }), sample(10, { co2_ppm: 3 })], 'co2_ppm', 24, now)
    expect(trendSegments(points, 3 * 3_600_000).map(segment => segment.length)).toEqual([1, 2])
  })

  it.each(['pm1_0_ug_m3', 'pm2_5_ug_m3', 'pm4_0_ug_m3', 'pm10_0_ug_m3'] as const)('uses only reported %s readings for 24-hour and seven-day histories', metric => {
    const samples = [sample(25, { [metric]: 9 }), sample(0, { [metric]: 0 }), sample(1, { co2_ppm: 800 })]
    expect(trendPoints(samples, metric, 24, now).map(point => point.value)).toEqual([0])
    expect(trendPoints(samples, metric, 168, now).map(point => point.value)).toEqual([9, 0])
  })

  it('keeps both reference limits visible and shades only outside a range', () => {
    const points = [{ time: now, value: 45 }]
    const scale = trendScale(points, 'relative_humidity_pct', { min: 40, max: 60 })
    expect(scale.min).toBeLessThan(40)
    expect(scale.max).toBeGreaterThan(60)
    expect(scale.bands).toEqual([{ min: scale.min, max: 40 }, { min: 60, max: scale.max }])
    expect(scale.limits.map(limit => limit.value)).toEqual([40, 60])
    const fullRange = trendScale(points, 'relative_humidity_pct', { min: 0, max: 100 })
    expect(fullRange).toMatchObject({ min: 0, max: 100, bands: [] })
  })

  it('shows upper-only shading, includes outliers, and follows custom thresholds', () => {
    for (const value of [5, 150]) {
      const scale = trendScale([{ time: now, value }], 'pm2_5_ug_m3', 15)
      expect(scale.min).toBeLessThanOrEqual(Math.min(value, 15))
      expect(scale.max).toBeGreaterThan(Math.max(value, 15))
      expect(scale.bands).toEqual([{ min: 15, max: scale.max }])
      expect(scale.limits.map(limit => limit.value)).toEqual([15])
    }
    const custom = trendScale([{ time: now, value: 45 }], 'relative_humidity_pct', { min: 30, max: 50 })
    expect(custom.bands).toEqual([{ min: custom.min, max: 30 }, { min: 50, max: custom.max }])
    const noReference = trendScale([{ time: now, value: -5 }], 'temperature_c')
    expect(noReference).toMatchObject({ bands: [], limits: [] })
    expect(noReference.min).toBeLessThan(-5)
    expect(noReference.max).toBeGreaterThan(-5)
  })
})
