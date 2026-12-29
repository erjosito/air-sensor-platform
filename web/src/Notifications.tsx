import { useCallback, useEffect, useState } from 'react'
import { Bell } from 'lucide-react'
import { telemetryApiUrl } from './data'
import type { Device } from './types'

type Phone = {
  registration: ServiceWorkerRegistration
  applicationServerKey: Uint8Array<ArrayBuffer>
  subscription: PushSubscription | null
}
type Action = 'status' | 'save' | 'disable' | 'test'

export function notificationRoom(search: string): string | null {
  const room = new URLSearchParams(search).get('room')
  return room && /^airq-sensor-0[0-3]$/.test(room) ? room : null
}

export function Notifications({ apiUrl, rooms, getToken }: {
  apiUrl: string
  rooms: Device[]
  getToken?: () => Promise<string | null>
}) {
  const [phone, setPhone] = useState<Phone>()
  const [savedRoom, setSavedRoom] = useState<string | null>(null)
  const [room, setRoom] = useState('all')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const supported = typeof window !== 'undefined' && 'serviceWorker' in window.navigator
    && 'PushManager' in window && 'Notification' in window

  const request = useCallback(async (body?: object, signal?: AbortSignal) => {
    const token = await getToken?.()
    if (!token) throw new Error('Sign in to manage notifications.')
    const response = await fetch(new URL('notifications', telemetryApiUrl(apiUrl, window.location.origin)), {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal,
    })
    if (!response.ok) {
      const detail = response.headers.get('content-type')?.includes('application/json')
        ? (await response.json()).error : null
      throw new Error(typeof detail === 'string' ? detail : `Notification request failed (${response.status}).`)
    }
    return response
  }, [apiUrl, getToken])

  useEffect(() => {
    if (!getToken || !supported) return
    const controller = new AbortController()
    void (async () => {
      try {
        const registration = await navigator.serviceWorker.getRegistration()
        if (!registration?.active) throw new Error('Reload the dashboard to finish setting up its service worker.')
        const { publicKey } = await (await request(undefined, controller.signal)).json()
        if (typeof publicKey !== 'string' || !/^[A-Za-z0-9_-]{87}$/.test(publicKey)) {
          throw new Error('The notification server returned an invalid public key.')
        }
        const key = Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/') + '='), c => c.charCodeAt(0))
        const subscription = await registration.pushManager.getSubscription()
        const status = subscription
          ? await (await request({ action: 'status', endpoint: subscription.endpoint }, controller.signal)).json()
          : { room: null }
        if (!controller.signal.aborted) {
          setPhone({ registration, applicationServerKey: key, subscription })
          setSavedRoom(status.room)
          setRoom(status.room ?? 'all')
        }
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : String(err))
      }
    })()
    return () => controller.abort()
  }, [getToken, request, supported])

  async function change(action: Exclude<Action, 'status'>) {
    if (!phone) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      let subscription = phone.subscription
      if (!subscription && action === 'save') {
        // Safari requires subscribe() to start directly from the button gesture.
        subscription = await phone.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: phone.applicationServerKey,
        })
        setPhone({ ...phone, subscription })
      }
      if (!subscription) throw new Error('Enable notifications on this phone first.')
      await request({
        action,
        endpoint: subscription.endpoint,
        ...(action === 'save' ? { keys: subscription.toJSON().keys, room } : {}),
      })
      if (action === 'save') {
        setSavedRoom(room)
        setMessage('Notification preference saved for this phone.')
      } else if (action === 'disable') {
        setSavedRoom(null)
        await subscription.unsubscribe()
        setPhone({ ...phone, subscription: null })
        setMessage('Notifications disabled on this phone.')
      } else {
        setMessage('Test accepted by the push service. Check your notifications.')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return <div className="panel settings-panel notification-panel">
    <div className="section-title"><div><h2>Notifications</h2><p>Get ventilation reminders even when Airspace is closed.</p></div><Bell size={19}/></div>
    <p className="reference-note"><a href="/notification-setup.html">Notification setup guide: iOS and Android</a></p>
    {!getToken ? <p>Notifications are unavailable in demo mode.</p> : !supported ? <p>Background notifications are not available here. On iPhone, open Airspace from its Home Screen icon.</p> : <>
      <p className="reference-note">Phone alerts use three recent CO₂ readings at or above 1,000 ppm. The dashboard thresholds above are separate.</p>
      <label className="field"><span>Send alerts for</span><select value={room} disabled={busy || !phone} onChange={event => setRoom(event.target.value)}>
        <option value="all">All rooms</option>
        {rooms.map(device => <option key={device.id} value={device.id}>{device.room}</option>)}
      </select></label>
      <div className="notification-actions">
        <button type="button" className="secondary-button" onClick={() => void change('save')} disabled={busy || !phone || savedRoom === room}>
          {savedRoom ? 'Save room preference' : 'Enable notifications'}
        </button>
        {savedRoom && <>
          <button type="button" className="secondary-button" onClick={() => void change('test')} disabled={busy}>Send test notification</button>
          <button type="button" className="secondary-button" onClick={() => void change('disable')} disabled={busy}>Disable on this phone</button>
        </>}
      </div>
    </>}
    {message && <p role="status">{message}</p>}
    {error && <p role="alert">{error}</p>}
  </div>
}
