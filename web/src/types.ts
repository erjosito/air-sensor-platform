export const readingKeys = [
  'pm1_0_ug_m3', 'pm2_5_ug_m3', 'pm4_0_ug_m3', 'pm10_0_ug_m3',
  'temperature_c', 'relative_humidity_pct', 'co2_ppm', 'voc_index', 'nox_index',
] as const
export type ReadingKey = typeof readingKeys[number]
export type Readings = Partial<Record<ReadingKey, number>>
export interface Telemetry { schemaVersion: 1; capturedAt: string; readings: Readings }
export interface DeviceSample { deviceId: string; telemetry: Telemetry }
export interface Device { id: string; room: string; samples: Telemetry[]; latest?: Telemetry }
export interface ReferenceRange { min: number; max: number }
export interface Thresholds {
  co2: number
  pm25: number
  staleMinutes: number
  humidityMin: number
  humidityMax: number
  temperatureMin: number
  temperatureMax: number
  temperatureEnabled: boolean
}
