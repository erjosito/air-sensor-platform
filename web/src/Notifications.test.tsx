import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Notifications, notificationRoom } from './Notifications'

describe('notification navigation', () => {
  it('opens only a known room from a push notification', () => {
    expect(notificationRoom('?room=airq-sensor-02')).toBe('airq-sensor-02')
    expect(notificationRoom('?room=all')).toBeNull()
    expect(notificationRoom('?room=https://example.com')).toBeNull()
  })

  it('keeps the setup guide available without enabling push in demo', () => {
    const markup = renderToStaticMarkup(<Notifications apiUrl="/api/telemetry" rooms={[]}/>)
    expect(markup).toContain('href="/notification-setup.html"')
    expect(markup).toContain('unavailable in demo mode')
    expect(markup).not.toContain('Enable notifications')
  })
})
