/* LINEAGE W Botam FCM Service Worker */
importScripts("https://www.gstatic.com/firebasejs/11.10.0/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/11.10.0/firebase-messaging-compat.js");
firebase.initializeApp({
  apiKey: "AIzaSyAv9lAmiBhEVt_RMvAgKdtMrXPyFKJOusI",
  authDomain: "lineagew-boss-timer-seoul.firebaseapp.com",
  projectId: "lineagew-boss-timer-seoul",
  storageBucket: "lineagew-boss-timer-seoul.firebasestorage.app",
  messagingSenderId: "545909686474",
  appId: "1:545909686474:web:326a640c32149a32d37433"
});
const messaging = firebase.messaging();
messaging.onBackgroundMessage(payload => {
  const data = payload.data || {};
  const title = data.title || "LINEAGE W 보스 알림";
  const iconUrl = new URL("assets/pwa-icon-512.png", self.registration.scope).href;
  return self.registration.showNotification(title, {
    body: data.body || "보스 출현 알림입니다.",
    tag: data.tag || "lineagew-boss",
    renotify: true, requireInteraction: true, vibrate: [250, 100, 250],
    icon: iconUrl, badge: iconUrl,
    data: { url: data.url || new URL("./", self.registration.scope).href }
  });
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  const targetUrl = event.notification.data?.url || new URL("./", self.registration.scope).href;
  event.waitUntil((async () => {
    const windows = await clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if ("focus" in client) {
        await client.focus();
        if ("navigate" in client) await client.navigate(targetUrl);
        return;
      }
    }
    if (clients.openWindow) await clients.openWindow(targetUrl);
  })());
});
