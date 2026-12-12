/**
 * Kokoro POS PWA - antrean nota di HP (IndexedDB) dan pengirim ke server.
 * Dipakai halaman (app.js) DAN service worker (sw.js), jadi jangan pakai document/window di sini.
 *
 * Setiap nota disimpan dulu di HP dengan ID unik (idKlien), lalu dikirim ke Apps Script (apiKirimNota).
 * Server menolak menulis ulang nota dengan idKlien yang sudah ada, jadi kirim ulang berkali-kali aman.
 *
 * Status nota di HP:
 *   ANTRE     = belum terkirim (akan dicoba lagi otomatis)
 *   TERKIRIM  = sudah tercatat di Google Sheets (idNota terisi)
 *   GAGAL     = ditolak server (pesan "DITOLAK: ..."), perlu dicek owner. Tidak dihapus, tidak dicoba otomatis.
 *   DIABAIKAN = nota GAGAL yang sudah dicatat manual (mis. diinput ulang lewat POS lama). Tetap disimpan, tidak dikirim.
 */
(function (g) {
  const NAMA_DB = 'kokoro-pos', VERSI_DB = 1;
  const SIMPAN_TERKIRIM_HARI = 30; // nota yang sudah terkirim dihapus dari HP setelah 30 hari (data asli tetap di Sheets)
  let dbJanji = null;

  function db() {
    if (dbJanji) return dbJanji;
    dbJanji = new Promise((res, rej) => {
      const r = indexedDB.open(NAMA_DB, VERSI_DB);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('nota')) d.createObjectStore('nota', { keyPath: 'idKlien' });
        if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => { dbJanji = null; rej(r.error); };
    });
    return dbJanji;
  }
  function req(r) { return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }

  // ---------- kv: alamat API & token (dibaca service worker) ----------
  function kvGet(k) { return db().then(d => req(d.transaction('kv').objectStore('kv').get(k))); }
  function kvSet(k, v) {
    return db().then(d => new Promise((res, rej) => {
      const t = d.transaction('kv', 'readwrite');
      if (v === null || v === undefined) t.objectStore('kv').delete(k); else t.objectStore('kv').put(v, k);
      t.oncomplete = () => res(); t.onerror = () => rej(t.error);
    }));
  }

  // ---------- nota ----------
  function simpan(rec) {
    return db().then(d => new Promise((res, rej) => {
      const t = d.transaction('nota', 'readwrite');
      t.objectStore('nota').put(rec);
      t.oncomplete = () => res(rec); // nota baru dianggap tersimpan setelah transaksi IndexedDB selesai
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error || new Error('Simpan di HP gagal'));
    }));
  }
  function semua() { return db().then(d => req(d.transaction('nota').objectStore('nota').getAll())).then(a => a.sort((x, y) => x.waktuHp - y.waktuHp)); }
  function ambil(id) { return db().then(d => req(d.transaction('nota').objectStore('nota').get(id))); }
  function ubah(id, patch) {
    return db().then(d => new Promise((res, rej) => {
      const t = d.transaction('nota', 'readwrite');
      const s = t.objectStore('nota');
      const r = s.get(id);
      let baru = null;
      r.onsuccess = () => { if (r.result) { baru = Object.assign(r.result, patch); s.put(baru); } };
      t.oncomplete = () => res(baru); t.onerror = () => rej(t.error);
    }));
  }
  function belum() { return semua().then(a => a.filter(x => x.status === 'ANTRE')); }
  function hitung() {
    return semua().then(a => ({
      antre: a.filter(x => x.status === 'ANTRE').length,
      gagal: a.filter(x => x.status === 'GAGAL').length
    }));
  }
  function bersihkan() {
    const batas = Date.now() - SIMPAN_TERKIRIM_HARI * 86400000;
    return db().then(d => new Promise((res, rej) => {
      const t = d.transaction('nota', 'readwrite');
      const s = t.objectStore('nota');
      const r = s.openCursor();
      r.onsuccess = () => {
        const c = r.result;
        if (!c) return;
        if (c.value.status === 'TERKIRIM' && c.value.waktuHp < batas) c.delete();
        c.continue();
      };
      t.oncomplete = () => res(); t.onerror = () => rej(t.error);
    }));
  }

  // ---------- kirim ke server ----------
  function panggilApi(url, fn, args, batasMs) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const tm = ctrl ? setTimeout(() => ctrl.abort(), batasMs || 60000) : null;
    return fetch(url, {
      method: 'POST', redirect: 'follow', signal: ctrl ? ctrl.signal : undefined,
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // tanpa preflight CORS
      body: JSON.stringify({ fn: fn, args: args })
    }).then(r => r.text()).then(txt => {
      if (tm) clearTimeout(tm);
      let j;
      try { j = JSON.parse(txt); } catch (e) { const x = new Error('Jawaban server tidak terbaca (cek alamat API & deployment).'); x.jaringan = true; throw x; }
      if (!j.ok) { const x = new Error(j.error || 'Gagal'); x.server = true; throw x; }
      return j.data;
    }, e => {
      if (tm) clearTimeout(tm);
      const x = new Error(e && e.name === 'AbortError' ? 'Server lama menjawab.' : 'Tidak tersambung ke server.');
      x.jaringan = true;
      throw x;
    });
  }

  let sedangKirim = null;
  /**
   * Kirim semua nota ANTRE (yang paling lama dulu). Aman dipanggil berkali-kali / dari halaman dan service worker
   * sekaligus: di satu tempat hanya satu pengiriman berjalan, dan server menolak nota dobel.
   * Hasil: { terkirim, gagal, sisa, pesan, sesiHabis: [idUser...] }
   */
  function kirimSemua() {
    if (sedangKirim) return sedangKirim;
    const kerja = () => kirimSemua_().finally(() => { sedangKirim = null; });
    sedangKirim = (g.navigator && g.navigator.locks)
      ? g.navigator.locks.request('kokoro-kirim-nota', kerja)
      : kerja();
    return sedangKirim;
  }
  async function kirimSemua_() {
    const hasil = { terkirim: 0, gagal: 0, sisa: 0, pesan: '', sesiHabis: [] };
    const url = await kvGet('api');
    const daftar = await belum();
    if (!url || !daftar.length) { hasil.sisa = daftar.length; return hasil; }
    for (const n of daftar) {
      const idUser = n.user && n.user.id;
      if (hasil.sesiHabis.indexOf(idUser) >= 0) { hasil.sisa++; continue; }
      const token = await kvGet('token_' + idUser);
      if (!token) { hasil.sesiHabis.push(idUser); hasil.sisa++; await ubah(n.idKlien, { error: 'Menunggu ' + (n.user.nama || idUser) + ' masuk (login) lagi di HP ini.' }); continue; }
      try {
        const r = await panggilApi(url, 'apiKirimNota', [token, {
          idKlien: n.idKlien, waktuHp: n.waktuHp, idShift: n.idShift, totalHp: n.totalHp, input: n.input
        }]);
        await ubah(n.idKlien, { status: 'TERKIRIM', idNota: r.idNota, dobel: !!r.dobel, beda: !!r.beda, totalServer: r.total,
          infoServer: [r.beda ? 'Total server ' + r.total + ' beda dengan HP ' + n.totalHp : '', r.infoShift || '', r.jamServer ? 'Jam HP tidak wajar, dipakai jam server' : ''].filter(Boolean).join('. '),
          dikirim: Date.now(), error: '', coba: (n.coba || 0) + 1 });
        hasil.terkirim++;
      } catch (e) {
        const msg = (e && e.message) || String(e);
        if (msg.indexOf('SESI_HABIS') >= 0) {
          hasil.sesiHabis.push(idUser); hasil.sisa++;
          await kvSet('token_' + idUser, null);
          await ubah(n.idKlien, { error: 'Menunggu ' + (n.user.nama || idUser) + ' masuk (login) lagi di HP ini.', coba: (n.coba || 0) + 1 });
          continue;
        }
        if (e.server && /^DITOLAK/.test(msg)) {
          await ubah(n.idKlien, { status: 'GAGAL', error: msg, coba: (n.coba || 0) + 1, terakhirCoba: Date.now() });
          hasil.gagal++;
          continue;
        }
        // Tetap ANTRE, dicoba lagi nanti. Internet putus / server tidak menjawab: berhenti dulu.
        // Server menjawab dengan error lain (mis. sibuk): lanjut ke nota berikutnya, supaya satu nota
        // bermasalah tidak menahan nota lain.
        await ubah(n.idKlien, { error: msg, coba: (n.coba || 0) + 1, terakhirCoba: Date.now() });
        hasil.pesan = msg;
        if (!e.server) break;
      }
    }
    if (hasil.terkirim) { try { await bersihkan(); } catch (e) { } }
    const sisa = await hitung();
    hasil.sisa = sisa.antre;
    return hasil;
  }

  /** Nota GAGAL dikembalikan ke antrean (setelah owner membetulkan masalahnya, mis. buka shift / voucher). */
  function cobaLagi(id) { return ubah(id, { status: 'ANTRE', error: '' }); }

  /** Nota GAGAL yang sudah dicatat manual (mis. diinput ulang lewat POS lama): tidak dikirim lagi, tidak menahan tutup shift. */
  function abaikan(id, oleh) { return ubah(id, { status: 'DIABAIKAN', diabaikan: Date.now(), diabaikanOleh: oleh || '' }); }

  g.Antrean = { simpan, semua, ambil, ubah, belum, hitung, kirimSemua, cobaLagi, abaikan, kvGet, kvSet, panggilApi };
})(self);
