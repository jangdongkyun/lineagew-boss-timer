/* LINEAGE W Botam - PWA lifecycle + Firebase Cloud Messaging background receiver. */
importScripts("https://www.gstatic.com/firebasejs/11.10.0/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/11.10.0/firebase-messaging-compat.js");
firebase.initializeApp({ apiKey:"AIzaSyAv9lAmiBhEVt_RMvAgKdtMrXPyFKJOusI", authDomain:"lineagew-boss-timer-seoul.firebaseapp.com", projectId:"lineagew-boss-timer-seoul", storageBucket:"lineagew-boss-timer-seoul.firebasestorage.app", messagingSenderId:"545909686474", appId:"1:545909686474:web:326a640c32149a32d37433" });
const messaging=firebase.messaging();
messaging.onBackgroundMessage(payload=>{
 const title=payload.notification?.title||payload.data?.title||"보탐봇 알림";
 self.registration.showNotification(title,{body:payload.notification?.body||payload.data?.body||"보스 알림이 도착했습니다.",icon:"./assets/pwa-icon-512.png",badge:"./assets/pwa-icon-512.png",data:payload.data||{}});
});
self.addEventListener("install",event=>self.skipWaiting());
self.addEventListener("activate",event=>event.waitUntil(self.clients.claim()));
self.addEventListener("notificationclick",event=>{
 event.notification.close();
 event.waitUntil(self.clients.matchAll({type:"window",includeUncontrolled:true}).then(clients=>{
  for(const client of clients) if("focus" in client) return client.focus();
  if(self.clients.openWindow) return self.clients.openWindow("./");
 }));
});
