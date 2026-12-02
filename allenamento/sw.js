// Vecchio indirizzo dell'app Allenamento: si toglie da solo. Non cancella le copie offline:
// hanno lo stesso nome di quelle dell'app al nuovo indirizzo (stesso sito).
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => { e.waitUntil(self.registration.unregister()); });
