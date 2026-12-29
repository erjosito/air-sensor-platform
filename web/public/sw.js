self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('push', event => {
  const payload = event.data?.json() ?? {}
  event.waitUntil(self.registration.showNotification(payload.title ?? 'Airspace', {
    body: payload.body ?? 'Open Airspace to check your readings.',
    icon: '/icon-192.png',
    tag: payload.tag,
    data: { room: payload.room },
  }))
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  const target = new URL('/', self.location.origin)
  const room = event.notification.data?.room
  if (typeof room === 'string' && /^airq-sensor-0[0-3]$/.test(room)) {
    target.searchParams.set('room', room)
  } else {
    target.searchParams.set('settings', 'notifications')
  }
  event.waitUntil(self.clients.openWindow(target.href))
})
