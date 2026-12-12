// ====== PENGATURAN APLIKASI KOKORO POS (boleh diubah owner) ======
// Setelah mengubah file ini: naikkan VERSI di sw.js (lihat PANDUAN-POS.md bagian E) supaya HP mengambil versi baru.

// Alamat Web App Apps Script (berakhiran /exec). Kosong = ditanya sekali di HP saat aplikasi pertama dibuka.
// Biarkan kosong bila repository GitHub Public.
window.KOKORO_API = '';

// Kepala & kaki struk. Sama dengan STRUK_JUDUL, STRUK_KEPALA, STRUK_KAKI di Struk.gs (POS lama).
// Huruf biasa saja (tanpa emoji). Maksimal 32 huruf per baris; judul maksimal 16 huruf (dicetak besar).
window.KOKORO_TOKO = {
  judul: 'KOKORO DIMSUM',
  kepala: [
    'Jl. Raden Patah No. 66, Daleman',
    'Bulusidokare, Sidoarjo',
    'WA 0895337999232',
    'IG/TikTok @kokorodimsum.sda'
  ],
  kaki: [
    'Terima kasih!',
    'Buka 13.00-21.00, Selasa tutup'
  ]
};
