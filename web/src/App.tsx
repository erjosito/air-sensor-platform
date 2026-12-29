import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PublicClientApplication } from '@azure/msal-browser'
import { Activity, ArrowRight, Check, ChevronDown, CircleHelp, Clock3, CloudSun, Droplets, Home, LayoutGrid, Leaf, LogIn, LogOut, RefreshCw, Settings2, Thermometer, Wind } from 'lucide-react'
import { accessToken, createAuth } from './auth'
import { alertsFor, defaultThresholds, farOutsideFraction, metricSeverityFor, metricSeverityLabels, metricStatusFor, parseThresholds, referenceComparison, referenceForMetric, statusFor, validRange } from './alerts'
import { defaultLayout, defaultRooms, demoSamples, fetchLayout, fetchSamples, groupDevices, type DashboardLayout } from './data'
import { metrics, trendPoints, trendScale, trendSegments, type TrendMetric } from './trends'
import { metricHelp, particleGuidance } from './metricHelp'
import { Notifications, notificationRoom } from './Notifications'
import type { Device, DeviceSample, ReferenceRange, Thresholds } from './types'

type Page = 'overview' | 'rooms' | 'settings'
type OverviewMetric = TrendMetric | 'all'
const mode = import.meta.env.VITE_DATA_MODE || 'demo'
const clientId = import.meta.env.VITE_MSAL_CLIENT_ID?.trim() || ''
const scopes = (import.meta.env.VITE_API_SCOPES || '').split(/\s+/).filter(Boolean)
const apiUrl = import.meta.env.VITE_API_URL || '/api/telemetry'
const validMode = mode === 'demo' || mode === 'api'
const formatNumber = (value: number | undefined, decimals = 0) => value === undefined ? '—' : value.toFixed(decimals)
const formatReading = (value: number | undefined, metric: TrendMetric) => [formatNumber(value, metrics[metric].decimals), metrics[metric].unit].filter(Boolean).join(' ')
const timeLabel = (time?: string) => time ? new Date(time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : 'Never'
const metricKeys = Object.keys(metrics) as TrendMetric[]
const metricPresentation = {
  co2_ppm: { icon: Wind, color: 'sage' },
  pm1_0_ug_m3: { icon: Wind, color: 'sage' },
  pm2_5_ug_m3: { icon: Wind, color: 'sage' },
  pm4_0_ug_m3: { icon: Wind, color: 'sage' },
  pm10_0_ug_m3: { icon: Wind, color: 'sage' },
  temperature_c: { icon: Thermometer, color: 'peach' },
  relative_humidity_pct: { icon: Droplets, color: 'blue' },
  voc_index: { icon: Activity, color: 'lavender' },
  nox_index: { icon: Activity, color: 'lavender' },
}

function storedRooms(): Record<string, string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem('airspace.rooms') || '{}')
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {}
    const oldDefaults: Record<string, string> = { 'airq-sensor-00': 'Living room', 'airq-sensor-01': 'Bedroom', 'airq-sensor-02': 'Home office', 'airq-sensor-03': 'Kitchen' }
    return Object.fromEntries(Object.entries(saved).filter(([key, value]) => key && typeof value === 'string' && value.trim() && value !== oldDefaults[key] && value !== defaultRooms[key]).map(([key, value]) => [key, String(value).trim()]))
  } catch { return {} }
}
function storedThresholds(): Thresholds {
  try {
    return parseThresholds(JSON.parse(localStorage.getItem('airspace.thresholds') || '{}'))
  } catch { return defaultThresholds }
}

