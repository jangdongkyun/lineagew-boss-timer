/* LINEAGE W Botam - Firebase Spark compatible service worker.
   Background push delivery is disabled; this worker only maintains PWA lifecycle. */
self.addEventListener("install", event => {
  self.skipWaiting();
});
self.addEventListener("activate", event => {
  event.waitUntil(self.clients.claim());
});
