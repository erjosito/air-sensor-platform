import type { ReadingKey, ReferenceRange, Telemetry } from './types'

export const metrics = {
  co2_ppm: { label: 'CO₂', unit: 'ppm', decimals: 0 },
  pm1_0_ug_m3: { label: 'PM1', unit: 'µg/m³', decimals: 1 },
  pm2_5_ug_m3: { label: 'PM2.5', unit: 'µg/m³', decimals: 1 },
  pm4_0_ug_m3: { label: 'PM4', unit: 'µg/m³', decimals: 1 },
  pm10_0_ug_m3: { label: 'PM10', unit: 'µg/m³', decimals: 1 },
  temperature_c: { label: 'Temperature', unit: '°C', decimals: 1 },
  relative_humidity_pct: { label: 'Humidity', unit: '%', decimals: 0 },
  voc_index: { label: 'VOC index', unit: '', decimals: 0 },
  nox_index: { label: 'NOx index', unit: '', decimals: 0 },
} as const satisfies Partial<Record<ReadingKey, { label: string; unit: string; decimals: number }>>
export type TrendMetric = keyof typeof metrics
export interface TrendPoint { time: number; value: number }

export function trendScale(points: TrendPoint[], metric: TrendMetric, reference?: number | ReferenceRange) {
  const limits = typeof reference === 'number' ? [{ value: reference, label: 'Alert threshold' }]
    : reference ? [{ value: reference.min, label: 'Minimum threshold' }, { value: reference.max, label: 'Maximum threshold' }] : []
  const values = [...points.map(point => point.value), ...limits.map(limit => limit.value)]
  const low = values.reduce((min, value) => Math.min(min, value), Infinity)
  const high = values.reduce((max, value) => Math.max(max, value), -Infinity)
  const padding = Math.max((high - low) * .15, Math.abs(high) * .02, metrics[metric].decimals ? .1 : 1)
  const min = metric === 'temperature_c' ? low - padding : Math.max(0, low - padding)
  const max = metric === 'relative_humidity_pct' ? Math.min(100, high + padding) : high + padding
  const bands: { min: number; max: number }[] = []
  if (typeof reference === 'number') {
    if (max > reference) bands.push({ min: reference, max })
  } else if (reference) {
    if (min < reference.min) bands.push({ min, max: reference.min })
    if (max > reference.max) bands.push({ min: reference.max, max })
  }
  return { min, max, limits, bands }
}

export function trendPoints(samples: Telemetry[], metric: TrendMetric, hours: number, now: number): TrendPoint[] {
  const start = now - hours * 3_600_000
  return samples.flatMap(sample => {
    const time = Date.parse(sample.capturedAt)
    const value = sample.readings[metric]
    return Number.isFinite(time) && time >= start && time <= now && value !== undefined && Number.isFinite(value)
      ? [{ time, value }] : []
  }).sort((a, b) => a.time - b.time)
}

export function trendSegments(points: TrendPoint[], maxGapMs: number): TrendPoint[][] {
  const segments: TrendPoint[][] = []
  for (const point of points) {
    const previous = segments.at(-1)
    if (!previous || point.time - previous[previous.length - 1].time > maxGapMs) segments.push([point])
    else previous.push(point)
  }
  return segments
}
