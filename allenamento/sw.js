// Vecchio indirizzo dell'app Allenamento: si toglie da solo e lascia passare tutto alla rete.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith("allenamento-")).map((k) => caches.delete(k))))
    .then(() => self.registration.unregister()));
});
