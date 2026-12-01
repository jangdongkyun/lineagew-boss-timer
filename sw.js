/* LINEAGE W Botam - PWA lifecycle only. Push/messaging support has been removed. */
self.addEventListener("install",event=>self.skipWaiting());
self.addEventListener("activate",event=>event.waitUntil(self.clients.claim()));
