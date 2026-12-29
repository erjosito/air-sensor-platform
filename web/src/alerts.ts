import type { Device, ReadingKey, ReferenceRange, Thresholds } from './types'

export const defaultThresholds: Thresholds = {
  co2: 1000, pm25: 15, staleMinutes: 10,
  humidityMin: 40, humidityMax: 60, temperatureMin: 18, temperatureMax: 26,
  temperatureEnabled: false,
}
export type DeviceStatus = 'no data' | 'not assessed' | 'stale' | 'attention' | 'normal'
export interface Alert { deviceId: string; room: string; message: string; detail: string }

export function validRange(range: ReferenceRange, humidity = false): boolean {
  return Number.isFinite(range.min) && Number.isFinite(range.max) && range.min < range.max &&
    (!humidity || (range.min >= 0 && range.max <= 100))
}

export function parseThresholds(saved: unknown): Thresholds {
  const result = { ...defaultThresholds }
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return result
  result.temperatureEnabled = Reflect.get(saved, 'temperatureEnabled') === true
  for (const key of Object.keys(result) as (keyof Thresholds)[]) {
    if (key === 'temperatureEnabled') continue
    const value: unknown = Reflect.get(saved, key)
    if (typeof value === 'number' && Number.isFinite(value) &&
      (!['co2', 'pm25', 'staleMinutes'].includes(key) || value > 0)) result[key] = value
  }
  if (!validRange({ min: result.humidityMin, max: result.humidityMax }, true)) {
    result.humidityMin = defaultThresholds.humidityMin
    result.humidityMax = defaultThresholds.humidityMax
  }
  if (!validRange({ min: result.temperatureMin, max: result.temperatureMax })) {
    result.temperatureMin = defaultThresholds.temperatureMin
    result.temperatureMax = defaultThresholds.temperatureMax
  }
  return result
}

export function referenceForMetric(metric: ReadingKey, thresholds: Thresholds): number | ReferenceRange | undefined {
  if (metric === 'co2_ppm') return thresholds.co2
  if (metric === 'pm2_5_ug_m3') return thresholds.pm25
  if (metric === 'relative_humidity_pct') return { min: thresholds.humidityMin, max: thresholds.humidityMax }
  if (metric === 'temperature_c' && thresholds.temperatureEnabled) return { min: thresholds.temperatureMin, max: thresholds.temperatureMax }
}

export function referenceComparison(value: number | undefined, reference: number | ReferenceRange, unit: string): string | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined
  const format = (number: number) => new Intl.NumberFormat(undefined, { maximumSignificantDigits: 6 }).format(number)
  if (typeof reference !== 'number') {
    if (!validRange(reference, unit === '%')) return undefined
    const label = `${format(reference.min)}–${format(reference.max)} ${unit}`
    if (value >= reference.min && value <= reference.max) return `Within target range (${label})`
    const below = value < reference.min
    const difference = below ? reference.min - value : value - reference.max
    return `${format(difference)} ${unit === '%' ? 'percentage points' : unit} ${below ? 'below minimum' : 'above maximum'} (${label})`
  }
  if (!Number.isFinite(reference) || reference <= 0) return undefined
  const difference = value - reference
  const referenceLabel = `${format(reference)} ${unit}`
  if (difference === 0) return `At threshold (${referenceLabel})`
  return `${format(Math.abs(difference))} ${unit} ${difference > 0 ? 'above' : 'below'} threshold (${referenceLabel}; ${format(Math.abs(difference) / reference * 100)}%)`
}

export function statusFor(device: Device, thresholds: Thresholds, now = Date.now()): DeviceStatus {
  if (!device.latest) return 'no data'
  const age = now - Date.parse(device.latest.capturedAt)
  if (!Number.isFinite(age) || age < -60_000 || age > thresholds.staleMinutes * 60_000) return 'stale'
  const r = device.latest.readings
  if (r.co2_ppm === undefined && r.pm2_5_ug_m3 === undefined &&
    (!thresholds.temperatureEnabled || r.temperature_c === undefined) && r.relative_humidity_pct === undefined) return 'not assessed'
  return (r.co2_ppm !== undefined && r.co2_ppm >= thresholds.co2) ||
    (r.pm2_5_ug_m3 !== undefined && r.pm2_5_ug_m3 >= thresholds.pm25) ||
    (r.relative_humidity_pct !== undefined && (r.relative_humidity_pct < thresholds.humidityMin || r.relative_humidity_pct > thresholds.humidityMax)) ||
    (thresholds.temperatureEnabled && r.temperature_c !== undefined && (r.temperature_c < thresholds.temperatureMin || r.temperature_c > thresholds.temperatureMax)) ? 'attention' : 'normal'
}

