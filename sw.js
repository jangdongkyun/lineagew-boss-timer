/* LINEAGE W Botam - PWA lifecycle + locally triggered notification display. */
self.addEventListener("install",event=>self.skipWaiting());
self.addEventListener("activate",event=>event.waitUntil(self.clients.claim()));

self.addEventListener("notificationclick",event=>{
  event.notification.close();
  const targetUrl = new URL(event.notification.data?.url || "./", self.location.origin).href;
  event.waitUntil((async()=>{
    const windows = await self.clients.matchAll({ type:"window", includeUncontrolled:true });
    for(const client of windows){
      if("focus" in client) return client.focus();
    }
    if(self.clients.openWindow) return self.clients.openWindow(targetUrl);
  })());
});
