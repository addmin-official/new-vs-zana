/* Firebase Cloud Messaging background handler for ZANA.
 * Kept in a dedicated scope so it does not replace the PWA offline worker.
 */
importScripts("https://www.gstatic.com/firebasejs/12.16.0/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/12.16.0/firebase-messaging-compat.js");

firebase.initializeApp({
  apiKey: "AIzaSyDHR1wy42EGBH37K6w6yAUC9OEO6hX8ons",
  authDomain: "gen-lang-client-0009572581.firebaseapp.com",
  projectId: "gen-lang-client-0009572581",
  storageBucket: "gen-lang-client-0009572581.firebasestorage.app",
  messagingSenderId: "958839183835",
  appId: "1:958839183835:web:80cec81bbb0227f7b82ffe",
});

const messaging = firebase.messaging();

messaging.onBackgroundMessage((payload) => {
  const title = payload.data?.title || payload.notification?.title || "زانا";
  const options = {
    body: payload.data?.body || payload.notification?.body || "ئاگادارییەکی نوێت هەیە.",
    icon: "/icons/icon-192x192.png",
    badge: "/icons/icon-192x192.png",
    tag: payload.data?.tag || "zana-notification",
    data: { url: payload.data?.url || payload.fcmOptions?.link || "/" },
    renotify: false,
  };
  return self.registration.showNotification(title, options);
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || "/", self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if ("focus" in client) {
        await client.focus();
        if ("navigate" in client) await client.navigate(target);
        return;
      }
    }
    await clients.openWindow(target);
  })());
});
