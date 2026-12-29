import { afterEach, describe, expect, it, vi } from 'vitest'

describe('signed-out welcome', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it('shows comparisons using the browser-configured thresholds for current readings', async () => {
    vi.stubEnv('VITE_DATA_MODE', 'demo')
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T12:00:00Z'))
    vi.stubGlobal('window', {})
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => key === 'airspace.thresholds' ? JSON.stringify({
        co2: 800, pm25: 3, staleMinutes: 10,
        humidityMin: 30, humidityMax: 40, temperatureMin: 22, temperatureMax: 26,
        temperatureEnabled: true,
      }) : null,
      setItem: () => {},
    })
    const React = await import('react')
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { default: App } = await import('./App')
    const html = renderToStaticMarkup(React.createElement(App))
    expect(html).toContain('ppm above threshold')
    expect(html).toContain('µg/m³ above threshold')
    expect(html).toContain('Latest in range:')
    expect(html).toContain('threshold (800 ppm;')
    expect(html).toContain('threshold (3 µg/m³;')
    expect(html).toContain('5 percentage points above maximum (30–40 %)')
    expect(html).toContain('0.2 °C below minimum (22–26 °C)')
    expect(html.indexOf('id="snapshot-title"')).toBeLessThan(html.indexOf('id="trends-title"'))
    expect(html.match(/class="metric-trend"/g)).toHaveLength(9)
    expect(html.match(/role="img" aria-label="[^"]+ trend for/g)).toHaveLength(6)
    expect(html).toContain('Time range for all charts')
    expect(html).toContain('<option value="all">All</option>')
    for (const key of ['co2_ppm', 'pm1_0_ug_m3', 'pm2_5_ug_m3', 'pm4_0_ug_m3', 'pm10_0_ug_m3', 'temperature_c', 'relative_humidity_pct', 'voc_index', 'nox_index']) {
      expect(html).toContain(`id="trend-${key}"`)
      expect(html).toContain(`href="#trend-${key}"`)
    }
    const visibleHtml = html.replace(/<details\b[^>]*>[\s\S]*?<\/details>/g, '')
    expect(visibleHtml.match(/class="metric-explanation"/g)).toHaveLength(10)
    for (const explanation of [
      'breathing in occupied rooms', 'reach deep into the lungs', 'adjusting heating or ventilation',
      'condensation and mould', 'cleaning products, paint and fragrances', 'gas cooking and traffic',
    ]) expect(visibleHtml).toContain(explanation)
    expect(html).toContain('For homes in Germany, including Munich')
    expect(html).toContain('Consider a tighter 40–50% winter target in Settings')
    expect(html).toContain('Defaults do not switch automatically by season or overwrite saved settings')
    expect(html).toContain('https://www.verbraucherzentrale.de/wissen/energie/strom-sparen/heizen-und-lueften-so-gehts-richtig-10426')
  })

  it('displays each supplied PM channel without substituting PM2.5 or fabricating missing readings', async () => {
    const React = await import('react')
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { ApartmentMap, RoomSnapshot, RoomTrends } = await import('./App')
    const { defaultThresholds } = await import('./alerts')
    const { defaultRooms, groupDevices, parseSamples } = await import('./data')
    const now = Date.parse('2026-01-01T12:00:00Z')
    const devices = groupDevices(parseSamples([{
      deviceId: 'airq-sensor-00', telemetry: { schemaVersion: 1, capturedAt: new Date(now).toISOString(),
        readings: { pm1_0_ug_m3: 0, pm2_5_ug_m3: 2.5, pm4_0_ug_m3: 4.4, pm10_0_ug_m3: 10.6 } },
    }]), defaultRooms)
    const common = { device: devices[0], thresholds: defaultThresholds, now }
    const snapshot = renderToStaticMarkup(React.createElement(RoomSnapshot, common))
    const trends = renderToStaticMarkup(React.createElement(RoomTrends, { ...common, hours: 24, onHoursChange: () => {} }))
    for (const value of ['0.0', '2.5', '4.4', '10.6']) {
      expect(snapshot).toContain(`>${value}<small> µg/m³</small>`)
      expect(trends).toContain(`latest ${value} µg/m³`)
    }
    expect(trends).toContain('PM readings do not identify specific allergens such as dust-mite allergens')
    expect(trends).toContain('<details class="particle-guidance"><summary>Particles, allergies &amp; sensitive airways</summary>')
    expect(trends).toContain('Low readings do not establish that a room is safe or allergen-free')
    expect(trends).toContain('not medical advice')
    expect(trends).toContain('not separate quantities to add together')
    expect(trends).toContain('Only PM2.5 has an alert threshold')
    expect(trends).toContain('https://www.epa.gov/pm-pollution/health-and-environmental-effects-particulate-matter-pm')
    const map = renderToStaticMarkup(React.createElement(ApartmentMap, {
      devices, metric: 'pm10_0_ug_m3', selectedId: devices[0].id, thresholds: defaultThresholds, now, onSelect: () => {},
    }))
    expect(map).toContain('10.6 µg/m³')
    expect(map).toContain('class="map-room no-threshold selected"')
    expect(map.match(/class="map-room no-data/g)).toHaveLength(3)
    const allMapProps = { devices, metric: 'all' as const, selectedId: devices[0].id, thresholds: defaultThresholds, now, onSelect: () => {} }
    const allMap = renderToStaticMarkup(React.createElement(ApartmentMap, allMapProps))
    expect(allMap).toContain('Apartment air map · All readings')
    expect(allMap).toContain('class="map-scroll" role="region" tabindex="0"')
    expect(allMap.match(/class="map-reading /g)).toHaveLength(36)
    expect(allMap).toContain('>0.0 µg/m³</text>')
    expect(allMap).toContain('>10.6 µg/m³</text>')
    expect(allMap.match(/class="map-room no-data/g)).toHaveLength(3)
    const staleMap = renderToStaticMarkup(React.createElement(ApartmentMap, { ...allMapProps, now: now + 11 * 60_000 }))
    expect(staleMap).not.toContain('10.6')
    expect(staleMap).toContain('class="map-room stale selected"')
    const { DeviceCard } = await import('./App')
    const allCard = renderToStaticMarkup(React.createElement(DeviceCard, { ...common, metric: 'all', selected: true, onSelect: () => {} }))
    expect(allCard).toContain('All readings')
    expect(allCard).toContain('PM10')
    expect(allCard).toContain('>10.6 <small>µg/m³</small>')
    expect(allCard).not.toContain('class="device-co2"')
    const missing = renderToStaticMarkup(React.createElement(RoomTrends, { ...common, device: devices[1], hours: 168, onHoursChange: () => {} }))
    for (const label of ['PM1', 'PM2.5', 'PM4', 'PM10']) expect(missing).toContain(`No ${label} readings in this time range.`)
    expect(missing).not.toContain('class="chart-reference-band"')
  })

  it('shows the chosen metric on the map and cards, keeps overall room status, and adds compact secondary readings', async () => {
    const React = await import('react')
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { ApartmentMap, DeviceCard } = await import('./App')
    const { defaultThresholds } = await import('./alerts')
    const { groupDevices, defaultRooms } = await import('./data')
    const now = Date.parse('2026-01-01T12:00:00Z')
    const devices = groupDevices([{
      deviceId: 'airq-sensor-00', telemetry: { schemaVersion: 1, capturedAt: new Date(now).toISOString(),
        readings: { co2_ppm: 1500, pm2_5_ug_m3: 5, relative_humidity_pct: 65, temperature_c: 21, voc_index: 200, nox_index: 1 } },
    }], defaultRooms)
    const common = { thresholds: defaultThresholds, now, metric: 'relative_humidity_pct' as const }
    const map = renderToStaticMarkup(React.createElement(ApartmentMap, { ...common, devices, selectedId: devices[0].id, onSelect: () => {} }))
    const card = renderToStaticMarkup(React.createElement(DeviceCard, { ...common, device: devices[0], selected: true, onSelect: () => {} }))
    expect(map).toContain('Apartment air map · Humidity')
    expect(map).not.toContain('Schematic, not to scale.')
    expect(map).toContain('65 %')
    expect(map.match(/class="map-room no-data/g)).toHaveLength(3)
    expect(card).toContain('Overall: attention')
    expect(card).toContain('Humidity · attention')
    expect(card).toContain('5 percentage points above maximum')
    for (const label of ['CO₂', 'PM2.5', 'Temperature']) expect(card).toContain(label)
    const noReference = renderToStaticMarkup(React.createElement(ApartmentMap, { ...common, metric: 'voc_index', devices, selectedId: devices[0].id, onSelect: () => {} }))
    expect(noReference).toContain('class="map-room no-threshold selected"')
    expect(noReference).toContain('>200</text>')
    expect(noReference).not.toContain('200 index')
    expect(noReference).not.toContain('class="map-room-status">no threshold')
    expect(noReference.match(/class="map-room-status">no data/g)).toHaveLength(3)
    const particles = renderToStaticMarkup(React.createElement(ApartmentMap, { ...common, metric: 'pm2_5_ug_m3', devices, selectedId: devices[0].id, onSelect: () => {} }))
    expect(particles).toContain('class="map-room normal selected"')
    const allMap = renderToStaticMarkup(React.createElement(ApartmentMap, { ...common, metric: 'all', devices, selectedId: devices[0].id, onSelect: () => {} }))
    expect(allMap).toContain('class="map-reading severity-high"><title>CO₂: Well outside thresholds</title>')
    expect(allMap).toContain('class="map-reading severity-normal"><title>PM2.5: Within thresholds</title>')
    expect(allMap).toContain('class="map-reading severity-neutral"><title>VOC index: Unassessed, stale or missing</title>')
    expect(allMap).toContain('>1</text>')
    expect(allMap).not.toContain('1 index')
    const { RoomSnapshot, Trend } = await import('./App')
    const snapshot = renderToStaticMarkup(React.createElement(RoomSnapshot, { device: devices[0], thresholds: defaultThresholds, now }))
    expect(snapshot).toContain('<strong>1</strong>')
    const indexCard = renderToStaticMarkup(React.createElement(DeviceCard, { ...common, metric: 'nox_index', device: devices[0], selected: true, onSelect: () => {} }))
    expect(indexCard).toContain('class="device-co2">1</span>')
    const indexTrend = renderToStaticMarkup(React.createElement(Trend, { device: devices[0], metric: 'nox_index', thresholds: defaultThresholds, now, hours: 24 }))
    expect(indexTrend).toContain('latest 1.')
    expect(indexTrend).toContain('<th scope="col">NOx index</th>')
    expect(indexTrend).not.toContain('NOx index ()')
  })

  it('renders labeled chart bands for configured limits, but none for unconfigured temperature or indexes', async () => {
    const React = await import('react')
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { Trend } = await import('./App')
    const { defaultThresholds } = await import('./alerts')
    const { demoSamples, defaultRooms, groupDevices } = await import('./data')
    const now = Date.parse('2026-01-01T12:00:00Z')
    const device = groupDevices(demoSamples(now), defaultRooms)[0]
    const render = (metric: 'relative_humidity_pct' | 'co2_ppm' | 'temperature_c' | 'voc_index', temperatureEnabled = false) => renderToStaticMarkup(
      React.createElement(Trend, { device, hours: 24, metric, now, thresholds: { ...defaultThresholds, temperatureEnabled } }),
    )
    const humidity = render('relative_humidity_pct')
    expect(humidity.match(/class="chart-reference-band"/g)).toHaveLength(2)
    expect(humidity).toContain('Min 40 %')
    expect(humidity).toContain('Max 60 %')
    expect(humidity).not.toContain('Light red: outside thresholds')
    expect(humidity).toContain('Minimum threshold: 40 %; Maximum threshold: 60 %')
    expect(humidity).toContain('href="https://verbraucherzentrale-energieberatung.de/sanieren-bauen/schimmel-feuchte/lueften/"')
    expect(humidity).toContain('Default guidance')
    expect(humidity).toContain('rel="noopener noreferrer"')
    const co2 = render('co2_ppm')
    expect(co2.match(/class="chart-reference-band"/g)).toHaveLength(1)
    expect(co2).toContain('Max 1000 ppm')
    expect(co2).toContain('href="https://www.umweltbundesamt.de/system/files/medien/pdfs/kohlendioxid_2008.pdf"')
    const particles = renderToStaticMarkup(React.createElement(Trend, {
      device, hours: 24, metric: 'pm2_5_ug_m3', now, thresholds: defaultThresholds,
    }))
    expect(particles).toContain('href="https://www.who.int/news-room/questions-and-answers/item/who-global-air-quality-guidelines"')
    expect(particles).toContain('Default guidance (24h average)')
    for (const metric of ['temperature_c', 'voc_index'] as const) {
      expect(render(metric)).not.toContain('chart-reference-band')
      expect(render(metric)).not.toContain('chart-reference-limit')
    }
    expect(render('temperature_c', true)).toContain('personal comfort setting')
    expect(render('temperature_c', true)).not.toContain('Default guidance')
    const empty = renderToStaticMarkup(React.createElement(Trend, {
      device: undefined, hours: 24, metric: 'relative_humidity_pct', now, thresholds: defaultThresholds,
    }))
    expect(empty).toContain('No Humidity readings')
    expect(empty).not.toContain('<svg')
  })

  it('provides touch-friendly metric explanations with authoritative links and averaging caveats', async () => {
    const React = await import('react')
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { MetricHelp } = await import('./App')
    const particles = renderToStaticMarkup(React.createElement(MetricHelp, { metric: 'pm2_5_ug_m3' }))
    expect(particles).toContain('<summary>')
    expect(particles).toContain('About PM2.5')
    expect(particles).toContain('2.5 micrometres')
    expect(particles).toContain('24-hour average')
    expect(particles).toContain('annual average')
    expect(particles).toContain('not as proof of guideline compliance')
    expect(particles).toContain('href="https://www.epa.gov/pm-pollution/particulate-matter-pm-basics"')
    expect(particles).toContain('rel="noopener noreferrer"')
    const voc = renderToStaticMarkup(React.createElement(MetricHelp, { metric: 'voc_index' }))
    expect(voc).toContain('not a concentration')
    expect(voc).toContain('No residential health threshold')
  })

  it('does not render room names, the floor plan, or dashboard navigation before authorization', async () => {
    vi.stubEnv('VITE_DATA_MODE', 'api')
    vi.stubEnv('VITE_MSAL_CLIENT_ID', 'test-client')
    vi.stubEnv('VITE_API_SCOPES', 'api://test/access')
    vi.stubGlobal('window', {})
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
    const React = await import('react')
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { default: App } = await import('./App')
    const html = renderToStaticMarkup(React.createElement(App))
    expect(html).toContain('Sign in with Microsoft')
    expect(html).not.toContain('Apartment air map')
    expect(html).not.toContain('Room 1')
    expect(html).not.toContain('Room 2')
    expect(html).not.toContain('airq-sensor-00')
    expect(html).not.toContain('Mobile navigation')
  })
})