export function Trend({ device, hours, metric, now, thresholds }: {
  device: Device | undefined; hours: number; metric: TrendMetric; now: number; thresholds: Thresholds
}) {
  const points = trendPoints(device?.samples ?? [], metric, hours, now)
  const chartRef = useRef<HTMLDivElement>(null)
  const [chartWidth, setChartWidth] = useState(780)
  const hasPoints = points.length > 0
  useEffect(() => {
    const chart = chartRef.current
    if (!chart || !hasPoints) return
    const resize = () => setChartWidth(Math.max(240, Math.round(chart.getBoundingClientRect().width)))
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(chart)
    return () => observer.disconnect()
  }, [hasPoints])
  const info = metrics[metric]
  if (!points.length) return <div className="chart-empty">No {info.label} readings in this time range.</div>
  const reference = referenceForMetric(metric, thresholds)
  const { min, max, limits, bands } = trendScale(points, metric, reference)
  const start = now - hours * 3_600_000
  const plotWidth = chartWidth - 60
  const x = (time: number) => 48 + (time - start) / (now - start) * plotWidth
  const y = (value: number) => 172 - (value - min) / (max - min) * 144
  const maxGapHours = hours <= 6 ? 1.5 : hours <= 24 ? 3 : 12
  const segments = trendSegments(points, maxGapHours * 3_600_000)
  const axisLabel = (time: number) => new Date(time).toLocaleString([], hours <= 6
    ? { hour: 'numeric', minute: '2-digit' }
    : { month: 'short', day: 'numeric', ...(hours <= 24 ? { hour: 'numeric', minute: '2-digit' } : {}) })
  const latest = points[points.length - 1]
  const referenceLabel = limits.map(limit => `${limit.label}: ${limit.value} ${info.unit}`).join('; ')
  const thresholdSource = metricHelp[metric].thresholdSource
  return <div className="chart-wrap" ref={chartRef}>
    <svg viewBox={`0 0 ${chartWidth} 200`} role="img" aria-label={`${info.label} trend for ${device?.room} over ${hours} hours, ${points.length} readings, latest ${formatReading(latest.value, metric)}. ${referenceLabel || 'No thresholds configured.'}${limits.length ? '. Light red marks values outside the configured thresholds.' : ''}`}>
      {bands.map((band, index) => <rect key={index} className="chart-reference-band" x="48" y={y(band.max)} width={plotWidth} height={y(band.min) - y(band.max)} fill="#fce8e6"/>)}
      {[0, 1, 2, 3].map(i => <g key={i}><line x1="48" x2={chartWidth - 12} y1={28 + i * 48} y2={28 + i * 48} stroke="#e9eee9" strokeDasharray="3 5"/><text x="0" y={32 + i * 48} fill="#526b5c" fontSize="11">{(max - i * (max - min) / 3).toFixed(info.decimals)}</text></g>)}
      {limits.map(limit => <g key={limit.label} className="chart-reference-limit">
        <line x1="48" x2={chartWidth - 12} y1={y(limit.value)} y2={y(limit.value)} stroke="#b65b55" strokeDasharray="6 4"/>
        <text x={chartWidth - 18} y={y(limit.value) - 5} textAnchor="end" fill="#843d37" fontSize="12" fontWeight="600" paintOrder="stroke" stroke="#fff" strokeWidth="3" strokeLinejoin="round">{limit.label.startsWith('Minimum') ? 'Min' : 'Max'} {limit.value} {info.unit}</text>
      </g>)}
      {segments.map((segment, index) => segment.length === 1
        ? <circle key={index} cx={x(segment[0].time)} cy={y(segment[0].value)} r="4" fill="#358c6b"/>
        : <polyline key={index} points={segment.map(point => `${x(point.time)},${y(point.value)}`).join(' ')} fill="none" stroke="#358c6b" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round"/>)}
      <circle cx={x(latest.time)} cy={y(latest.value)} r="5" fill="#358c6b" stroke="white" strokeWidth="3"/>
    </svg>
    <div className="chart-times"><span>{axisLabel(start)}</span><span>{axisLabel(start + hours * 1_800_000)}</span><span>{axisLabel(now)}</span></div>
    {limits.length > 0 && <p className="chart-reference-legend">
      <span>{referenceLabel}{metric === 'temperature_c' ? ' (personal comfort setting)' : ''}</span>
      {thresholdSource && <a href={thresholdSource} target="_blank" rel="noopener noreferrer" aria-label={`${info.label} default threshold guidance (opens in a new tab)`}>Default guidance{metric === 'pm2_5_ug_m3' ? ' (24h average)' : ''}</a>}
    </p>}
    <p className="trend-caption">Showing available readings; gaps over {maxGapHours} hours are not connected. Times are local.</p>
    <details className="trend-data"><summary>View readings as a table {points.length > 100 && '(latest 100)'}</summary><div className="trend-table-wrap"><table><thead><tr><th scope="col">Time</th><th scope="col">{info.label}{info.unit && ` (${info.unit})`}</th></tr></thead><tbody>{points.slice(-100).reverse().map((point, index) => <tr key={`${point.time}-${index}`}><td>{new Date(point.time).toLocaleString()}</td><td>{point.value.toFixed(info.decimals)}</td></tr>)}</tbody></table></div></details>
  </div>
}

export function MetricHelp({ metric }: { metric: TrendMetric }) {
  const help = metricHelp[metric]
  return <details className="metric-help">
    <summary><CircleHelp size={16}/><span>About {metrics[metric].label}</span></summary>
    <div className="metric-help-content"><p>{help.definition}</p><p>{help.guidance}</p>
      <ul>{help.sources.map(source => <li key={source.url}><a href={source.url} target="_blank" rel="noopener noreferrer">{source.label} <span className="sr-only">(opens in a new tab)</span></a></li>)}</ul>
    </div>
  </details>
}

export function DeviceCard({ device, metric, thresholds, now, selected, onSelect }: {
  device: Device; metric: OverviewMetric; thresholds: Thresholds; now: number; selected: boolean; onSelect: () => void
}) {
  const r = device.latest?.readings
  const status = statusFor(device, thresholds, now)
  const metricStatus = metric === 'all' ? status : metricStatusFor(device, metric, thresholds, now)
  const info = metric === 'all' ? undefined : metrics[metric]
  const reference = metric === 'all' ? undefined : referenceForMetric(metric, thresholds)
  const value = metric === 'all' || metricStatus === 'stale' ? undefined : r?.[metric]
  const comparison = info && reference !== undefined ? referenceComparison(value, reference, info.unit) : undefined
  const secondary = metric === 'all' ? metricKeys : (['co2_ppm', 'pm2_5_ug_m3', 'temperature_c', 'relative_humidity_pct'] as const).filter(key => key !== metric)
  return <button className={`device-card ${selected ? 'selected' : ''}`} onClick={onSelect} aria-pressed={selected}>
    <span className="device-top"><span className="room-icon"><Home size={18}/></span><span className={`status ${status.replaceAll(' ', '-')}`}><span/> Overall: {status}</span></span>
    <strong>{device.room}</strong><span className="device-id">{device.id}</span>
    {info ? <><span className="device-co2">{formatNumber(value, info.decimals)}{info.unit && <> <small>{info.unit}</small></>}</span><span className="device-label">{info.label} · {metricStatus}</span></> : <span className="device-label">All readings</span>}
    {comparison && <span className="reference-note">{comparison}</span>}
    <span className="device-secondary">{secondary.map(key => {
      const severity = metric === 'all' ? metricSeverityFor(device, key, thresholds, now) : undefined
      return <span key={key} className={severity ? `severity-${severity}` : undefined} title={severity ? `${metrics[key].label}: ${metricSeverityLabels[severity]}` : undefined}><span>{metrics[key].label}</span><strong>{formatNumber(status === 'stale' ? undefined : r?.[key], metrics[key].decimals)}{metrics[key].unit && <> <small>{metrics[key].unit}</small></>}</strong>{severity && <span className="sr-only">{metricSeverityLabels[severity]}</span>}</span>
    })}</span>
    <span className="device-open">View all readings <ArrowRight size={14}/></span>
  </button>
}

function ThresholdField({ label, value, onSave }: { label: string; value: number; onSave: (value: number) => void }) {
  const [draft, setDraft] = useState(String(value))
  return <label className="field"><span>{label}</span><input type="number" min="1" step="any" value={draft} onChange={event => setDraft(event.target.value)} onBlur={() => {
    const number = Number(draft)
    if (draft.trim() && Number.isFinite(number) && number > 0) { onSave(number); setDraft(String(number)) } else setDraft(String(value))
  }}/></label>
}

function RangeFields({ label, range, humidity = false, onSave }: {
  label: string; range: ReferenceRange; humidity?: boolean; onSave: (range: ReferenceRange) => void
}) {
  const [minimum, setMinimum] = useState(String(range.min))
  const [maximum, setMaximum] = useState(String(range.max))
  const [error, setError] = useState('')
  return <form className="range-settings" onSubmit={event => {
    event.preventDefault()
    const next = { min: Number(minimum), max: Number(maximum) }
    if (!minimum.trim() || !maximum.trim() || !validRange(next, humidity)) {
      setError(`Enter a minimum below the maximum${humidity ? ', both between 0 and 100%' : ''}.`)
      return
    }
    onSave(next)
    setError('')
  }}>
    <fieldset><legend>{label}</legend>
      <label className="field"><span>Minimum</span><input type="number" step="any" required min={humidity ? 0 : undefined} max={humidity ? 100 : undefined} value={minimum} onChange={event => setMinimum(event.target.value)} aria-invalid={!!error}/></label>
      <label className="field"><span>Maximum</span><input type="number" step="any" required min={humidity ? 0 : undefined} max={humidity ? 100 : undefined} value={maximum} onChange={event => setMaximum(event.target.value)} aria-invalid={!!error}/></label>
    </fieldset>
    {error && <p className="error" role="alert">{error}</p>}
    <button className="secondary-button" type="submit">Save {label.toLowerCase()}</button>
    <p className="reference-note" role="status">Saved range: {range.min}–{range.max} {humidity ? '%' : '°C'}</p>
  </form>
}

export function ApartmentMap({ devices, selectedId, thresholds, metric, now, onSelect, layout = defaultLayout }: {
  devices: Device[]; selectedId: string; thresholds: Thresholds; metric: OverviewMetric; now: number; onSelect: (id: string) => void; layout?: DashboardLayout
}) {
  const allMetrics = metric === 'all'
  const info = allMetrics ? undefined : metrics[metric]
  const displayBox = <T extends { y: number; allY: number; height: number; allHeight: number }>(box: T) =>
    ({ ...box, y: allMetrics ? box.allY : box.y, height: allMetrics ? box.allHeight : box.height })
  const tiles = layout.tiles.map(displayBox)
  return <section className="panel map-panel" aria-labelledby="map-title">
    <div className="panel-heading"><div><div className="eyebrow">YOUR SPACE, SIMPLIFIED</div><h2 id="map-title">Apartment air map · {info?.label ?? 'All readings'}</h2><p>{info ? `Colors compare ${info.label} only with its configured thresholds, not an air quality index.` : 'Colors reflect enabled alerts across available metrics, not an overall safety assessment.'}</p></div><Home size={19}/></div>
    {allMetrics && <p className="trend-caption" id="map-scroll-hint">All nine readings in each room. Scroll the map sideways on small screens.</p>}
    <div className={allMetrics ? 'map-scroll' : undefined} role={allMetrics ? 'region' : undefined} tabIndex={allMetrics ? 0 : undefined} aria-label={allMetrics ? 'Scrollable map with all room readings' : undefined} aria-describedby={allMetrics ? 'map-scroll-hint' : undefined}>
    <svg className={`floor-map${allMetrics ? ' all-metrics' : ''}`} viewBox={`0 0 760 ${allMetrics ? 600 : 480}`} role="group" aria-label="Simplified apartment map; select a room to view its readings">
      {layout.unmonitored.map(displayBox).map(box => <g key={box.label}>
        <rect x={box.x} y={box.y} width={box.width} height={box.height} rx="8" className="map-unmonitored"/>
        <text x={box.x + box.width / 2} y={box.y + box.height / 2 + 4} className="map-neutral-label">{box.label}</text>
      </g>)}
      {tiles.map(tile => {
        const device = devices.find(item => item.id === tile.id)
        if (!device) return null
        const status = metric === 'all' ? statusFor(device, thresholds, now) : metricStatusFor(device, metric, thresholds, now)
        const centerX = tile.x + tile.width / 2
        const centerY = tile.y + tile.height / 2
        const value = metric === 'all' ? undefined : device.latest?.readings[metric]
        const valueLabel = metric === 'all' || status === 'stale' || value === undefined ? '' : formatReading(value, metric)
        const readings = allMetrics ? metricKeys.map(key => {
          const reading = status === 'stale' ? undefined : device.latest?.readings[key]
          return { key, label: metrics[key].label, value: reading === undefined ? '—' : formatReading(reading, key), severity: metricSeverityFor(device, key, thresholds, now) }
        }) : []
        const description = allMetrics ? `${status}. ${readings.map(reading => `${reading.label}: ${reading.value}, ${metricSeverityLabels[reading.severity]}`).join('; ')}` : `${info?.label}, ${status}${valueLabel ? `, ${valueLabel}` : ''}`
        const colorStatus = status === 'not assessed' ? 'no threshold' : status
        const words = device.room.split(/\s+/)
        const firstLine = words[0].length > 12 ? `${words[0].slice(0, 11)}…` : words[0]
        const rest = words.slice(1).join(' ')
        const secondLine = rest.length > 12 ? `${rest.slice(0, 11)}…` : rest
        return <g key={tile.id} role="button" tabIndex={0} aria-label={`${device.room}: ${description}. View readings`} aria-pressed={selectedId === tile.id} onClick={() => onSelect(tile.id)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect(tile.id) } }} className={`map-room ${colorStatus.replaceAll(' ', '-')} ${selectedId === tile.id ? 'selected' : ''}`}>
          <rect x={tile.x} y={tile.y} width={tile.width} height={tile.height} rx="8"/>
          <text x={centerX} y={allMetrics ? tile.y + 22 : centerY - 28} className="map-room-name">{firstLine}</text>
          {secondLine && <text x={centerX} y={allMetrics ? tile.y + 40 : centerY - 4} className="map-room-name">{secondLine}</text>}
          {allMetrics ? readings.map((reading, index) => <g className={`map-reading severity-${reading.severity}`} key={reading.key}>
            <title>{`${reading.label}: ${metricSeverityLabels[reading.severity]}`}</title>
            <text x={tile.x + 12} y={tile.y + 65 + index * 17} className="map-metric-label">{reading.label}</text>
            <text x={tile.x + tile.width - 12} y={tile.y + 65 + index * 17} className="map-metric-value">{reading.value}</text>
          </g>) : <text x={centerX} y={centerY + 20} className="map-room-value">{valueLabel}</text>}
          {status !== 'no threshold' && status !== 'not assessed' && <text x={centerX} y={allMetrics ? tile.y + tile.height - 12 : centerY + 43} className="map-room-status">{status}</text>}
        </g>
      })}
    </svg>
    </div>
    <div className="map-legend"><span><i className="normal"/>Within thresholds</span><span><i className="attention"/>Attention</span><span><i className="unknown"/>Stale / no reading</span><span><i className="no-threshold"/>No thresholds set</span><span><i className="unmonitored"/>Not monitored</span></div>
    {allMetrics && <details className="metric-help severity-help"><summary>Reading colors</summary>
      <div className="severity-legend">{(['normal', 'warning', 'high', 'neutral'] as const).map(severity => <span className={`severity-${severity}`} key={severity}>{metricSeverityLabels[severity]}</span>)}</div>
      <p className="trend-caption">Green: within thresholds. Amber: at the alert threshold or slightly outside it. Red: at least {farOutsideFraction * 100}% above a scalar threshold, or outside a range by at least {farOutsideFraction * 100}% of its width (for 40–60% humidity, at or below 35% or at or above 65%). Gray: unassessed, stale or missing. These are display cues, not medical severity levels; alert rules are unchanged.</p>
    </details>}
  </section>
}

