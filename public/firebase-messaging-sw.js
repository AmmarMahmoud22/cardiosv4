/* eslint-disable no-undef */
/**
 * Cardios background push notifications.
 *
 * Firebase registers this file automatically at the scope
 * /firebase-cloud-messaging-push-scope, so it never fights with the app's own
 * PWA service worker. Messages are data-only, which means this worker draws the
 * notification itself and controls the text and the click target.
 */
importScripts('https://www.gstatic.com/firebasejs/10.12.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.0/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: 'AIzaSyDN6O3d2vtzrNopy7o3NGrzVnrRPxIUcIY',
  authDomain: 'gen-lang-client-0121287303.firebaseapp.com',
  projectId: 'gen-lang-client-0121287303',
  storageBucket: 'gen-lang-client-0121287303.firebasestorage.app',
  messagingSenderId: '17049287704',
  appId: '1:17049287704:web:05f83b66a645682311176d'
});

const messaging = firebase.messaging();

messaging.onBackgroundMessage((payload) => {
  const data = (payload && payload.data) || {};
  const title = data.title || 'Cardios';
  const options = {
    body: data.body || '',
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag: data.kind ? 'cardios-' + data.kind : 'cardios',
    data: { url: data.url || '/' }
  };
  self.registration.showNotification(title, options);
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) {
        if (client.url.indexOf(self.location.origin) === 0) {
          await client.focus();
          if ('navigate' in client) {
            await client.navigate(target).catch(() => {});
          }
          return;
        }
      }
      await self.clients.openWindow(target);
    })()
  );
});
