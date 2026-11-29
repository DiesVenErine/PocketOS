/* =========================================
   POCKETOS — Service Worker
   Strategi: NETWORK-FIRST.
   Selalu coba ambil versi terbaru dari internet dulu.
   Kalau offline / gagal fetch, baru fallback ke cache.
   → Gak perlu ganti nama/versi cache tiap update kode,
     karena cache selalu ditimpa otomatis dengan yang terbaru
     setiap kali online.
========================================= */

const CACHE_NAME = "pocketos-cache";
const ASSETS_TO_CACHE = [
    "./index.html",
    "./style.css",
    "./script.js",
    "./manifest.json",
    "./po-icon-192.png",
    "./po-icon-512.png"
];

self.addEventListener("install", (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then((cache) => cache.addAll(ASSETS_TO_CACHE))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener("activate", (event) => {
    event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
    // Jangan campur tangan request ke Supabase — itu harus selalu langsung ke network
    if (event.request.url.includes("supabase.co")) return;

    event.respondWith(
                fetch(event.request, { cache: "no-cache" })
            .then((response) => {
                // Berhasil dapet dari internet → update cache dengan versi terbaru ini
                if (response && response.status === 200 && response.type === "basic") {
                    const clone = response.clone();
                    caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
                }
                return response;
            })
            .catch(() => {
                // Gagal / offline → pakai yang ada di cache
                return caches.match(event.request).then((cached) => cached || caches.match("./index.html"));
            })
    );
});