export function RoomSnapshot({ device, thresholds, now }: { device: Device | undefined; thresholds: Thresholds; now: number }) {
  const status = device ? statusFor(device, thresholds, now) : 'no data'
  const readings = device?.latest?.readings
  const fresh = status !== 'stale' && status !== 'no data'
  return <section className="panel snapshot-panel" aria-labelledby="snapshot-title">
    <div className="panel-heading"><div><div className="eyebrow">RIGHT NOW</div><h2 id="snapshot-title">Room snapshot</h2><p>{device?.room} · Overall: {status}</p></div><Activity size={19}/></div>
    <div className="metrics">{metricKeys.map(key => {
      const info = metrics[key]
      const { icon: Icon, color } = metricPresentation[key]
      const reference = referenceForMetric(key, thresholds)
      const comparison = fresh && reference !== undefined ? referenceComparison(readings?.[key], reference, info.unit) : undefined
      return <div key={key}><a className="snapshot-metric" href={`#trend-${key}`}><span className={`metric-icon ${color}`}><Icon size={18}/></span><span>{info.label}<small>{status === 'stale' ? 'Last available reading · stale' : readings?.[key] === undefined ? 'No reading' : 'Latest reading'}</small>{comparison && <small className="metric-reference">{comparison}</small>}</span><strong>{formatNumber(readings?.[key], info.decimals)}{info.unit && <small> {info.unit}</small>}</strong><span className="sr-only">View {info.label} trend</span></a></div>
    })}</div>
    <div className="snapshot-footer"><Clock3 size={15}/> Last reading {timeLabel(device?.latest?.capturedAt)} {device?.latest && `· ${new Date(device.latest.capturedAt).toLocaleDateString()}`}</div>
  </section>
}