export function metricStatusFor(device: Device, metric: ReadingKey, thresholds: Thresholds, now = Date.now()): DeviceStatus | 'no threshold' {
  const overall = statusFor(device, thresholds, now)
  if (overall === 'stale' || overall === 'no data') return overall
  const value = device.latest?.readings[metric]
  if (value === undefined || !Number.isFinite(value)) return 'no data'
  const reference = referenceForMetric(metric, thresholds)
  if (reference === undefined) return 'no threshold'
  return (typeof reference === 'number' ? value >= reference : value < reference.min || value > reference.max) ? 'attention' : 'normal'
}

export const farOutsideFraction = .25
export const metricSeverityLabels = {
  normal: 'Within thresholds',
  warning: 'At or slightly outside thresholds',
  high: 'Well outside thresholds',
  neutral: 'Unassessed, stale or missing',
}
export type MetricSeverity = keyof typeof metricSeverityLabels

export function metricSeverityFor(device: Device, metric: ReadingKey, thresholds: Thresholds, now = Date.now()): MetricSeverity {
  const status = metricStatusFor(device, metric, thresholds, now)
  if (status === 'normal') return 'normal'
  if (status !== 'attention') return 'neutral'
  const value = device.latest?.readings[metric]
  const reference = referenceForMetric(metric, thresholds)
  if (value === undefined || reference === undefined) return 'neutral'
  if (typeof reference === 'number') return value >= reference * (1 + farOutsideFraction) ? 'high' : 'warning'
  const margin = (reference.max - reference.min) * farOutsideFraction
  return value <= reference.min - margin || value >= reference.max + margin ? 'high' : 'warning'
}

export function alertsFor(devices: Device[], thresholds: Thresholds, now = Date.now()): Alert[] {
  return devices.flatMap(device => {
    if (statusFor(device, thresholds, now) !== 'attention' || !device.latest) return []
    const r = device.latest.readings
    const alerts: Alert[] = []
    if (r.co2_ppm !== undefined && r.co2_ppm >= thresholds.co2) alerts.push({
      deviceId: device.id, room: device.room, message: 'Consider some fresh air',
      detail: `CO₂ is ${r.co2_ppm} ppm: ${referenceComparison(r.co2_ppm, thresholds.co2, 'ppm')}. Open a window if outdoor conditions are suitable.`,
    })
    if (r.pm2_5_ug_m3 !== undefined && r.pm2_5_ug_m3 >= thresholds.pm25) alerts.push({
      deviceId: device.id, room: device.room, message: 'Check the air in this room',
      detail: `PM2.5 is ${r.pm2_5_ug_m3} µg/m³: ${referenceComparison(r.pm2_5_ug_m3, thresholds.pm25, 'µg/m³')}. Check possible indoor sources and outdoor air before opening a window.`,
    })
    for (const info of [
      { key: 'relative_humidity_pct', label: 'Humidity', unit: '%', min: thresholds.humidityMin, max: thresholds.humidityMax,
        advice: 'Check moisture sources and ventilation; consider outdoor conditions before making changes.' },
      { key: 'temperature_c', label: 'Temperature', unit: '°C', min: thresholds.temperatureMin, max: thresholds.temperatureMax,
        advice: 'Check heating, cooling or shading to improve room comfort.' },
    ] as const) {
      if (info.key === 'temperature_c' && !thresholds.temperatureEnabled) continue
      const value = r[info.key]
      if (value === undefined || (value >= info.min && value <= info.max)) continue
      alerts.push({
        deviceId: device.id, room: device.room,
        message: `${info.label} is ${value < info.min ? 'below' : 'above'} your comfort range`,
        detail: `${info.label} is ${value} ${info.unit}: ${referenceComparison(value, info, info.unit)}. ${info.advice}`,
      })
    }
    return alerts
  })
}
