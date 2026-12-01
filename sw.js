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

 // notification payload는 FCM이 백그라운드에서 자동 표시합니다.
 // 여기서 다시 showNotification을 호출하면 같은 푸시가 중복 표시됩니다.
 if(payload.notification) return;

 // data-only 메시지만 서비스워커에서 직접 표시합니다.
 const data=payload.data||{};
 const title=data.title||"보탐봇 알림";
 const eventKey=[data.bossId||"boss",data.serverId||"server",data.alert||"alert",data.eventAt||"time"].join("-");
 await self.registration.showNotification(title,{
  body:data.body||"보스 알림이 도착했습니다.",
  icon:"./assets/pwa-icon-512.png",
  badge:"./assets/pwa-icon-512.png",
  tag:"botam-"+eventKey,
  renotify:false,
  data
 });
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