export function RoomTrends({ device, thresholds, hours, now, onHoursChange }: {
  device: Device | undefined; thresholds: Thresholds; hours: number; now: number; onHoursChange: (hours: number) => void
}) {
  return <section className="panel trend-panel" aria-labelledby="trends-title">
    <div className="panel-heading"><div><div className="eyebrow">A CLOSER LOOK</div><h2 id="trends-title">Room trends</h2><p>{device?.room} · {device?.id}</p></div></div>
    <div className="trend-controls"><label>Time range for all charts <span className="range-select"><select value={hours} onChange={event => onHoursChange(Number(event.target.value))}><option value={6}>Last 6 hours</option><option value={24}>Last 24 hours</option><option value={168}>Last 7 days</option></select><ChevronDown size={14}/></span></label></div>
    <p className="trend-caption">All {metricKeys.length} metrics for this room, on the same time range. Scroll to compare.</p>
    {mode === 'api' && <p className="trend-caption">Older API history may contain five-minute averages, not individual samples.</p>}
    <details className="particle-guidance">
      <summary>Particles, allergies &amp; sensitive airways</summary>
      <p>{particleGuidance.relevance}</p><p>{particleGuidance.limitations}</p><p>{particleGuidance.interpretation}</p>
      <ul>{particleGuidance.sources.map(source => <li key={source.url}><a href={source.url} target="_blank" rel="noopener noreferrer">{source.label}<span className="sr-only"> (opens in a new tab)</span></a></li>)}</ul>
    </details>
    <div className="trend-stack">{metricKeys.map(key => {
      const info = metrics[key]
      const latest = trendPoints(device?.samples ?? [], key, hours, now).at(-1)
      const reference = referenceForMetric(key, thresholds)
      const comparison = reference === undefined ? undefined : referenceComparison(latest?.value, reference, info.unit)
      return <section className="metric-trend" key={key} aria-labelledby={`trend-${key}`}>
        <div className="metric-heading"><h3 id={`trend-${key}`} tabIndex={-1}>{info.label}</h3><MetricHelp metric={key}/></div>
        <p className="metric-explanation">{metricHelp[key].summary}</p>
        <div className="chart-summary"><strong>{formatNumber(latest?.value, info.decimals)}</strong><span>{info.unit}<small>{latest ? `Latest in range · ${new Date(latest.time).toLocaleString()}` : 'No reading in range'}</small></span></div>
        {comparison && <p className="reference-note">Latest in range: {comparison}</p>}
        {reference === undefined && <p className="reference-note">No thresholds configured for this metric.</p>}
        <Trend device={device} hours={hours} metric={key} now={now} thresholds={thresholds}/>
      </section>
    })}</div>
  </section>
}

