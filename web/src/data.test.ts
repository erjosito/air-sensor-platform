import { describe, expect, it } from 'vitest'
import { defaultRooms, demoSamples, groupDevices, parseSamples, telemetryApiUrl } from './data'

const sample = (capturedAt: string, value: number) => ({ deviceId: 'airq-sensor-00', telemetry: { schemaVersion: 1, capturedAt, readings: { co2_ppm: value } } })

describe('telemetry adapter', () => {
  it('orders readings by capture time, uses trusted device ID, and retains empty configured devices', () => {
    const devices = groupDevices(parseSamples([sample('2026-01-01T11:00:00Z', 900), sample('2026-01-01T10:00:00Z', 500)]), { 'airq-sensor-00': 'Study', 'airq-sensor-01': 'Bedroom' })
    expect(devices[0].latest?.readings.co2_ppm).toBe(900)
    expect(devices[0].samples[0].readings.co2_ppm).toBe(500)
    expect(devices[1].latest).toBeUndefined()
  })
  it('rejects invalid envelopes, readings and missing identity', () => {
    expect(() => parseSamples([{ telemetry: sample('2026-01-01T10:00:00Z', 1).telemetry }])).toThrow()
    expect(() => parseSamples([sample('not a date', 1)])).toThrow()
    expect(() => parseSamples([sample('2026-01-01T10:00:00Z', -1)])).toThrow()
    expect(() => parseSamples([{ deviceId: 'a', telemetry: { schemaVersion: 1, capturedAt: '2026-01-01T10:00:00Z', readings: { relative_humidity_pct: 101 } } }])).toThrow()
  })
  it('accepts a negative temperature and preserves additional devices', () => {
    const parsed = parseSamples([{ deviceId: 'extra', telemetry: { schemaVersion: 1, capturedAt: '2026-01-01T10:00:00+01:00', readings: { temperature_c: -5 } } }])
    expect(groupDevices(parsed, {})[0].latest?.readings.temperature_c).toBe(-5)
  })
  it('leaves rooms without demo readings in the no-data state', () => {
    const now = Date.parse('2026-01-08T12:00:00Z')
    const samples = demoSamples(now)
    const devices = groupDevices(samples, defaultRooms)
    expect(devices.filter(device => device.latest).map(device => device.id)).toEqual(['airq-sensor-00'])
    expect(devices.filter(device => !device.latest)).toHaveLength(3)
    expect(Date.parse(samples[0].telemetry.capturedAt)).toBe(now - 168 * 3_600_000)
    expect(Date.parse(samples.at(-1)!.telemetry.capturedAt)).toBe(now)
  })
  it('requests a bounded seven-day history without discarding other endpoint parameters', () => {
    expect(telemetryApiUrl('/api/telemetry?foo=bar&hours=24', 'https://example.test').toString()).toBe('https://example.test/api/telemetry?foo=bar&hours=168')
    expect(() => telemetryApiUrl('http://example.test/api', 'https://example.test')).toThrow()
  })
})
