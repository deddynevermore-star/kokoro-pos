/**
 * Service worker Kokoro POS.
 * 1. Menyimpan file aplikasi di HP supaya aplikasi langsung terbuka walau internet lambat / mati.
 * 2. Mengirim antrean nota di latar belakang (Background Sync) walau aplikasi sudah ditutup.
 *
 * SETIAP KALI MENGUBAH FILE APLIKASI: naikkan angka VERSI di bawah (mis. 'v2' jadi 'v3'),
 * supaya HP mengambil file baru. Nota di antrean TIDAK hilang saat versi naik (disimpan di IndexedDB).
 */
const VERSI = 'kokoro-pos-v4';
const FILE_APP = ['./', './index.html', './app.js', './antrean.js', './qrcode.js', './config.js', './manifest.json',
  './ikon-192.png', './ikon-512.png', './ikon-maskable-512.png'];

importScripts('antrean.js');

self.addEventListener('install', e => {
  // cache: 'reload' = ambil langsung dari GitHub, bukan dari simpanan browser (supaya versi baru benar-benar baru).
  e.waitUntil(caches.open(VERSI).then(c => c.addAll(FILE_APP.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k.startsWith('kokoro-pos-') && k !== VERSI).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// File aplikasi: ambil dari HP dulu (cepat), lalu perbarui diam-diam dari internet.
// Panggilan ke Apps Script (script.google.com) tidak pernah disimpan.
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== self.location.origin) return;
  e.respondWith(caches.open(VERSI).then(c => c.match(e.request, { ignoreSearch: true }).then(lama => {
    // no-cache: selalu tanya GitHub apakah file sudah berubah (tidak memakai simpanan browser 10 menit).
    const baru = fetch(e.request.url, { cache: 'no-cache' }).then(r => {
      if (r && r.ok) c.put(e.request, r.clone());
      return r;
    }).catch(() => lama || c.match('./index.html'));
    return lama || baru;
  })));
});

// Background Sync: dipanggil Android saat internet kembali, walau aplikasi tertutup.
self.addEventListener('sync', e => {
  if (e.tag === 'kirim-nota') {
    e.waitUntil(self.Antrean.kirimSemua().then(r => {
      if (r.sisa) throw new Error('Masih ada ' + r.sisa + ' nota'); // minta Android mencoba lagi nanti
    }));
  }
});

self.addEventListener('message', e => {
  if (e.data === 'kirim') e.waitUntil(self.Antrean.kirimSemua());
});