export default function App() {
  const search = typeof location === 'undefined' ? '' : location.search
  const [roomOverrides, setRooms] = useState(storedRooms)
  const [layout, setLayout] = useState<DashboardLayout>()
  const [layoutError, setLayoutError] = useState('')
  const rooms = useMemo(() => ({ ...defaultRooms, ...layout?.roomNames, ...roomOverrides }), [layout, roomOverrides])
  const [thresholds, setThresholds] = useState(storedThresholds)
  const [samples, setSamples] = useState<DeviceSample[]>(() => mode === 'demo' ? demoSamples() : [])
  const [page, setPage] = useState<Page>(() => notificationRoom(search) ? 'rooms'
    : new URLSearchParams(search).get('settings') === 'notifications' ? 'settings' : 'overview')
  const [selectedId, setSelectedId] = useState(() => notificationRoom(search) ?? 'airq-sensor-00')
  const [hours, setHours] = useState(24)
  const [metric, setMetric] = useState<OverviewMetric>('co2_ppm')
  const [now, setNow] = useState(Date.now())
  const [auth, setAuth] = useState<PublicClientApplication | null>(null)
  const [signedIn, setSignedIn] = useState(false)
  const [authorized, setAuthorized] = useState(false)
  const [loading, setLoading] = useState(mode === 'api')
  const [error, setError] = useState('')
  const notificationToken = useCallback(() => auth ? accessToken(auth, scopes) : Promise.resolve(null), [auth])

  useEffect(() => {
    if (mode !== 'api' || !clientId || !scopes.length) { setLoading(false); return }
    let active = true
    const instance = createAuth(clientId)
    instance.initialize().then(() => instance.handleRedirectPromise()).then(result => {
      if (!active) return
      if (result?.account) instance.setActiveAccount(result.account)
      setAuth(instance)
      setSignedIn(!!(instance.getActiveAccount() ?? instance.getAllAccounts()[0]))
      setLoading(false)
    }).catch(err => { if (active) { setError(`Sign-in initialization failed: ${err instanceof Error ? err.message : String(err)}`); setLoading(false) } })
    return () => { active = false }
  }, [])

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const refreshedAt = Date.now()
    setNow(refreshedAt)
    if (mode === 'demo') { setSamples(demoSamples(refreshedAt)); setError(''); return }
    if (!auth || !signedIn) return
    try {
      const token = await accessToken(auth, scopes)
      if (!token) return
      const result = await fetchSamples(apiUrl, token, signal)
      if (!signal?.aborted) { setSamples(result); setNow(Date.now()); setError(''); setAuthorized(true) }
    } catch (err) {
      if (!signal?.aborted) {
        setAuthorized(false)
        setSamples([])
        setError(`Could not load telemetry: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }, [auth, signedIn])

  useEffect(() => {
    const controller = new AbortController()
    void refresh(controller.signal)
    const timer = window.setInterval(() => void refresh(controller.signal), 60_000)
    return () => { controller.abort(); window.clearInterval(timer) }
  }, [refresh])
  useEffect(() => { localStorage.setItem('airspace.rooms', JSON.stringify(roomOverrides)) }, [roomOverrides])
  useEffect(() => { localStorage.setItem('airspace.thresholds', JSON.stringify(thresholds)) }, [thresholds])
  useEffect(() => {
    if (!authorized || !auth) return
    const controller = new AbortController()
    void accessToken(auth, scopes).then(async token => {
      if (!token || controller.signal.aborted) return
      const result = await fetchLayout(apiUrl, token, controller.signal)
      if (!controller.signal.aborted) { setLayout(result ?? undefined); setLayoutError('') }
    }).catch(() => {
      if (!controller.signal.aborted) setLayoutError('The private floor plan could not load. Showing the default map.')
    })
    return () => controller.abort()
  }, [authorized, auth])

  const devices = useMemo(() => groupDevices(samples, rooms), [samples, rooms])
  const selected = devices.find(device => device.id === selectedId) ?? devices[0]
  const alerts = useMemo(() => alertsFor(devices, thresholds, now), [devices, thresholds, now])
  const onlineCount = devices.filter(device => ['normal', 'attention', 'not assessed'].includes(statusFor(device, thresholds, now))).length
  async function signIn() {
    if (!auth) return
    try { await auth.loginRedirect({ scopes }) } catch (err) { setError(`Sign-in failed: ${err instanceof Error ? err.message : String(err)}`) }
  }
  async function signOut() {
    if (!auth) return
    try { await auth.logoutRedirect() } catch (err) { setError(`Sign-out failed: ${err instanceof Error ? err.message : String(err)}`) }
  }
  const nav = <><button className={page === 'overview' ? 'active' : ''} onClick={() => setPage('overview')}><LayoutGrid size={18}/><span>Overview</span></button><button className={page === 'rooms' ? 'active' : ''} onClick={() => setPage('rooms')}><Home size={18}/><span>Rooms</span></button><button className={page === 'settings' ? 'active' : ''} onClick={() => setPage('settings')}><Settings2 size={18}/><span>Settings</span></button></>
  if (mode !== 'demo' && (!signedIn || !authorized)) {
    const configError = !validMode ? 'Invalid data mode. Set VITE_DATA_MODE to demo or api.'
      : !clientId || !scopes.length ? 'API mode needs a Microsoft client ID and API scopes. See web/README.md.' : ''
    return <main className="welcome">
      <div className="welcome-brand"><span className="brand-mark"><Wind size={23}/></span><span>airspace<small>YOUR AIR, IN VIEW</small></span></div>
      <section className="welcome-card" aria-labelledby="welcome-title">
        <div className="welcome-icon"><Wind size={31}/></div>
        <div className="eyebrow">WELCOME TO AIRSPACE</div>
        <h1 id="welcome-title">A little more clarity<span>.</span></h1>
        <p>Understand your indoor air and see how your space changes over time.</p>
        {configError && <div className="error" role="alert">{configError}</div>}
        {error && <div className="error" role="alert">{error}</div>}
        {signedIn ? <>
          {!error && <p className="welcome-status" role="status">Checking your access…</p>}
          {error && <button className="welcome-button" onClick={() => void refresh()}>Try again <RefreshCw size={17}/></button>}
          <button className="welcome-signout" onClick={() => void signOut()}><LogOut size={16}/> Sign out</button>
        </> : <>
          <button className="welcome-button" onClick={() => void signIn()} disabled={!auth || !!configError}><LogIn size={18}/> Sign in with Microsoft</button>
          <p className="welcome-status" role="status">{loading ? 'Preparing secure sign-in…' : 'Use an authorized personal Microsoft account.'}</p>
        </>}
      </section>
      <p className="welcome-footer"><Leaf size={15}/> A little more awareness, every day.</p>
    </main>
  }

  return <div className="app-shell">
    <aside className="sidebar"><div className="brand"><span className="brand-mark"><Wind size={23}/></span><span>airspace<small>YOUR AIR, IN VIEW</small></span></div><div className="nav-caption">YOUR SPACE</div><nav aria-label="Main navigation">{nav}</nav><div className="sidebar-bottom"><div className="sidebar-tip"><Leaf size={19}/><strong>A little more clarity.</strong><p>Small insights for a more comfortable space.</p></div><div className="sidebar-foot">AIRSPACE <span>•</span> v0.1</div></div></aside>
    <main className="main">
      <header className="topbar"><div className="mobile-brand"><span className="brand-mark"><Wind size={19}/></span> airspace</div><div className="breadcrumb">Your space <span>/</span> <strong>{page === 'overview' ? 'Overview' : page === 'rooms' ? 'Rooms' : 'Settings'}</strong></div><div className="top-actions"><span className={`mode-badge ${mode === 'demo' ? 'demo' : ''}`}>{mode === 'demo' ? 'DEMO DATA' : 'API MODE'}</span><button className="icon-button" onClick={() => void refresh()} aria-label="Refresh readings"><RefreshCw size={17}/></button>{mode === 'api' && (signedIn ? <button className="account-button" onClick={() => void signOut()}><LogOut size={15}/> Sign out</button> : <button className="account-button" onClick={() => void signIn()} disabled={!auth}><LogIn size={15}/> Sign in</button>)}</div></header>
      <div className="content">
        {!validMode && <div className="error" role="alert">Invalid data mode. Set VITE_DATA_MODE to demo or api.</div>}
        {mode === 'api' && (!clientId || !scopes.length) && <div className="error" role="alert">API mode needs a Microsoft client ID and API scopes. See web/README.md.</div>}
        {error && <div className="error" role="alert">{error}</div>}
        {page === 'settings' ? <section className="settings-page"><div className="page-heading"><div><div className="eyebrow">MAKE IT YOURS</div><h1>Your settings<span>.</span></h1><p>Choose the names and alert levels that work for your space.</p></div></div>
          <div className="settings-grid"><div className="panel settings-panel"><div className="section-title"><div><h2>Room names</h2><p>Saved on this browser only.</p></div><Home size={19}/></div>{devices.map(device => <label className="field" key={device.id}><span>{device.id}</span><input value={rooms[device.id] ?? device.id} maxLength={60} onChange={event => setRooms(previous => ({ ...previous, [device.id]: event.target.value }))} onBlur={event => { if (!event.target.value.trim()) setRooms(previous => ({ ...previous, [device.id]: device.id })) }}/></label>)}</div>
          <div className="panel settings-panel"><div className="section-title"><div><h2>Alert settings</h2><p>Thresholds control alerts and shading, not sensor calibration. Saved on this browser only.</p></div><Settings2 size={19}/></div>{([{ key: 'co2', label: 'CO₂ alert threshold (ppm)' }, { key: 'pm25', label: 'PM2.5 alert threshold (µg/m³)' }, { key: 'staleMinutes', label: 'Mark stale after (minutes)' }] as const).map(field => <ThresholdField key={field.key} label={field.label} value={thresholds[field.key]} onSave={value => setThresholds(previous => ({ ...previous, [field.key]: value }))}/>)}
            <p className="reference-note">CO₂ readings are the measured concentration in ppm. The threshold is not subtracted from readings; it only determines when to highlight them. These are informational cues, not medical guidance.</p>
            <RangeFields label="Humidity range" humidity range={{ min: thresholds.humidityMin, max: thresholds.humidityMax }} onSave={range => setThresholds(previous => ({ ...previous, humidityMin: range.min, humidityMax: range.max }))}/>
            <p className="reference-note">Germany, including Munich: the general default remains 40–60% RH. For winter, consider setting 40–50% above, especially with cold exterior walls or poor insulation. <a href="https://www.verbraucherzentrale.de/wissen/energie/strom-sparen/heizen-und-lueften-so-gehts-richtig-10426" target="_blank" rel="noreferrer">Verbraucherzentrale explains the winter risk above 50%</a>; <a href="https://www.umweltbundesamt.de/umwelttipps-fuer-den-alltag/richtig-heizen-spart-geld-schuetzt-die-umwelt" target="_blank" rel="noreferrer">UBA advises below 50% in older homes</a>. Cold surfaces can still be damp within these ranges. There is no automatic seasonal change; saved settings are kept. This is not a mould-risk guarantee.</p>
            <label className="temperature-toggle"><input type="checkbox" checked={thresholds.temperatureEnabled} onChange={event => setThresholds(previous => ({ ...previous, temperatureEnabled: event.target.checked }))}/> Enable a personal temperature comfort range</label>
            {thresholds.temperatureEnabled && <RangeFields label="Temperature range" range={{ min: thresholds.temperatureMin, max: thresholds.temperatureMax }} onSave={range => setThresholds(previous => ({ ...previous, temperatureMin: range.min, temperatureMax: range.max }))}/>}
            <p className="reference-note">No recommended temperature limits are assigned by this app. An optional personal comfort range starts at 18–26 °C and is not medical or safety guidance.</p>
          </div>
          <Notifications apiUrl={apiUrl} rooms={devices} getToken={mode === 'api' ? notificationToken : undefined}/></div>
        </section> : <>
          <div className="page-heading"><div><div className="eyebrow"><span/> {page === 'overview' ? 'A BREATH OF FRESH AIR' : 'YOUR CONNECTED SPACES'}</div><h1>{page === 'overview' ? 'Your air, at a glance' : 'Room by room'}<span>.</span></h1><p>{page === 'overview' ? 'A little insight into the spaces you spend time in.' : 'Select a room to explore its latest readings and history.'}</p></div><div className="date-chip"><CloudSun size={18}/><span>{new Date(now).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}</span></div></div>
          {mode === 'demo' && <div className="demo-banner"><CircleHelp size={17}/><span><strong>You're exploring a demo.</strong> These readings are simulated, not live sensor data.</span></div>}
          {alerts.length > 0 ? <section className="alert-list" aria-label="Air quality alerts">{alerts.map(alert => <div className="alert-banner" key={`${alert.deviceId}:${alert.message}`}><div className="alert-symbol"><Wind size={20}/></div><div className="alert-copy"><div className="alert-kicker">A LITTLE HEADS UP</div><strong>{alert.message}</strong><p>{alert.room} · {alert.detail}</p></div><button onClick={() => { setSelectedId(alert.deviceId); setPage('rooms') }} aria-label={`View ${alert.room}`}><ArrowRight size={19}/></button></div>)}</section> : <section className="calm-banner"><Check size={18}/><span>{onlineCount ? 'No alerts in your current readings.' : 'No current readings yet.'}</span></section>}
          <div className="overview-controls"><label>Map &amp; room card metric <span className="range-select"><select value={metric} onChange={event => setMetric(event.target.value as OverviewMetric)}><option value="all">All</option>{metricKeys.map(key => <option value={key} key={key}>{metrics[key].label}</option>)}</select><ChevronDown size={14}/></span></label><p>Change the map and room cards together. Choose All to see every reading, or focus on a single metric.</p></div>
          <div className="overview-help">{metric === 'all' ? <p className="metric-explanation">All available measurements are shown with their own units. Missing or stale measurements are not filled in. Room colors consider only metrics with enabled thresholds.</p> : <><p className="metric-explanation">{metricHelp[metric].summary}</p><MetricHelp metric={metric}/></>}</div>
          {layoutError && <p className="notice" role="status">{layoutError}</p>}
          <ApartmentMap devices={devices} selectedId={selected?.id ?? ''} thresholds={thresholds} metric={metric} now={now} onSelect={setSelectedId} layout={layout}/>
          <div className="section-heading"><div><div className="eyebrow">YOUR SPACES</div><h2>Rooms <span className="count">{devices.length}</span></h2></div><span className="live-label"><span/> {onlineCount} current · {devices.length - onlineCount} stale / no readings</span></div>
          <div className="devices">{devices.map(device => <DeviceCard key={device.id} device={device} thresholds={thresholds} metric={metric} now={now} selected={selected?.id === device.id} onSelect={() => setSelectedId(device.id)}/>)}</div>
          <div className="detail-stack">
            <RoomSnapshot device={selected} thresholds={thresholds} now={now}/>
            <RoomTrends device={selected} thresholds={thresholds} hours={hours} now={now} onHoursChange={setHours}/>
          </div>
          <div className="footnote"><Leaf size={15}/> Made for a little more awareness, every day. <span>Readings are informational, not medical advice.</span></div>
        </>}
      </div>
    </main>
    <nav className="mobile-nav" aria-label="Mobile navigation">{nav}</nav>
  </div>
}
