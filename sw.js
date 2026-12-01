/* LINEAGE W Botam - PWA lifecycle + Firebase Cloud Messaging background receiver. */
importScripts("https://www.gstatic.com/firebasejs/11.10.0/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/11.10.0/firebase-messaging-compat.js");
firebase.initializeApp({ apiKey:"AIzaSyAv9lAmiBhEVt_RMvAgKdtMrXPyFKJOusI", authDomain:"lineagew-boss-timer-seoul.firebaseapp.com", projectId:"lineagew-boss-timer-seoul", storageBucket:"lineagew-boss-timer-seoul.firebasestorage.app", messagingSenderId:"545909686474", appId:"1:545909686474:web:326a640c32149a32d37433" });
const messaging=firebase.messaging();
async function isPushEnabled(){
 try{
  const db=await new Promise((resolve,reject)=>{
   const request=indexedDB.open("botam-alert-control",1);
   request.onupgradeneeded=()=>request.result.createObjectStore("settings");
   request.onerror=()=>reject(request.error);
   request.onsuccess=()=>resolve(request.result);
  });
  const value=await new Promise((resolve,reject)=>{
   const tx=db.transaction("settings","readonly");
   const request=tx.objectStore("settings").get("pushEnabled");
   request.onsuccess=()=>resolve(request.result);
   request.onerror=()=>reject(request.error);
  });
  db.close();
  return value?.value!==false;
 }catch(error){
  console.warn("[보탐봇] 푸시 상태 확인 실패:",error);
  return true;
 }
}
messaging.onBackgroundMessage(async payload=>{
 if(!(await isPushEnabled())) return;
 const title=payload.notification?.title||payload.data?.title||"보탐봇 알림";
 await self.registration.showNotification(title,{body:payload.notification?.body||payload.data?.body||"보스 알림이 도착했습니다.",icon:"./assets/pwa-icon-512.png",badge:"./assets/pwa-icon-512.png",data:payload.data||{}});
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
