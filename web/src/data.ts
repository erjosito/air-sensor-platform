import { readingKeys, type Device, type DeviceSample, type ReadingKey, type Readings, type Telemetry } from './types'

export const defaultRooms: Record<string, string> = {
  'airq-sensor-00': 'Room 1',
  'airq-sensor-01': 'Room 2',
  'airq-sensor-02': 'Room 3',
  'airq-sensor-03': 'Room 4',
}

type MapBox = { x: number; y: number; allY: number; width: number; height: number; allHeight: number }
export type DashboardLayout = {
  roomNames: Record<string, string>
  tiles: (MapBox & { id: string })[]
  unmonitored: (MapBox & { label: string })[]
}

export const defaultLayout: DashboardLayout = {
  roomNames: defaultRooms,
  tiles: Object.keys(defaultRooms).map((id, index) => ({
    id, x: 15 + index % 2 * 370, y: 15 + Math.floor(index / 2) * 230,
    allY: 15 + Math.floor(index / 2) * 285, width: 360, height: 215, allHeight: 260,
  })),
  unmonitored: [],
}

function parseTelemetry(value: unknown): Telemetry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid telemetry object')
  const record = value as Record<string, unknown>
  if (record.schemaVersion !== 1 || typeof record.capturedAt !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(record.capturedAt) ||
      !Number.isFinite(Date.parse(record.capturedAt)) || !record.readings ||
      typeof record.readings !== 'object' || Array.isArray(record.readings)) throw new Error('Invalid telemetry envelope')
  const entries = Object.entries(record.readings)
  if (!entries.length || Object.keys(record).some(key => !['schemaVersion', 'capturedAt', 'readings'].includes(key))) throw new Error('Invalid telemetry fields')
  const readings: Readings = {}
  for (const [key, number] of entries) {
    if (!readingKeys.includes(key as ReadingKey) || typeof number !== 'number' || !Number.isFinite(number) ||
        (key !== 'temperature_c' && number < 0) || (key === 'relative_humidity_pct' && number > 100)) throw new Error(`Invalid reading: ${key}`)
    readings[key as ReadingKey] = number
  }
  return { schemaVersion: 1, capturedAt: record.capturedAt, readings }
}

export function parseSamples(value: unknown): DeviceSample[] {
  if (!Array.isArray(value)) throw new Error('API response must be an array')
  return value.map(item => {
    if (!item || typeof item !== 'object' || typeof item.deviceId !== 'string' || !item.deviceId.trim()) throw new Error('API response contains an invalid device ID')
    return { deviceId: item.deviceId, telemetry: parseTelemetry(item.telemetry) }
  })
}

export function groupDevices(samples: DeviceSample[], rooms: Record<string, string>): Device[] {
  const grouped = new Map<string, Telemetry[]>(Object.keys(rooms).map(id => [id, []]))
  for (const sample of samples) {
    if (!grouped.has(sample.deviceId)) grouped.set(sample.deviceId, [])
    grouped.get(sample.deviceId)!.push(sample.telemetry)
  }
  return [...grouped].map(([id, entries]) => {
    const sorted = [...entries].sort((a, b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt))
    return { id, room: rooms[id] || id, samples: sorted, latest: sorted.at(-1) }
  })
}

export function telemetryApiUrl(url: string, origin: string): URL {
  const target = new URL(url, origin)
  if (target.protocol !== 'https:' && !(target.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname))) throw new Error('The API must use HTTPS, except on localhost.')
  target.searchParams.set('hours', '168')
  return target
}

export async function fetchSamples(url: string, accessToken: string, signal?: AbortSignal): Promise<DeviceSample[]> {
  const target = telemetryApiUrl(url, window.location.origin)
  const response = await fetch(target, { headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' }, signal, cache: 'no-store' })
  if (!response.ok) throw new Error(`Telemetry API returned ${response.status}.`)
  return parseSamples(await response.json())
}

export async function fetchLayout(url: string, accessToken: string, signal: AbortSignal): Promise<DashboardLayout | null> {
  const target = new URL('dashboard-layout', telemetryApiUrl(url, window.location.origin))
  const response = await fetch(target, { headers: { Authorization: `Bearer ${accessToken}` }, signal, cache: 'no-store' })
  if (response.status === 204) return null
  if (!response.ok) throw new Error(`Dashboard layout API returned ${response.status}.`)
  return response.json()
}

export function demoSamples(now = Date.now()): DeviceSample[] {
  return ['airq-sensor-00'].flatMap(deviceId => Array.from({ length: 169 }, (_, index) => {
    const age = 168 - index
    const co2 = Math.round(1000 + 130 * Math.sin(index / 5) + 60 * Math.cos(index / 13))
    return { deviceId, telemetry: { schemaVersion: 1 as const, capturedAt: new Date(now - age * 3_600_000).toISOString(), readings: {
      co2_ppm: co2, pm2_5_ug_m3: Math.round((6 + Math.sin(index / 4) * 2) * 10) / 10,
      temperature_c: Math.round((21.1 + Math.sin(index / 5) * .8) * 10) / 10,
      relative_humidity_pct: Math.round(44 + Math.sin(index / 6) * 4),
      voc_index: Math.round(92 + 15 * Math.sin(index / 7)), nox_index: Math.round(2 + Math.sin(index / 8)),
    } } }
  }))
}
