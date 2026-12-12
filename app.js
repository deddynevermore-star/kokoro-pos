/*
 * Kokoro POS - versi PWA (aplikasi HP). Disalin dari script POS lama (Index.html 3g) dengan perubahan:
 * - Nota disimpan dulu di HP (IndexedDB, antrean.js), lalu dikirim ke Google Sheets di latar belakang.
 *   Struk dicetak dari HP tanpa menunggu server. Internet mati tetap bisa jualan.
 * - Login lewat apiLogin (PIN tetap dicek di server) + token PWA untuk mengirim antrean.
 * - Indikator "x transaksi belum terkirim".
 * Fitur lain (shift, nota hari ini, voucher, laporan, belanja bahan) tetap memanggil fungsi server yang sama.
 */
const S = { token: null, tokenPwa: null, user: null, m: null, shift: null, tab: 'kasir', kanal: null, keranjang: [], uid: 1, bayar: null, simpan: false, strukAktif: null, antre: { antre: 0, gagal: 0 } };
const TAB = ['kasir', 'nota', 'shift', 'voucher', 'laporan', 'belanja'];
// Mode aplikasi = halaman dibuka dari aplikasi di HP (bukan dari alamat /exec Apps Script).
const MODE_APP = true; // PWA selalu mode aplikasi (memanggil alamat /exec lewat internet)
const API_BAWAAN = (window.KOKORO_API || '').trim(); // boleh diisi di config.js; kosong = ditanya sekali per HP
const KEMBALIAN_MAKS = 100000; // 3g: sama dengan server. Kembalian >= Rp100.000 = hampir pasti salah ketik uang diterima

function rp(n) { return (n < 0 ? '-' : '') + 'Rp' + Math.abs(Math.round(n)).toLocaleString('id-ID'); }
function el(id) { return document.getElementById(id); }
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function loading(on) { el('loading').classList.toggle('hidden', !on); }
function sinkron(on) { el('sinkron').classList.toggle('hidden', !on); }
function simpanLokal(k, v) { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (e) {} }
function bacaLokal(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
function bacaJson(k) { try { const v = bacaLokal(k); return v ? JSON.parse(v) : null; } catch (e) { return null; } }
function idAcak() { return (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2); }
/** ID nota HP: unik antar HP, pendek (muat di struk), terbaca. Contoh N03-261212-143205-K7F (user 03, 12/12/26 14:32:05). */
function idNotaHp() {
  const w = new Date(Date.now() + 7 * 3600 * 1000).toISOString();
  const acak = (window.crypto && crypto.getRandomValues) ? Array.from(crypto.getRandomValues(new Uint8Array(3)), b => '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'[b % 32]).join('') : Math.random().toString(36).slice(2, 5).toUpperCase();
  return 'N' + String(S.user && S.user.id || '').replace(/\D/g, '').slice(-2) + '-' + w.slice(2, 4) + w.slice(5, 7) + w.slice(8, 10) + '-' + w.slice(11, 19).replace(/:/g, '') + '-' + acak;
}
function owner() { return S.user && ['OWNER', 'MANAGER'].indexOf(S.user.peran) >= 0; }
function alamatApi() { return bacaLokal('kokoro_api') || API_BAWAAN; }

/** Panggil fungsi server. Sesi habis (6 jam) diperbarui otomatis dengan token PWA, tanpa mengetik PIN lagi. */
async function panggil(fn) {
  const args = Array.prototype.slice.call(arguments, 1);
  try { return await panggilMentah.apply(null, [fn].concat(args)); }
  catch (e) {
    if (pesanErr(e).indexOf('SESI_HABIS') < 0 || !S.tokenPwa || ['apiSesi', 'apiLogin', 'login', 'logout'].indexOf(fn) >= 0) throw e;
    const lama = S.token;
    await perbaruiSesi();
    return panggilMentah.apply(null, [fn].concat(args.map(a => a === lama ? S.token : a)));
  }
}
let janjiSesi = null;
function perbaruiSesi() {
  if (!janjiSesi) janjiSesi = panggilMentah('apiSesi', S.tokenPwa).then(r => {
    S.token = r.token; S.tokenPwa = r.tokenPwa; S.user = r.user; S.m = r.master; S.shift = r.shift;
    simpanSesiLokal();
  }).finally(() => { janjiSesi = null; });
  return janjiSesi;
}
function panggilMentah(fn) {
  const args = Array.prototype.slice.call(arguments, 1);
  if (!MODE_APP) {
    return new Promise((res, rej) => {
      google.script.run.withSuccessHandler(res).withFailureHandler(rej)[fn].apply(null, args);
    });
  }
  const ctrl = window.AbortController ? new AbortController() : null;
  const t = ctrl ? setTimeout(() => ctrl.abort(), 45000) : null;
  return fetch(alamatApi(), {
    method: 'POST', redirect: 'follow', signal: ctrl ? ctrl.signal : undefined,
    headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // tanpa preflight CORS
    body: JSON.stringify({ fn: fn, args: args })
  }).then(r => r.text()).then(txt => {
    if (t) clearTimeout(t);
    let j;
    try { j = JSON.parse(txt); } catch (e) { throw new Error('Jawaban server tidak terbaca. Cek alamat POS (harus berakhiran /exec) dan versi deployment.'); }
    if (!j.ok) throw new Error(j.error || 'Gagal');
    return j.data;
  }, e => {
    if (t) clearTimeout(t);
    throw new Error(e && e.name === 'AbortError' ? 'Server lama menjawab (45 detik). Cek internet lalu coba lagi.' : 'Tidak tersambung ke server. Cek internet lalu coba lagi.');
  });
}
function pesanErr(e) { return (e && e.message ? e.message : String(e)).replace(/^Error:\s*/, '').replace(/^Exception:\s*/, ''); }
function tanganiErr(e, tempat) {
  const msg = pesanErr(e);
  if (msg.indexOf('SESI_HABIS') >= 0) { alert('Sesi habis. Silakan masuk lagi dengan PIN.'); keluarLokal(); return; }
  if (tempat) { tempat.textContent = msg; tempat.classList.remove('hidden'); } else alert(msg);
}

// ---------- PENGATURAN AWAL (mode aplikasi) ----------
function tampilSetup() {
  ['hal-login', 'hal-kasir'].forEach(x => el(x).classList.add('hidden'));
  el('hal-setup').classList.remove('hidden');
  el('setup-url').value = alamatApi() || '';
}
async function simpanAlamat() {
  const u = el('setup-url').value.trim();
  el('setup-err').classList.add('hidden');
  if (!/^https:\/\/script\.google(usercontent)?\.com\/.+\/exec$/.test(u)) { tanganiErr(new Error('Alamat harus diawali https://script.google.com/ dan berakhiran /exec'), el('setup-err')); return; }
  const lama = bacaLokal('kokoro_api');
  simpanLokal('kokoro_api', u);
  loading(true);
  try {
    const users = await panggil('daftarPengguna');
    try { await panggilMentah('apiPing'); }
    catch (e) { throw new Error('Alamat benar, tetapi api.gs belum aktif di Apps Script (' + pesanErr(e) + '). Lihat PANDUAN-POS.md bagian A.'); }
    simpanLokal('kokoro_users', JSON.stringify(users));
    await Antrean.kvSet('api', u);
    if (lama && lama !== u) { simpanLokal('kokoro_token', null); simpanLokal('kokoro_master', null); }
    if (mintaAtur()) { try { history.replaceState(null, '', location.pathname); } catch (e) { } }
    el('hal-setup').classList.add('hidden');
    isiPengguna(users);
    el('hal-login').classList.remove('hidden');
  } catch (e) { simpanLokal('kokoro_api', lama); tanganiErr(e, el('setup-err')); }
  loading(false);
}
// v1.0: tautan "ganti alamat POS" dihapus dari layar login supaya kasir tidak bisa mengubahnya.
// Owner mengganti alamat dengan membuka https://deddynevermore-star.github.io/kokoro-pos/?atur di Chrome HP itu.
function mintaAtur() { return /[?&]atur\b/.test(location.search); }

// ---------- PASANG APLIKASI DI LAYAR HP ----------
// Chrome memberi event beforeinstallprompt bila aplikasi bisa diinstal. Tombol "Instal" muncul di bawah layar.
// Bila Chrome tidak memberi event (bukan Chrome, sudah terpasang, atau dibuka dari WhatsApp), di layar login ada petunjuk menu.
let promptInstal = null;
function sudahTerpasang() { return (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true; }
function renderInstal() {
  const b = el('bar-instal'), i = el('instal-info');
  if (b) b.classList.toggle('hidden', !promptInstal || sudahTerpasang() || bacaLokal('kokoro_tutup_instal') === hariIni());
  if (i) i.classList.toggle('hidden', sudahTerpasang() || !!promptInstal);
}
async function instalApp() {
  if (!promptInstal) return;
  const p = promptInstal;
  p.prompt();
  try { await p.userChoice; } catch (e) { }
  promptInstal = null;
  renderInstal();
}
function tutupInstal() { simpanLokal('kokoro_tutup_instal', hariIni()); renderInstal(); }
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); promptInstal = e; renderInstal(); });
window.addEventListener('appinstalled', () => { promptInstal = null; renderInstal(); });

// ---------- LOGIN ----------
function isiPengguna(users) {
  const pilih = el('login-user').value;
  el('login-user').innerHTML = users.map(u => '<option value="' + esc(u.id) + '">' + esc(u.nama) + '</option>').join('');
  if (pilih && users.some(u => u.id === pilih)) el('login-user').value = pilih;
}
/** Simpan menu & data login di HP supaya aplikasi langsung tampil saat dibuka lagi. */
function simpanSesiLokal() {
  simpanLokal('kokoro_token', S.token);
  simpanLokal('kokoro_token_pwa', S.tokenPwa);
  if (S.user && S.tokenPwa) Antrean.kvSet('token_' + S.user.id, S.tokenPwa).catch(() => {});
  simpanLokal('kokoro_master', JSON.stringify({ user: S.user, m: S.m, shift: S.shift }));
}
async function mulai() {
  renderInstal();
  if (alamatApi()) {
    // Antrean nota tetap dikirim walau owner sedang membuka layar ganti alamat (?atur).
    Antrean.kvSet('api', alamatApi()).catch(() => {});
    mulaiPengirim();
  }
  if (MODE_APP && (!alamatApi() || mintaAtur())) { tampilSetup(); return; }
  const usersLokal = bacaJson('kokoro_users');
  const t = bacaLokal('kokoro_token');
  const simpanan = bacaJson('kokoro_master');
  if (t && simpanan && simpanan.m && simpanan.user) {
    // Langsung tampil dari data di HP, lalu diperbarui diam-diam dari server.
    S.token = t; S.tokenPwa = bacaLokal('kokoro_token_pwa'); S.user = simpanan.user; S.m = simpanan.m; S.shift = simpanan.shift;
    if (usersLokal) isiPengguna(usersLokal);
    tampilKasir();
    sinkron(true);
    try {
      const r = await panggil('muatMaster', t, false);
      S.user = r.user; S.m = r.master; S.shift = r.shift; simpanSesiLokal();
      cekKeranjangKanal(); renderShiftInfo(); if (S.tab === 'kasir') render();
    } catch (e) {
      if (pesanErr(e).indexOf('SESI_HABIS') >= 0) { keluarLokal(); }
      // offline: tetap jalan dengan menu & harga yang tersimpan di HP
    }
    sinkron(false);
    perbaruiPengguna();
    return;
  }
  el('hal-login').classList.remove('hidden');
  if (usersLokal) { isiPengguna(usersLokal); perbaruiPengguna(); return; }
  loading(true);
  await perbaruiPengguna();
  loading(false);
}
async function perbaruiPengguna() {
  try {
    const users = await panggil('daftarPengguna');
    simpanLokal('kokoro_users', JSON.stringify(users));
    isiPengguna(users);
  } catch (e) { if (!bacaJson('kokoro_users')) tanganiErr(e, el('login-err')); }
}

async function masuk() {
  el('login-err').classList.add('hidden');
  const id = el('login-user').value, pin = el('login-pin').value.trim();
  if (!/^\d{6}$/.test(pin)) { tanganiErr(new Error('PIN harus 6 angka.'), el('login-err')); return; }
  loading(true);
  try {
    const r = await panggil('apiLogin', id, pin);
    S.token = r.token; S.tokenPwa = r.tokenPwa; S.user = r.user; S.m = r.master; S.shift = r.shift;
    simpanSesiLokal();
    el('login-pin').value = '';
    tampilKasir();
    kirimAntrean();
  } catch (e) { tanganiErr(e, el('login-err')); }
  loading(false);
}

function keluarLokal() {
  const u = S.user;
  S.token = null; S.tokenPwa = null; S.keranjang = []; S.kanal = null;
  simpanLokal('kokoro_token', null);
  simpanLokal('kokoro_token_pwa', null);
  // Nota user ini yang belum terkirim tetap dikirim di latar (token disimpan sampai antreannya habis).
  if (u) Antrean.belum().then(a => { if (!a.some(n => n.user && n.user.id === u.id)) Antrean.kvSet('token_' + u.id, null); }).catch(() => {});
  simpanLokal('kokoro_master', null);
  tutupModal();
  el('hal-kasir').classList.add('hidden'); el('hal-login').classList.remove('hidden');
}
async function keluar() {
  if (S.keranjang.length && !confirm('Nota belum disimpan akan hilang. Keluar?')) return;
  if (S.antre.antre && !confirm(S.antre.antre + ' transaksi belum terkirim. Tetap aman di HP ini dan dikirim otomatis saat ada internet. Keluar?')) return;
  try { await panggil('logout', S.token); } catch (e) {}
  keluarLokal();
}

async function muatUlang() {
  loading(true);
  try { const r = await panggil('muatMaster', S.token, true); S.m = r.master; S.shift = r.shift; simpanSesiLokal(); cekKeranjangKanal(); render(); renderShiftInfo(); }
  catch (e) { tanganiErr(e); }
  loading(false);
}

function tampilKasir() {
  el('hal-login').classList.add('hidden'); el('hal-setup').classList.add('hidden'); el('hal-kasir').classList.remove('hidden');
  const peran = { OWNER: 'Owner', MANAGER: 'Manager', KASIR: 'Kasir' }[S.user.peran] || S.user.peran || '';
  el('nama-user').textContent = (S.user.nama || '') + ' · ' + peran;
  ['laporan', 'belanja', 'voucher'].forEach(t => el('tab-' + t).classList.toggle('hidden', !owner()));
  gantiTab('kasir');
}

// ---------- TAB ----------
function gantiTab(t) {
  S.tab = t;
  TAB.forEach(x => {
    el('tab-' + x).classList.toggle('aktif', x === t);
    el('panel-' + x).classList.toggle('hidden', x !== t);
  });
  renderShiftInfo();
  aturBarBayar();
  window.scrollTo(0, 0);
  if (t === 'kasir') render();
  if (t === 'nota') muatNota();
  if (t === 'shift') renderShift();
  if (t === 'belanja') muatBelanja();
  if (t === 'voucher') muatVoucher();
  if (t === 'laporan') { if (!el('lap-tgl').value) el('lap-tgl').value = hariIni(); muatLaporan(); }
}
function hariIni() { const d = new Date(Date.now() + 7 * 3600 * 1000); return d.toISOString().slice(0, 10); }
function geserHari(n) { const d = new Date(Date.now() + 7 * 3600 * 1000 + n * 86400000); return d.toISOString().slice(0, 10); }
/** Shift ini milik hari ini? Dihitung di HP dari nomor shift supaya tetap benar walau data HP dari kemarin. */
function shiftHariIniHp(b) { return !!b && b.id.indexOf('-' + hariIni().replace(/-/g, '') + '-') > 0; }
function renderShiftInfo() {
  renderAntre();
  const b = S.shift && S.shift.buka;
  const lama = b && !shiftHariIniHp(b);
  if (b) el('shift-info').innerHTML = lama ? '<span>Shift kemarin (' + esc(b.jam) + ') belum ditutup</span>' :
    '<span>Shift dibuka ' + esc(String(b.jam).split(' ').pop()) + ' oleh ' + esc(b.oleh) + '</span>';
  el('shift-info').className = 'status' + (lama ? ' lama' : '') + (b ? '' : ' hidden');
  el('kasir-tutup').classList.toggle('hidden', !!b);
  el('kasir-lama').classList.toggle('hidden', !lama);
  el('kasir-isi').classList.toggle('hidden', !b || lama);
}

// ---------- DATA BANTU ----------
function produk(sku) { return S.m.produk.find(p => p.sku === sku); }
function kanalAktif() { return S.m.kanal.find(k => k.id === S.kanal); }
function tampilDiKanal(p, k) {
  if (!k) return false;
  if (p.kanalKhusus.length && p.kanalKhusus.indexOf(k.id) < 0) return false;
  if (k.harga === 'GOFOOD' && p.hargaGofood === null) return false;
  return true;
}
function harga(p, k) { return k.harga === 'GOFOOD' ? p.hargaGofood : p.hargaToko; }
function grupProduk(sku, k) {
  return (S.m.grup[sku] || []).filter(g => g.berlaku === 'SEMUA' || (g.berlaku === 'TAKEAWAY' && k.hpp !== 'DINE-IN'));
}
function hitung() {
  const k = kanalAktif();
  let sub = 0, fee = 0;
  S.keranjang.forEach(b => {
    const p = produk(b.sku);
    sub += harga(p, k) * b.qty;
    if (k.kenaFee) fee += S.m.set.FEE_TA * p.box * b.qty;
  });
  return { sub: sub, fee: fee, total: sub + fee };
}
function maksMoz(induk) { return Math.ceil(induk.qty * produk(induk.sku).dimsum / (S.m.set.DIMSUM_PER_MOZARELLA || 6)); }
function jumlahMoz(uidInduk) { return S.keranjang.filter(b => b.sku === S.m.skuMozzarella && b.induk === uidInduk).reduce((s, b) => s + b.qty, 0); }

// ---------- TAMPILAN ----------
function render() {
  const k = kanalAktif();
  el('kanal').innerHTML = S.m.kanal.map(x =>
    '<button class="' + (x.id === S.kanal ? 'aktif' : '') + '" onclick="pilihKanal(\'' + x.id + '\')">' + esc(x.nama) + '</button>').join('');
  el('grid-info').classList.toggle('hidden', !!k);
  const diNota = {};
  S.keranjang.forEach(b => { diNota[b.sku] = (diNota[b.sku] || 0) + b.qty; });
  el('grid').innerHTML = !k ? '' : grupMenu(S.m.produk.filter(p => tampilDiKanal(p, k))).map(g =>
    '<div class="grup-judul">' + esc(g.nama) + '</div><div class="grid">' + g.isi.map(p =>
      '<button class="' + (p.tipe === 'ADDON' ? 'addon' : p.tipe === 'PAKET' ? 'paket' : '') + (diNota[p.sku] ? ' ada' : '') + '" onclick="tambah(\'' + p.sku + '\')">' +
      esc(p.nama) + '<small>' + rp(harga(p, k)) + '</small>' + (diNota[p.sku] ? '<span class="jml">' + diNota[p.sku] + '</span>' : '') + '</button>').join('') + '</div>').join('');

  el('keranjang').innerHTML = S.keranjang.length ? S.keranjang.map(b => {
    const p = produk(b.sku);
    const induk = b.induk ? S.keranjang.find(x => x.uid === b.induk) : null;
    const ket = [];
    if (b.teksPilihan) ket.push(esc(b.teksPilihan));
    if (induk) ket.push('untuk ' + esc(produk(induk.sku).nama));
    const kunciQty = grupProduk(b.sku, k).length > 0;
    ket.push(rp(harga(p, k) * b.qty));
    return '<div class="baris"><div class="ket">' + esc(p.nama) + '<small>' + ket.join(' · ') + '</small></div>' +
      '<div class="qty">' + (kunciQty ? '<span>1</span>' :
        '<button onclick="ubahQty(' + b.uid + ',-1)" aria-label="Kurangi">−</button><span>' + b.qty + '</span><button onclick="ubahQty(' + b.uid + ',1)" aria-label="Tambah">+</button>') +
      '</div><button class="x" onclick="hapus(' + b.uid + ')" aria-label="Hapus ' + esc(p.nama) + '">×</button></div>';
  }).join('') : '<p class="kosong">Belum ada item. Tekan menu di ' + (window.innerWidth >= 760 ? 'kiri' : 'atas') + ' untuk menambah.</p>';

  const t = k ? hitung() : { sub: 0, fee: 0, total: 0 };
  el('t-sub').textContent = rp(t.sub); el('t-fee').textContent = rp(t.fee); el('t-total').textContent = rp(t.total);
  el('btn-bayar').disabled = !S.keranjang.length;
  const n = S.keranjang.filter(b => !b.induk).reduce((s, b) => s + b.qty, 0);
  el('t-jml').textContent = n ? n + ' item' : '';
  el('bar-jml').textContent = n + ' item' + (k ? ' · ' + k.nama : '');
  el('bar-total').textContent = rp(t.total);
  aturBarBayar();
}
/** Bar Total + Bayar di bawah layar HP: muncul bila ada item di nota (hanya di tab Kasir). */
function aturBarBayar() {
  if (!S.amati && window.IntersectionObserver) { // kartu Nota sudah terlihat di layar: bar tidak perlu (tombol Bayar ada di kartu)
    S.amati = new IntersectionObserver(e => { S.notaTerlihat = e[0].isIntersecting; aturBarBayar(); }, { threshold: 0.35 });
    S.amati.observe(document.querySelector('.tata > .kartu'));
  }
  const ada = S.tab === 'kasir' && S.keranjang.length > 0 && !S.notaTerlihat && !el('kasir-isi').classList.contains('hidden');
  el('bar-bayar').classList.toggle('muncul', ada);
  document.body.classList.toggle('ada-bar', ada);
}
/** Kelompokkan menu: dimsum, dimsum saus, paket, minuman, tambahan. Urutan dalam kelompok = Urutan tombol di sheet. */
function grupMenu(list) {
  const urut = p => p.tipe === 'ADDON' ? 3 : p.tipe === 'PAKET' ? 1 : (p.dimsum > 0 ? 0 : 2);
  const grup = [];
  list.forEach(p => {
    const nama = p.tipe === 'PAKET' ? 'Paket' : p.tipe === 'ADDON' ? 'Tambahan' : (p.kategori || 'Menu');
    let g = grup.find(x => x.nama === nama);
    if (!g) { g = { nama: nama, u: urut(p), awal: grup.length, isi: [] }; grup.push(g); }
    g.isi.push(p);
  });
  return grup.sort((a, b) => a.u - b.u || a.awal - b.awal);
}
function ketukLatar(e) {
  if (e.target !== el('modal') || S.simpan) return;
  if ([].some.call(el('modal').querySelectorAll('input'), i => i.value && i.value !== '0')) return; // ada isian: jangan hilang karena salah ketuk
  tutupModal();
}

function pilihKanal(id) {
  if (id === S.kanal) return;
  const k = S.m.kanal.find(x => x.id === id);
  const tidak = S.keranjang.filter(b => !tampilDiKanal(produk(b.sku), k));
  if (tidak.length && !confirm('Item ini tidak dijual di ' + k.nama + ' dan akan dihapus:\n' +
      tidak.map(b => '- ' + produk(b.sku).nama).join('\n') + '\nLanjut?')) return;
  S.kanal = id;
  tidak.forEach(b => hapusTanpaRender(b.uid));
  render();
}
function cekKeranjangKanal() {
  // setelah menu dimuat ulang: buang item yang sudah tidak dijual
  const k = kanalAktif();
  if (!k) { S.kanal = null; return; }
  S.keranjang.filter(b => !produk(b.sku) || !tampilDiKanal(produk(b.sku), k)).forEach(b => hapusTanpaRender(b.uid));
}

// ---------- KERANJANG ----------
function tambah(sku) {
  if (navigator.vibrate) try { navigator.vibrate(12); } catch (e) {}
  const k = kanalAktif(), p = produk(sku);
  if (p.tipe === 'ADDON') return pilihInduk(p);
  const gs = grupProduk(sku, k);
  if (gs.length) return bukaPilihan(p, gs);
  const ada = S.keranjang.find(b => b.sku === sku && !b.induk);
  if (ada) ada.qty++;
  else S.keranjang.push({ uid: S.uid++, sku: sku, qty: 1, pilihan: {}, induk: null });
  render();
}

function ubahQty(uid, d) {
  const b = S.keranjang.find(x => x.uid === uid);
  if (!b) return;
  if (d > 0 && b.sku === S.m.skuMozzarella) {
    const induk = S.keranjang.find(x => x.uid === b.induk);
    if (jumlahMoz(b.induk) + 1 > maksMoz(induk)) { alert('Mozzarella untuk ' + produk(induk.sku).nama + ' maksimal ' + maksMoz(induk) + ' lembar.'); return; }
  }
  b.qty += d;
  if (b.qty <= 0) return hapus(uid);
  // kurangi qty induk: rapikan mozzarella yang melebihi batas
  S.keranjang.filter(x => x.sku === S.m.skuMozzarella && x.induk === uid).forEach(x => {
    const maks = maksMoz(b);
    if (x.qty > maks) x.qty = maks;
  });
  render();
}
function hapusTanpaRender(uid) {
  S.keranjang = S.keranjang.filter(b => b.uid !== uid && b.induk !== uid);
}
function hapus(uid) { hapusTanpaRender(uid); render(); }
function kosongkan() { if (S.keranjang.length && confirm('Kosongkan nota?')) { S.keranjang = []; render(); } }

// ---------- PILIHAN VARIAN / PAKET ----------
function bukaPilihan(p, gs) {
  const st = { p: p, gs: gs, pilih: {} };
  gs.forEach(g => st.pilih[g.idGrup] = []);
  S.modalPilihan = st;
  renderPilihan();
}
function renderPilihan() {
  const st = S.modalPilihan;
  let h = '<h3>' + esc(st.p.nama) + '</h3>';
  if (st.p.catatan) h += '<p class="kecil">' + esc(st.p.catatan) + '</p>';
  st.gs.forEach(g => {
    const dipilih = st.pilih[g.idGrup];
    h += '<b>' + esc(g.namaGrup) + '</b> <span class="kecil">pilih ' + g.jumlah + (g.bolehSama ? ' (boleh sama)' : ' (harus beda)') + '</span>';
    h += '<div>' + dipilih.map((id, i) => '<span class="chip">' + esc(namaAnggota(g.idGrup, id)) +
      ' <a href="#" aria-label="Hapus" onclick="hapusPilihan(\'' + g.idGrup + '\',' + i + ');return false;">×</a></span>').join('') + '</div>';
    h += '<div class="pilih">' + (S.m.anggota[g.idGrup] || []).map(a => {
      const sudah = dipilih.indexOf(a.id) >= 0;
      const mati = dipilih.length >= g.jumlah || (!g.bolehSama && sudah);
      return '<button class="' + (sudah ? 'aktif' : '') + '" ' + (mati ? 'disabled' : '') +
        ' onclick="tambahPilihan(\'' + g.idGrup + '\',\'' + a.id + '\')">' + esc(a.nama) + '</button>';
    }).join('') + '</div>';
  });
  const lengkap = st.gs.every(g => st.pilih[g.idGrup].length === g.jumlah);
  h += '<div class="aksi"><button class="btn-abu" onclick="tutupModal()">Batal</button>' +
       '<button class="btn-utama" ' + (lengkap ? '' : 'disabled') + ' onclick="simpanPilihan()">Tambah ke nota</button></div>';
  bukaModal(h);
}
function namaAnggota(g, id) { const a = (S.m.anggota[g] || []).find(x => x.id === id); return a ? a.nama : id; }
function tambahPilihan(g, id) { S.modalPilihan.pilih[g].push(id); renderPilihan(); }
function hapusPilihan(g, i) { S.modalPilihan.pilih[g].splice(i, 1); renderPilihan(); }
function simpanPilihan() {
  const st = S.modalPilihan;
  const teks = st.gs.map(g => st.pilih[g.idGrup].map(id => namaAnggota(g.idGrup, id)).join(' + ')).join(' | ');
  S.keranjang.push({ uid: S.uid++, sku: st.p.sku, qty: 1, pilihan: JSON.parse(JSON.stringify(st.pilih)), induk: null, teksPilihan: teks });
  tutupModal(); render();
}

// ---------- ADD-ON ----------
function pilihInduk(p) {
  const moz = p.sku === S.m.skuMozzarella;
  const calon = S.keranjang.filter(b => produk(b.sku).tipe !== 'ADDON' && (!moz || produk(b.sku).dimsum > 0));
  if (moz && !calon.length) { alert('Tambahkan menu dimsum dulu, baru Mozzarella.'); return; }
  let h = '<h3>' + esc(p.nama) + ' untuk menu apa?</h3><div class="pilih">';
  calon.forEach(b => {
    const penuh = moz && jumlahMoz(b.uid) >= maksMoz(b);
    h += '<button ' + (penuh ? 'disabled' : '') + ' onclick="tambahAddon(\'' + p.sku + '\',' + b.uid + ')">' +
      esc(produk(b.sku).nama) + (b.teksPilihan ? '<br><small>' + esc(b.teksPilihan) + '</small>' : '') +
      (moz ? '<br><small>maks ' + maksMoz(b) + ' lembar</small>' : '') + '</button>';
  });
  if (!moz) h += '<button onclick="tambahAddon(\'' + p.sku + '\',null)">Terpisah (tanpa menu)</button>';
  h += '</div><div class="aksi"><button class="btn-abu" onclick="tutupModal()">Batal</button></div>';
  bukaModal(h);
}
function tambahAddon(sku, uidInduk) {
  const ada = S.keranjang.find(b => b.sku === sku && b.induk === uidInduk);
  if (ada) { tutupModal(); ubahQty(ada.uid, 1); return; }
  S.keranjang.push({ uid: S.uid++, sku: sku, qty: 1, pilihan: {}, induk: uidInduk });
  tutupModal(); render();
}

// ---------- QRIS DENGAN NOMINAL (seperti mesin EDC) ----------
// QRIS statis toko diberi nominal: tag 01 jadi 12, tag 54 = total, CRC16 dihitung ulang. Uang tetap masuk ke merchant yang sama.
// HP tidak tahu pembayaran sudah masuk: kasir tetap menunggu notifikasi QRIS sebelum Simpan nota.
function crcQris(s) {
  let c = 0xFFFF;
  for (let i = 0; i < s.length; i++) {
    c ^= s.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) c = (c & 0x8000) ? ((c << 1) ^ 0x1021) & 0xFFFF : (c << 1) & 0xFFFF;
  }
  return ('000' + c.toString(16).toUpperCase()).slice(-4);
}
function qrisNominal(statis, nominal) {
  const s = String(statis || '').trim();
  if (!/^000201/.test(s) || !(nominal > 0) || crcQris(s.slice(0, -4)) !== s.slice(-4).toUpperCase()) return null;
  const tag = [];
  for (let i = 0; i < s.length;) {
    const id = s.substr(i, 2), n = Number(s.substr(i + 2, 2));
    if (!/^\d\d$/.test(s.substr(i + 2, 2)) || i + 4 + n > s.length) return null;
    tag.push([id, s.substr(i + 4, n)]); i += 4 + n;
  }
  const baru = tag.filter(t => t[0] !== '54' && t[0] !== '63').map(t => t[0] === '01' ? ['01', '12'] : t);
  const k = baru.findIndex(t => t[0] > '54');
  baru.splice(k < 0 ? baru.length : k, 0, ['54', String(Math.round(nominal))]);
  const isi = baru.map(t => t[0] + ('0' + t[1].length).slice(-2) + t[1]).join('') + '6304';
  return isi + crcQris(isi);
}
/** Gambar QR dengan ukuran kotak bulat (piksel utuh) supaya tajam dan mudah dipindai. maksPx = lebar maksimal di layar. */
function qrGambar(teks, maksPx) {
  const q = new QRGen.QRCode(-1, QRGen.ECL.M);
  q.addData(teks); q.make();
  const n = q.getModuleCount(), m = 4, total = n + 2 * m;
  const dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
  const skala = Math.max(1, Math.floor(maksPx * dpr / total));
  const cv = document.createElement('canvas');
  cv.width = cv.height = total * skala;
  const g = cv.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.fillStyle = '#000';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) g.fillRect((c + m) * skala, (r + m) * skala, skala, skala);
  const lebar = cv.width / dpr;
  return '<img class="qr" alt="QRIS" src="' + cv.toDataURL('image/png') + '" width="' + lebar + '" height="' + lebar + '">';
}
function htmlQris(total) {
  let p = null;
  try { p = window.QRGen && qrisNominal(S.m.qris, total); } catch (e) { p = null; }
  if (!p) return '';
  S.qrisAktif = { payload: p, total: total };
  return '<div class="qris" id="qris-kotak" onclick="qrisPenuh()">' + qrGambar(p, 168) + '<div><b>' + rp(total) + '</b><small>Pembeli scan, nominal sudah terisi. Ketuk untuk layar penuh.</small></div></div>' +
    '<div class="waspada" style="margin-top:6px">Simpan nota hanya setelah notifikasi QRIS masuk di HP toko.</div>';
}
function qrisPenuh() {
  const q = S.qrisAktif;
  if (!q) return;
  const d = document.createElement('div');
  d.className = 'qris-layar'; d.id = 'qris-layar';
  d.innerHTML = '<div class="nama">Kokoro Dimsum</div>' + qrGambar(q.payload, Math.min(window.innerWidth * 0.88, window.innerHeight * 0.6)) + '<div class="total">' + rp(q.total) + '</div>' +
    '<p class="kecil">Scan dengan aplikasi apa pun yang berlogo QRIS</p><button class="btn-hijau" onclick="this.parentNode.remove()">Tutup</button>';
  document.body.appendChild(d);
}

// ---------- BAYAR ----------
function metodeKanal(k) {
  return S.m.metode.filter(x => k.harga === 'TOKO' ? x.jenis !== 'PLATFORM' : x.jenis === 'PLATFORM');
}
function promoBoleh(k) {
  // voucher toko: hanya Makan di tempat / Bawa pulang, masih berlaku, jatah belum habis
  if (!k || k.harga !== 'TOKO') return [];
  const h = hariIni();
  return S.m.promo.filter(p => (!p.dari || h >= p.dari) && (!p.sampai || h <= p.sampai) && (p.sisa === null || p.sisa > 0));
}
function bukaBayar() {
  const k = kanalAktif();
  const ms = metodeKanal(k);
  S.bayar = { clientId: idNotaHp(), metode: ms.length === 1 ? ms[0].id : null, promo: '', dibayar: '', noPesanan: '', err: '' };
  renderBayar();
}
function hitungBayar() {
  const t = hitung();
  let diskon = 0;
  if (S.bayar.promo) { const pr = S.m.promo.find(x => x.id === S.bayar.promo); if (pr) diskon = Math.min(pr.nilai, t.total); }
  return { sub: t.sub, fee: t.fee, diskon: diskon, total: t.total - diskon };
}
function renderBayar() {
  const k = kanalAktif(), b = S.bayar, t = hitungBayar();
  const m = S.m.metode.find(x => x.id === b.metode);
  const tunai = m && m.jenis === 'TUNAI';
  let h = '<h3>Bayar</h3><p class="kecil" style="margin:-6px 0 8px">' + esc(k.nama) + '</p>';
  h += '<div class="tot"><span>Subtotal</span><span>' + rp(t.sub) + '</span></div>';
  h += '<div class="tot"><span>Fee box</span><span>' + rp(t.fee) + '</span></div>';
  if (t.diskon) h += '<div class="tot"><span>Voucher / diskon</span><span>-' + rp(t.diskon) + '</span></div>';
  h += '<div class="tot besar"><span>Total dibayar</span><span>' + rp(t.total) + '</span></div>';
  const promos = promoBoleh(k);
  if (promos.length) {
    h += '<label>Voucher influencer / promo</label><select onchange="setBayar(\'promo\',this.value)"><option value="">Tanpa voucher</option>' +
      promos.map(p => '<option value="' + esc(p.id) + '"' + (p.id === b.promo ? ' selected' : '') + '>' + esc(p.nama) + ' (' + rp(p.nilai) + (p.sisa !== null ? ', sisa ' + p.sisa + 'x' : '') + ')</option>').join('') + '</select>';
    if (b.promo) {
      const pr = S.m.promo.find(x => x.id === b.promo);
      const kotor = t.sub + t.fee;
      h += '<p class="kecil">' + (pr && pr.nilai > kotor ? 'Voucher ' + rp(pr.nilai) + ' lebih besar dari belanja ' + rp(kotor) + ': sisa voucher hangus, tidak ada kembalian.' :
        t.total > 0 ? 'Belanja melebihi voucher: kekurangan ' + rp(t.total) + ' dibayar tunai/QRIS.' : 'Lunas dengan voucher.') + '</p>';
    }
  }
  h += '<label>Metode bayar' + (t.total === 0 ? ' (total Rp0: pilih Tunai)' : '') + '</label><div class="pilih">' + metodeKanal(k).map(x =>
    '<button class="' + (x.id === b.metode ? 'aktif' : '') + '" onclick="setBayar(\'metode\',\'' + x.id + '\')">' + esc(x.nama) + '</button>').join('') + '</div>';
  if (m && m.jenis === 'NONTUNAI' && t.total > 0) h += htmlQris(t.total);
  if (k.harga !== 'TOKO') {
    h += '<label>No pesanan ' + esc(k.nama) + ' (opsional)</label><input value="' + esc(b.noPesanan) + '" oninput="S.bayar.noPesanan=this.value">';
  }
  if (tunai) {
    if (t.total === 0 && b.dibayar === '') b.dibayar = '0';
    const dib = Number(b.dibayar) || 0;
    h += '<label>Uang diterima</label><input id="in-dibayar" type="number" inputmode="numeric" value="' + esc(b.dibayar) + '" oninput="S.bayar.dibayar=this.value;updKembali()">';
    h += '<div class="cepat">' + [['Uang pas', t.total], ['10.000', 10000], ['20.000', 20000], ['50.000', 50000], ['100.000', 100000]].map(x =>
      '<button onclick="setBayar(\'dibayar\',' + x[1] + ')">' + x[0] + '</button>').join('') + '</div>';
    h += '<div class="tot besar" style="margin-top:8px"><span>Kembalian</span><span id="kembali">' + (b.dibayar !== '' && dib >= t.total ? rp(dib - t.total) : '-') + '</span></div>';
    h += '<div id="kembali-err" class="err' + (b.dibayar !== '' && dib - t.total >= KEMBALIAN_MAKS ? '' : ' hidden') + '">Kembalian terlalu besar. Cek lagi uang yang diterima.</div>';
  }
  if (b.err) h += '<div class="err">' + esc(b.err) + '</div>';
  const siap = b.metode && (!tunai || uangPasOk(b.dibayar, t.total));
  h += '<div class="aksi"><button class="btn-abu" onclick="tutupModal()">Kembali</button>' +
       '<button class="btn-hijau" id="btn-simpan" ' + (siap && !S.simpan ? '' : 'disabled') + ' onclick="simpan()">' + (S.simpan ? 'Menyimpan...' : 'Simpan nota') + '</button></div>';
  bukaModal(h);
}
function setBayar(k, v) { S.bayar[k] = v; S.bayar.err = ''; renderBayar(); }
/** Uang diterima boleh disimpan: terisi, rupiah bulat, cukup, dan kembalian < Rp100.000 (3g). */
function uangPasOk(v, total) {
  const dib = Number(v);
  return v !== '' && Math.floor(dib) === dib && dib >= total && dib - total < KEMBALIAN_MAKS;
}
function updKembali() {
  const t = hitungBayar(), v = S.bayar.dibayar, dib = Number(v) || 0;
  el('kembali').textContent = v !== '' && dib >= t.total ? rp(dib - t.total) : '-';
  el('kembali-err').classList.toggle('hidden', !(v !== '' && dib - t.total >= KEMBALIAN_MAKS));
  el('btn-simpan').disabled = !uangPasOk(v, t.total) || S.simpan;
}

/**
 * PWA: nota disimpan dulu di HP (IndexedDB), struk langsung bisa dicetak, lalu dikirim ke Sheets di latar.
 * Angka di HP hanya untuk struk & layar; server menghitung ulang semua angka saat nota diterima.
 */
async function simpan() {
  if (S.simpan) return;
  const b = S.shift && S.shift.buka;
  if (!b || !shiftHariIniHp(b)) { tutupModal(); gantiTab('shift'); alert('Shift hari ini belum dibuka.'); return; }
  const idx = {};
  S.keranjang.forEach((x, i) => idx[x.uid] = i);
  const m = S.m.metode.find(x => x.id === S.bayar.metode);
  const k = kanalAktif();
  const t = hitungBayar();
  const input = {
    clientId: S.bayar.clientId, kanal: S.kanal, metode: S.bayar.metode, promo: S.bayar.promo,
    noPesanan: S.bayar.noPesanan, dibayar: m.jenis === 'TUNAI' ? Number(S.bayar.dibayar) : null,
    items: S.keranjang.map(x => ({ sku: x.sku, qty: x.qty, pilihan: x.pilihan, induk: x.induk ? idx[x.induk] : null }))
  };
  const waktu = Date.now();
  const rec = {
    idKlien: S.bayar.clientId, waktuHp: waktu, idShift: b.id, totalHp: t.total, input: input,
    user: { id: S.user.id, nama: S.user.nama }, status: 'ANTRE', idNota: '', error: '', coba: 0,
    ringkas: {
      kanal: k.nama, metode: m.nama, jenisMetode: m.jenis, sub: t.sub, fee: t.fee, diskon: t.diskon, total: t.total,
      voucher: S.bayar.promo ? ((S.m.promo.find(x => x.id === S.bayar.promo) || {}).nama || S.bayar.promo) : '',
      dibayar: m.jenis === 'TUNAI' ? Number(S.bayar.dibayar) : t.total,
      kembalian: m.jenis === 'TUNAI' ? Number(S.bayar.dibayar) - t.total : 0,
      noPesanan: S.bayar.noPesanan,
      baris: S.keranjang.map(x => {
        const p = produk(x.sku), ind = x.induk ? S.keranjang.find(y => y.uid === x.induk) : null;
        return { nama: p.nama, qty: x.qty, harga: harga(p, k), pilihan: x.teksPilihan || '', untuk: ind ? produk(ind.sku).nama : '', addon: !!x.induk };
      })
    }
  };
  rec.struk = buatStruk(rec);
  S.simpan = true; renderBayar();
  try {
    await Antrean.simpan(rec);
  } catch (e) {
    S.simpan = false;
    S.bayar.err = 'Gagal menyimpan di HP: ' + pesanErr(e) + '. Nota BELUM tersimpan. Coba lagi; bila tetap gagal tulis di buku nota darurat.';
    renderBayar();
    return;
  }
  S.simpan = false;
  S.keranjang = [];
  S.kanal = null; // 3g: pembeli berikutnya wajib pilih kanal lagi (Pegangan: langkah 1). Cegah salah fee box.
  if (input.promo) { const p = S.m.promo.find(x => x.id === input.promo); if (p && p.sisa !== null) { p.sisa = Math.max(0, p.sisa - 1); simpanSesiLokal(); } }
  render();
  const N = { id: rec.idKlien, ulang: false, struk: rec.struk, err: '' };
  N.gambar = () => {
    let h = '<div class="info" style="margin-top:0"><b>Nota tersimpan di HP</b><br><span class="kecil">' + esc(rec.idKlien) + ' · dikirim ke Sheets otomatis</span></div>';
    h += '<div class="tot besar"><span>Total</span><span>' + rp(rec.ringkas.total) + '</span></div>';
    if (rec.ringkas.kembalian) h += '<div class="tot besar"><span>Kembalian</span><span>' + rp(rec.ringkas.kembalian) + '</span></div>';
    h += htmlStruk(N);
    h += '<div class="aksi"><button class="btn-abu" onclick="tutupModal()">Nota baru</button></div>';
    bukaModal(h);
  };
  S.strukAktif = N; N.gambar();
  kirimAntrean();
}

// ---------- ANTREAN KIRIM KE SHEETS ----------
let timerKirim = null;
function mulaiPengirim() {
  if (timerKirim) return;
  timerKirim = setInterval(() => { if (S.antre.antre) kirimAntrean(); segarkanShift(); }, 20000);
  window.addEventListener('online', () => { kirimAntrean(); segarkanShift(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { kirimAntrean(); segarkanShift(); } });
  updAntrean();
}
/**
 * Status shift diperbarui diam-diam tiap 2 menit (saat online & aplikasi terbuka).
 * Supaya HP yang terbuka lama tidak memasukkan nota ke shift yang sudah ditutup HP lain
 * (mis. shift kedua di hari yang sama dibuka dari HP owner).
 */
let waktuCekShift = 0;
async function segarkanShift() {
  if (!S.token || !S.user || !navigator.onLine || document.hidden || Date.now() - waktuCekShift < 120000) return;
  waktuCekShift = Date.now();
  try {
    const sh = await panggil('statusShift', S.token);
    if (!sh || !S.user) return;
    S.shift = sh;
    simpanSesiLokal();
    renderShiftInfo();
  } catch (e) { /* offline / server sibuk: coba lagi nanti */ }
}
async function kirimAntrean() {
  try {
    if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
      navigator.serviceWorker.ready.then(r => r.sync && r.sync.register('kirim-nota')).catch(() => {});
    }
    const r = await Antrean.kirimSemua();
    S.kirimInfo = r;
    if (r.gagal) alert(r.gagal + ' nota DITOLAK server. Buka "belum terkirim" untuk melihat alasannya.');
  } catch (e) { S.kirimInfo = { pesan: pesanErr(e) }; }
  updAntrean();
}
async function updAntrean() {
  try { S.antre = await Antrean.hitung(); } catch (e) { }
  renderAntre();
  if (S.tab === 'nota' && el('antre-daftar')) renderDaftarAntre();
}
function renderAntre() {
  const a = S.antre || { antre: 0, gagal: 0 };
  const x = el('antre');
  if (!x) return;
  x.classList.toggle('hidden', !a.antre && !a.gagal);
  x.className = 'antre' + (a.gagal ? ' gagal' : '') + (!a.antre && !a.gagal ? ' hidden' : '');
  x.textContent = (a.antre ? a.antre + ' transaksi belum terkirim' : '') + (a.antre && a.gagal ? ' · ' : '') + (a.gagal ? a.gagal + ' ditolak server' : '') +
    (a.antre ? (!navigator.onLine ? ' (offline)' : S.kirimInfo && S.kirimInfo.pesan ? ' (menunggu internet/server)' : ' (mengirim...)') : '') +
    (a.antre || a.gagal ? ' · ketuk untuk lihat' : '');
}
function lihatAntrean() { gantiTab('nota'); }
async function renderDaftarAntre() {
  const tempat = el('antre-daftar');
  if (!tempat) return;
  let semua = [];
  try { semua = await Antrean.semua(); } catch (e) { tempat.innerHTML = '<div class="err">Gagal membaca HP: ' + esc(pesanErr(e)) + '</div>'; return; }
  const hari = hariIni().replace(/-/g, '');
  const tampil = semua.filter(n => n.status === 'ANTRE' || n.status === 'GAGAL' || tglHp(n.waktuHp) === hari).reverse();
  const belum = tampil.filter(n => n.status === 'ANTRE' || n.status === 'GAGAL');
  let h = '<div class="bar"><b>Nota di HP ini</b><button class="btn-abu" onclick="kirimAntrean()">Kirim sekarang</button></div>';
  h += '<p class="kecil">' + (belum.length ? belum.length + ' belum masuk Sheets.' : 'Semua nota HP ini sudah masuk Sheets.') +
    (S.kirimInfo && S.kirimInfo.pesan && S.antre.antre ? ' Terakhir: ' + esc(S.kirimInfo.pesan) : '') + '</p>';
  h += tampil.length ? tampil.map(n => {
    const st = n.status === 'TERKIRIM' ? '<span class="badge">Terkirim ' + esc(n.idNota.slice(-4)) + '</span>' :
      n.status === 'GAGAL' ? '<span class="badge merah">DITOLAK</span>' :
      n.status === 'DIABAIKAN' ? '<span class="badge">Dicatat manual' + (n.diabaikanOleh ? ' (' + esc(n.diabaikanOleh) + ')' : '') + '</span>' : '<span class="badge kuning">Belum terkirim</span>';
    return '<div class="nota"><div class="atas"><span>' + esc(jamHp(n.waktuHp)) + ' · ' + esc(n.user.nama) + '</span><span>' + rp(n.ringkas.total) + '</span></div>' +
      '<div>' + st + '<span class="badge">' + esc(n.ringkas.kanal) + '</span><span class="badge">' + esc(n.ringkas.metode) + '</span></div>' +
      '<div class="kecil">' + esc(n.ringkas.baris.map(x => x.qty + 'x ' + x.nama).join(', ')) + '</div>' +
      (n.error && (n.status === 'ANTRE' || n.status === 'GAGAL') ? '<div class="kecil" style="color:#7d1814">' + esc(n.error) + '</div>' : '') +
      (n.infoServer ? '<div class="kecil">' + esc(n.infoServer) + '</div>' : '') +
      '<button class="hapus" onclick="cetakLokal(\'' + esc(n.idKlien) + '\')">Cetak ulang struk</button>' +
      (n.status === 'GAGAL' ? '<button class="hapus" onclick="kirimUlangGagal(\'' + esc(n.idKlien) + '\')">Kirim ulang</button>' +
        '<button class="hapus" onclick="abaikanNota(\'' + esc(n.idKlien) + '\')">Sudah dicatat manual</button>' : '') +
      '</div>';
  }).join('') : '<p class="kecil">Belum ada nota dari HP ini hari ini.</p>';
  tempat.innerHTML = h;
}
function tglHp(ms) { return new Date(ms + 7 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, ''); }
function jamHp(ms) { return new Date(ms + 7 * 3600 * 1000).toISOString().slice(11, 16); }
async function kirimUlangGagal(id) {
  if (!confirm('Kirim ulang nota ini? Pastikan masalahnya sudah dibereskan (mis. shift, voucher, menu).')) return;
  await Antrean.cobaLagi(id);
  kirimAntrean();
}
/** Nota DITOLAK yang sudah diinput ulang lewat POS lama / dicatat di buku: berhenti dikirim, tidak menahan tutup shift. */
async function abaikanNota(id) {
  if (!confirm('Tandai nota ini SUDAH DICATAT MANUAL? Nota ini tidak akan dikirim ke Sheets lagi. ' +
    'Lakukan hanya bila nota sudah diinput ulang lewat POS lama atau dicatat owner. Nota tetap tersimpan di HP.')) return;
  await Antrean.abaikan(id, S.user ? S.user.nama : '');
  updAntrean();
}
async function cetakLokal(id) {
  const n = await Antrean.ambil(id);
  if (!n) return;
  const st = buatStruk(n, true);
  const N = { id: id, ulang: true, struk: st, err: '' };
  N.gambar = () => bukaModal('<h3>Cetak ulang struk</h3>' + htmlStruk(N) + '<div class="aksi"><button class="btn-abu" onclick="tutupModal()">Tutup</button></div>');
  S.strukAktif = N; N.gambar();
}

/**
 * Struk 58 mm dibuat di HP, PERSIS sama dengan strukSusun_ di Struk.gs (POS lama), supaya bisa dicetak tanpa internet.
 * Kepala & kaki struk diatur di config.js (KOKORO_TOKO), isinya sama dengan STRUK_KEPALA / STRUK_KAKI di Struk.gs.
 * Nomor nota: nomor HP (N03-...) sampai nota masuk Sheets; cetak ulang setelah terkirim memakai nomor Sheets (OTL01-...).
 */
function buatStruk(n, ulang) {
  const R = n.ringkas, T = window.KOKORO_TOKO || {};
  const feeTa = (S.m && S.m.set && S.m.set.FEE_TA) || 0;
  return strukSusun({
    nota: n.idNota || n.idKlien,
    waktu: (w => w.slice(8, 10) + '/' + w.slice(5, 7) + '/' + w.slice(0, 4) + ' ' + w.slice(11, 16))(new Date(n.waktuHp + 7 * 3600 * 1000).toISOString()),
    kasir: n.user.nama, kanal: R.kanal, noPesanan: R.noPesanan,
    items: R.baris.map(x => ({ nama: x.nama, qty: x.qty, subtotal: x.qty * x.harga, catatan: x.pilihan, addon: x.addon })),
    subtotal: R.sub, fee: R.fee, box: feeTa > 0 ? Math.round(R.fee / feeTa) : 0,
    diskon: R.diskon, namaPromo: R.voucher, total: R.total, metode: R.metode, tunai: R.jenisMetode === 'TUNAI',
    dibayar: R.dibayar, kembalian: R.kembalian, ulang: !!ulang
  }, T);
}
// ----- salinan strukSusun_, strukKiriKanan_, strukBungkus_, strukRp_, strukAscii_ dari Struk.gs -----
function strukSusun(d, T) {
  const W = 32;
  const out = [];
  const tambah = (t, o) => out.push({ t: strukAscii(t), r: (o && o.r) || 'L', b: !!(o && o.b), besar: !!(o && o.besar) });
  const tengah = (t, o) => strukBungkus(t, W).forEach(x => tambah(x, Object.assign({ r: 'C' }, o || {})));
  const garis = () => tambah('-'.repeat(W));
  const kk = (kiri, kanan, o) => strukKiriKanan(kiri, kanan, W).forEach(x => tambah(x, o));
  tambah(T.judul || 'KOKORO DIMSUM', { r: 'C', b: true, besar: true });
  (T.kepala || []).forEach(t => tengah(t));
  if (d.ulang) tengah('*** CETAK ULANG ***', { b: true });
  garis();
  kk('Nota', d.nota);
  kk(d.waktu, d.kasir);
  kk('Pesanan', d.kanal + (d.noPesanan ? ' #' + d.noPesanan : ''));
  garis();
  d.items.forEach(it => {
    const label = (it.addon ? '+ ' : '') + (it.qty > 1 ? it.qty + 'x ' : '') + it.nama;
    kk(label, strukRp(it.subtotal));
    if (it.catatan) strukBungkus(it.catatan, W - 2).forEach(x => tambah('  ' + x));
  });
  garis();
  kk('Subtotal', strukRp(d.subtotal));
  if (d.fee) kk('Box takeaway' + (d.box ? ' (' + d.box + ')' : ''), strukRp(d.fee));
  if (d.diskon) kk(d.namaPromo || 'Diskon', '-' + strukRp(d.diskon));
  kk('TOTAL', strukRp(d.total), { b: true });
  if (d.tunai) { kk('Tunai', strukRp(d.dibayar)); kk('Kembalian', strukRp(d.kembalian)); }
  else kk('Bayar', d.metode);
  garis();
  (T.kaki || []).forEach(t => tengah(t));
  const teks = out.map(x => {
    if (x.r !== 'C') return x.t;
    const pad = Math.max(0, Math.floor((W - x.t.length * (x.besar ? 2 : 1)) / 2));
    return ' '.repeat(pad) + (x.besar ? x.t.split('').join(' ') : x.t);
  }).join('\n');
  return { baris: out, teks: teks };
}
function strukKiriKanan(kiri, kanan, W) {
  kiri = strukAscii(kiri); kanan = strukAscii(kanan);
  if (kanan.length >= W) return strukBungkus(kiri, W).concat(strukBungkus(kanan, W));
  const ruang = W - kanan.length - 1;
  const bk = strukBungkus(kiri, ruang);
  const akhir = bk.pop() || '';
  return bk.concat([akhir + ' '.repeat(W - akhir.length - kanan.length) + kanan]);
}
function strukBungkus(t, W) {
  const hasil = [];
  let baris = '';
  strukAscii(t).split(' ').filter(Boolean).forEach(k => {
    while (k.length > W) {
      if (baris) { hasil.push(baris); baris = ''; }
      hasil.push(k.slice(0, W)); k = k.slice(W);
    }
    if (!k) return;
    if (!baris) baris = k;
    else if (baris.length + 1 + k.length <= W) baris += ' ' + k;
    else { hasil.push(baris); baris = k; }
  });
  if (baris || !hasil.length) hasil.push(baris);
  return hasil;
}
function strukRp(n) {
  const s = String(Math.round(Math.abs(Number(n) || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return (n < 0 ? '-' : '') + s;
}
function strukAscii(t) {
  return String(t === null || t === undefined ? '' : t)
    .replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014]/g, '-')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, '?');
}

// ---------- STRUK (printer thermal 58 mm lewat aplikasi RawBT) ----------
// N = { id, ulang, struk, err, gambar }. gambar() menggambar ulang modal yang memuat struk.
async function siapkanStruk(N) {
  S.strukAktif = N; N.struk = null; N.err = '';
  N.gambar();
  try { N.struk = await panggil('dataStruk', S.token, N.id, N.ulang); }
  catch (e) {
    const msg = pesanErr(e);
    if (msg.indexOf('SESI_HABIS') >= 0) return tanganiErr(e);
    N.err = msg;
  }
  if (S.strukAktif === N) N.gambar(); // modal sudah ditutup: jangan dibuka lagi
}
function ulangStruk() { if (S.strukAktif) siapkanStruk(S.strukAktif); }
function htmlStruk(N) {
  if (N.err) return '<div class="err">Struk gagal disiapkan: ' + esc(N.err) + '</div><div class="aksi"><button class="btn-abu" onclick="ulangStruk()">Coba lagi</button></div>';
  if (!N.struk) return '<p class="kecil">Menyiapkan struk...</p>';
  // Tautan disiapkan dulu, lalu DIKETUK kasir (Chrome hanya membuka aplikasi dari ketukan langsung).
  const url = esc(urlRawbt(escpos(N.struk.baris)));
  return '<div class="aksi"><a class="tombol btn-utama" target="_top" href="' + url + '">Cetak struk</a></div>' +
    '<p class="kecil">Struk tidak keluar? <a target="_blank" href="' + url + '">Cetak cara 2</a></p>' +
    '<details><summary class="kecil">Lihat isi struk</summary><div class="struk">' + esc(N.struk.teks) + '</div></details>';
}
function cetakUlang(id) {
  const N = { id: id, ulang: true, struk: null, err: '' };
  N.gambar = () => bukaModal('<h3>Cetak ulang struk ' + esc(id.slice(-4)) + '</h3>' + htmlStruk(N) +
    '<div class="aksi"><button class="btn-abu" onclick="tutupModal()">Tutup</button></div>');
  siapkanStruk(N);
}
/** Baris struk -> perintah printer ESC/POS (base64). */
function escpos(baris) {
  const b = [0x1B, 0x40]; // reset printer
  baris.forEach(x => {
    b.push(0x1B, 0x61, x.r === 'C' ? 1 : x.r === 'R' ? 2 : 0); // rata
    b.push(0x1B, 0x45, x.b ? 1 : 0);                            // tebal
    b.push(0x1D, 0x21, x.besar ? 0x11 : 0);                     // ukuran 2x
    for (let i = 0; i < x.t.length; i++) { const c = x.t.charCodeAt(i); b.push(c >= 32 && c < 127 ? c : 63); }
    b.push(0x0A);
  });
  b.push(0x1B, 0x45, 0, 0x1D, 0x21, 0, 0x1B, 0x61, 0, 0x1B, 0x64, 4); // normal lagi, dorong kertas 4 baris
  let s = '';
  b.forEach(c => { s += String.fromCharCode(c); });
  return btoa(s);
}
function urlRawbt(b64) { return 'intent:base64,' + b64 + '#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;'; }

// ---------- NOTA HARI INI ----------
async function muatNota() {
  el('nota-isi').className = 'kartu';
  el('nota-isi').innerHTML = '<div id="antre-daftar"></div><div id="nota-server"><p class="kecil">Memuat nota di Sheets...</p></div>';
  renderDaftarAntre();
  try {
    const r = await panggil('daftarNota', S.token);
    S.notaHari = r;
    const ok = r.nota.filter(n => n.status === 'SELESAI');
    let h = '<div class="bar"><span></span><button class="btn-abu" onclick="muatNota()">Muat ulang</button></div>';
    h += '<p class="kecil">' + ok.length + ' nota</p>';
    h += r.nota.length ? r.nota.map(n =>
      '<div class="nota ' + (n.status !== 'SELESAI' ? 'batal' : '') + '"><div class="atas"><span>' + esc(n.jam) + ' · ' + esc(n.id.slice(-4)) + '</span><span>' + rp(n.total) + '</span></div>' +
      '<div><span class="badge">' + esc(n.kanal) + '</span><span class="badge">' + esc(n.metode) + '</span>' +
      (n.voucher ? '<span class="badge">' + esc(n.voucher) + ' -' + rp(n.diskon) + '</span>' : '') +
      (n.status !== 'SELESAI' ? '<span class="badge">BATAL: ' + esc(n.alasan) + '</span>' : '') + '</div>' +
      '<div class="kecil">' + esc(n.isi) + '</div>' +
      (n.status === 'SELESAI' ? '<button class="hapus" onclick="cetakUlang(\'' + n.id + '\')">Cetak ulang struk</button>' : '') +
      (r.bolehBatal && n.status === 'SELESAI' ? '<button class="hapus" onclick="formBatal(\'' + n.id + '\')">Batalkan nota</button>' : '') +
      '</div>').join('') : '<p class="kecil">Belum ada nota hari ini.</p>';
    if (!r.bolehBatal) h += '<p class="kecil">Nota salah? Laporkan nomor nota ke owner untuk dibatalkan, lalu input ulang yang benar.</p>';
    el('nota-server').innerHTML = '<h4>Nota di Sheets (semua HP)</h4>' + h;
  } catch (e) { el('nota-server').innerHTML = '<div class="err">Nota di Sheets tidak bisa dimuat: ' + esc(pesanErr(e)) + '</div>'; }
}
function formBatal(id) {
  const n = S.notaHari.nota.find(x => x.id === id);
  bukaModal('<h3>Batalkan nota ' + esc(id) + '?</h3><p>' + rp(n.total) + ' · ' + esc(n.metode) + '<br><span class="kecil">' + esc(n.isi) + '</span></p>' +
    '<label>Alasan batal</label><input id="in-alasan" placeholder="contoh: salah input, harusnya Mentai 6">' +
    '<div id="batal-err" class="err hidden"></div>' +
    '<div class="aksi"><button class="btn-abu" onclick="tutupModal()">Kembali</button><button class="btn-utama" onclick="kirimBatal(\'' + id + '\')">Batalkan nota</button></div>');
}
async function kirimBatal(id) {
  const alasan = el('in-alasan').value.trim();
  if (alasan.length < 5) { tanganiErr(new Error('Tulis alasan (minimal 5 huruf).'), el('batal-err')); return; }
  loading(true);
  try { const info = await panggil('batalNota', S.token, id, alasan); tutupModal(); alert(info); muatNota(); muatUlangDiam(); }
  catch (e) { tanganiErr(e, el('batal-err')); }
  loading(false);
}
async function muatUlangDiam() { try { const r = await panggil('muatMaster', S.token, false); S.m = r.master; S.shift = r.shift; simpanSesiLokal(); } catch (e) {} }

// ---------- SHIFT & KAS ----------
async function renderShift() {
  const b = S.shift && S.shift.buka;
  if (!b) {
    const t = S.shift && S.shift.terakhir;
    let h = '<b>Buka shift</b><p class="kecil">Buka shift sebelum toko buka pukul 13.00, bukan saat pembeli pertama datang. Hitung uang di laci dulu.</p>';
    if (t) h += '<p class="kecil">Kas akhir shift terakhir (' + esc(t.id) + '): <b>' + rp(t.kasFisik) + '</b></p>';
    h += '<label>Kas awal (uang di laci sekarang)</label><input id="in-kasawal" type="number" inputmode="numeric" oninput="cekKasAwal()">';
    h += '<div id="kasawal-beda" class="hidden"><label>Kas awal beda dengan kas akhir terakhir. Alasannya?</label><input id="in-kasawal-cat"></div>';
    h += '<div id="shift-err" class="err hidden"></div>';
    h += '<div class="aksi"><button class="btn-hijau" onclick="kirimBukaShift()">Buka shift</button></div>';
    el('shift-isi').innerHTML = h;
    return;
  }
  el('shift-isi').innerHTML = '<p class="kecil">Memuat ringkasan...</p>';
  try { S.rk = await panggil('ringkasanShift', S.token); }
  catch (e) { tanganiErr(e, el('shift-isi')); return; }
  const rk = S.rk;
  const lama = !shiftHariIniHp(b);
  let h = '<b>Shift ' + esc(rk.id) + '</b>';
  if (lama) h += '<div class="err">Ini shift hari sebelumnya yang lupa ditutup. Hitung uang di laci lalu tekan <b>Tutup shift</b>. Setelah itu buka shift baru untuk hari ini.</div>';
  h += '<div class="tot"><span>Kas awal</span><span>' + rp(rk.kasAwal) + '</span></div>';
  if (!rk.buta) {
    h += '<div class="tot"><span>+ Penjualan tunai</span><span>' + rp(rk.tunai) + '</span></div>';
    h += '<div class="tot"><span>- Pengeluaran dari laci</span><span>' + rp(rk.pengeluaran) + '</span></div>';
    if (rk.daftarMutasi.length) h += '<div class="tot"><span>Tarik tunai via QRIS</span><span>' + rp(rk.mutasiLaci) + '</span></div>';
    h += '<div class="tot besar"><span>Uang di laci seharusnya</span><span>' + rp(rk.kasSebelumSetor) + '</span></div>';
    h += '<p class="kecil">QRIS penjualan ' + rp(rk.nontunai) + (rk.mutasiQris ? ' + tarik tunai ' + rp(rk.mutasiQris) : '') + ' · GoFood ' + rp(rk.platform) + '</p>';
  } else {
    h += '<p class="kecil">Uang di laci dihitung saat tutup shift. Catat setiap uang keluar/masuk laci di tombol bawah.</p>';
  }
  h += '<p class="kecil">' + rk.jumlahNota + ' nota' + (rk.jumlahBatal ? ' · ' + rk.jumlahBatal + ' batal' : '') + '</p>';
  if (rk.daftarPengeluaran.length) h += '<p class="kecil">Pengeluaran: ' + rk.daftarPengeluaran.map(p => esc(p.kategori) + ' ' + rp(p.nominal) + ' (' + esc(p.catatan) + ')').join('; ') + '</p>';
  if (rk.daftarMutasi.length) h += '<p class="kecil">Tarik tunai QRIS: ' + rk.daftarMutasi.map(x => (x.jenis === 'TUKAR_QRIS' ? '' : esc(x.nama) + ' ') + rp(x.nominal) + ' (' + esc(x.catatan) + ')').join('; ') + '</p>';
  if (!lama) h += '<div class="aksi"><button class="btn-abu" onclick="formPengeluaran()">Catat pengeluaran laci</button>' +
       '<button class="btn-abu" onclick="formMutasi()">Tarik tunai QRIS</button></div>';
  h += '<div class="aksi" style="margin-top:10px"><button class="btn-utama" onclick="formTutup()">Tutup shift</button></div>';
  el('shift-isi').innerHTML = h;
}
function cekKasAwal() {
  const t = S.shift && S.shift.terakhir;
  const v = el('in-kasawal').value;
  el('kasawal-beda').classList.toggle('hidden', !(t && v !== '' && Number(v) !== t.kasFisik));
}
async function kirimBukaShift() {
  const v = el('in-kasawal').value;
  if (v === '') { tanganiErr(new Error('Isi kas awal.'), el('shift-err')); return; }
  const cat = el('in-kasawal-cat') ? el('in-kasawal-cat').value : '';
  loading(true);
  try { S.shift = await panggil('bukaShift', S.token, Number(v), cat); simpanSesiLokal(); gantiTab('kasir'); }
  catch (e) { tanganiErr(e, el('shift-err')); }
  loading(false);
}
function formPengeluaran() {
  S.idPeng = idAcak();
  let h = '<h3>Pengeluaran dari laci</h3><p class="kecil">Hanya uang tunai yang diambil dari laci kasir untuk membeli sesuatu. Simpan notanya dan foto ke grup.' +
    (S.shift.batasPengeluaran ? ' Di atas ' + rp(S.shift.batasPengeluaran) + ': WA owner, owner yang mencatat.' : '') + '</p>';
  h += '<label>Kategori</label><select id="in-kat">' + S.shift.kategori.map(k => '<option>' + esc(k) + '</option>').join('') + '</select>';
  h += '<label>Nominal</label><input id="in-nom" type="number" inputmode="numeric">';
  h += '<label>Untuk apa</label><input id="in-cat" placeholder="contoh: es batu 2 bungkus">';
  h += '<div id="peng-err" class="err hidden"></div>';
  h += '<div class="aksi"><button class="btn-abu" onclick="tutupModal()">Batal</button><button class="btn-utama" onclick="kirimPengeluaran()">Simpan</button></div>';
  bukaModal(h);
}
async function kirimPengeluaran() {
  loading(true);
  try {
    await panggil('catatPengeluaran', S.token, { clientId: S.idPeng, kategori: el('in-kat').value, nominal: Number(el('in-nom').value), catatan: el('in-cat').value });
    tutupModal(); renderShift();
  } catch (e) { tanganiErr(e, el('peng-err')); }
  loading(false);
}
// Tarik tunai via QRIS: transfer QRIS ke kedai, ambil tunai yang sama dari laci
function formMutasi() {
  if (!S.shift.mutasiSiap) { alert('Fitur tarik tunai belum disiapkan owner. Sementara catat di kertas dan WA owner.'); return; }
  S.mut = { id: idAcak(), jenis: 'TUKAR_QRIS' };
  renderMutasi();
}
function renderMutasi() {
  let h = '<h3>Tarik tunai via QRIS</h3>';
  h += '<p class="kecil">Orang (termasuk Nuha) transfer lewat QRIS kedai, lalu mengambil uang tunai yang sama dari laci.</p>';
  h += '<div class="waspada">Lihat notifikasi QRIS masuk di HP toko DULU. Belum masuk = jangan serahkan uang.</div>';
  if (!owner()) h += '<p class="kecil">Lebih dari Rp200.000: WA owner dulu, owner yang mencatat.</p>';
  h += '<label>Nominal (Rp)</label><input id="mut-nom" type="number" inputmode="numeric">';
  h += '<label>Nama orang + jam notifikasi QRIS</label><input id="mut-cat" placeholder="contoh: Nuha, QRIS masuk 15.20">';
  h += '<div id="mut-err" class="err hidden"></div>';
  h += '<div class="aksi"><button class="btn-abu" onclick="tutupModal()">Batal</button><button class="btn-utama" onclick="kirimMutasi()">Simpan</button></div>';
  bukaModal(h);
}
async function kirimMutasi() {
  loading(true);
  try {
    await panggil('catatMutasi', S.token, { clientId: S.mut.id, jenis: S.mut.jenis, nominal: Number(el('mut-nom').value), catatan: el('mut-cat').value });
    tutupModal(); renderShift();
  } catch (e) { tanganiErr(e, el('mut-err')); }
  loading(false);
}
/**
 * 3g: sebelum menghitung uang, kasir menjawab "Ada uang keluar dari laci yang belum dicatat?".
 * Kasus 2/12 (LPG Rp20.000) dan 5/12 (minum influencer Rp6.000, tukar tunai Rp95.000): uang keluar tidak dicatat di POS.
 * Ada = langsung ke Catat pengeluaran laci / Tarik tunai QRIS. Tidak ada = lanjut hitung uang (jawaban dicatat di Catatan shift).
 */
function formTutup() {
  const rk = S.rk;
  if (!rk) { renderShift(); return; }
  S.cekLaci = '';
  if (!shiftHariIniHp(S.shift && S.shift.buka)) { formTutupHitung(); return; } // shift kemarin: pengeluaran tidak bisa dicatat lagi
  let h = '<p class="langkah">Tutup shift · langkah 1 dari 2</p><h3>Ada uang keluar dari laci yang belum dicatat?</h3>';
  h += '<p class="kecil">Contoh: beli gas, es batu, gula, minum tamu; tukar/tarik tunai lewat QRIS; uang diambil siapa pun.</p>';
  const sudah = rk.daftarPengeluaran.map(p => esc(p.kategori) + ' ' + rp(p.nominal) + ' (' + esc(p.catatan) + ')')
    .concat(rk.daftarMutasi.map(x => 'Tarik tunai QRIS ' + rp(x.nominal) + ' (' + esc(x.catatan) + ')'));
  h += '<b>Sudah dicatat hari ini:</b>' + (sudah.length ? '<ul class="daftar-cek kecil">' + sudah.map(x => '<li>' + x + '</li>').join('') + '</ul>' : '<p class="kecil">Belum ada.</p>');
  h += '<div class="pilih1">' +
    '<button onclick="tutupModal();formPengeluaran()">Ada, belanja dari laci<small>Buka Catat pengeluaran laci</small></button>' +
    '<button onclick="tutupModal();formMutasi()">Ada, tarik tunai QRIS<small>Buka Tarik tunai QRIS</small></button>' +
    '</div>';
  h += '<div class="aksi"><button class="btn-abu" onclick="tutupModal()">Kembali</button><button class="btn-hijau" onclick="S.cekLaci=\'TIDAK_ADA\';formTutupHitung()">Tidak ada, lanjut</button></div>';
  bukaModal(h);
}
function formTutupHitung() {
  const rk = S.rk;
  let h = (S.cekLaci ? '<p class="langkah">Tutup shift · langkah 2 dari 2</p>' : '') + '<h3>Tutup shift ' + esc(rk.id) + '</h3>';
  if (!rk.buta) h += '<div class="tot besar"><span>Uang di laci seharusnya</span><span>' + rp(rk.kasSebelumSetor) + '</span></div>';
  else h += '<p class="kecil">Hitung SEMUA uang di laci dengan teliti. Pisahkan uang setor, lalu hitung sisanya.</p>';
  h += '<label>Uang disetor ke owner</label><input id="in-setor" type="number" inputmode="numeric" value="0" oninput="hitungSelisih()">';
  h += '<label>Kas fisik: hitung uang yang TERSISA di laci setelah setor</label><input id="in-fisik" type="number" inputmode="numeric" oninput="hitungSelisih()">';
  if (!rk.buta) {
    h += '<div class="tot"><span>Sisa seharusnya</span><span id="sisa-harus">-</span></div>';
    h += '<div class="tot besar"><span>Selisih</span><span id="selisih">-</span></div>';
  }
  h += '<div id="selisih-cat" class="hidden"><label>Kas selisih. Jelaskan kenapa (jangan ditutup uang pribadi)</label><input id="in-tutup-cat"></div>';
  h += '<div id="tutup-err" class="err hidden"></div>';
  h += '<div class="aksi"><button class="btn-abu" onclick="tutupModal()">Kembali</button><button class="btn-utama" onclick="kirimTutup()">Tutup shift</button></div>';
  bukaModal(h);
  hitungSelisih();
}
function hitungSelisih() {
  if (S.rk.buta) return;
  const setor = Number(el('in-setor').value) || 0;
  const harus = S.rk.kasSebelumSetor - setor;
  el('sisa-harus').textContent = rp(harus);
  const f = el('in-fisik').value;
  if (f === '') { el('selisih').textContent = '-'; el('selisih-cat').classList.add('hidden'); return; }
  const sel = Number(f) - harus;
  el('selisih').textContent = (sel > 0 ? '+' : '') + rp(sel);
  el('selisih-cat').classList.toggle('hidden', sel === 0);
}
async function kirimTutup() {
  const f = el('in-fisik').value;
  el('tutup-err').classList.add('hidden');
  if (f === '') { tanganiErr(new Error('Isi kas fisik.'), el('tutup-err')); return; }
  loading(true);
  await kirimAntrean();
  loading(false);
  const idShift = S.rk && S.rk.id;
  const sisa = (await Antrean.semua()).filter(n => (n.status === 'ANTRE' || n.status === 'GAGAL') && n.idShift === idShift);
  if (sisa.length) {
    tanganiErr(new Error(sisa.length + ' nota shift ini belum masuk Sheets (' + (sisa.some(n => n.status === 'GAGAL') ? 'ada yang DITOLAK: cek tab Nota hari ini, kirim ulang atau tandai sudah dicatat manual' : 'cek internet') + '). Shift belum bisa ditutup supaya hitungan kas benar.'), el('tutup-err'));
    return;
  }
  if (!confirm('Tutup shift sekarang? Setelah ditutup, kasir tidak bisa input nota sampai shift baru dibuka.')) return;
  loading(true);
  try {
    const r = await panggil('tutupShift', S.token, { setor: Number(el('in-setor').value) || 0, kasFisik: Number(f), catatan: el('in-tutup-cat').value, cekLaci: S.cekLaci || '' });
    S.shift = await panggil('statusShift', S.token);
    simpanSesiLokal();
    if (r.buta) { bukaModal('<h3>Shift ' + esc(r.id) + ' ditutup</h3><div class="tot"><span>Setor ke owner</span><span>' + rp(r.setor) + '</span></div>' +
      '<div class="tot"><span>Kas tersisa</span><span>' + rp(r.kasFisik) + '</span></div><p class="kecil">Hasil hitungan dicek owner.</p>' +
      '<div class="aksi"><button class="btn-utama" onclick="tutupModal();gantiTab(\'shift\')">OK</button></div>'); loading(false); return; }
    bukaModal('<h3>Shift ' + esc(r.id) + ' ditutup</h3>' +
      '<div class="tot"><span>Penjualan tunai</span><span>' + rp(r.ringkasan.tunai) + '</span></div>' +
      '<div class="tot"><span>QRIS</span><span>' + rp(r.ringkasan.nontunai) + '</span></div>' +
      '<div class="tot"><span>GoFood</span><span>' + rp(r.ringkasan.platform) + '</span></div>' +
      (r.ringkasan.daftarMutasi.length ? '<div class="tot"><span>Tarik tunai via QRIS</span><span>' + rp(r.ringkasan.mutasiLaci) + '</span></div>' : '') +
      '<div class="tot"><span>Setor ke owner</span><span>' + rp(r.setor) + '</span></div>' +
      '<div class="tot"><span>Kas tersisa</span><span>' + rp(r.kasFisik) + '</span></div>' +
      '<div class="tot besar"><span>Selisih</span><span>' + rp(r.selisih) + '</span></div>' +
      '<div class="aksi"><button class="btn-utama" onclick="tutupModal();gantiTab(\'shift\')">OK</button></div>');
  } catch (e) {
    const msg = pesanErr(e);
    if (msg.indexOf('SELISIH:') === 0) {
      el('selisih-cat').classList.remove('hidden');
      tanganiErr(new Error(msg.split('|').slice(1).join('|')), el('tutup-err'));
    } else tanganiErr(e, el('tutup-err'));
  }
  loading(false);
}

// ---------- VOUCHER INFLUENCER (owner/manager) ----------
async function muatVoucher() {
  el('voucher-isi').innerHTML = '<p class="kecil">Memuat...</p>';
  try { S.vc = await panggil('daftarVoucher', S.token); S.vcId = idAcak(); renderVoucher(); }
  catch (e) { el('voucher-isi').innerHTML = ''; tanganiErr(e); }
}
function renderVoucher() {
  const D = S.vc;
  let h = '<b>Buat voucher influencer</b><p class="kecil">Nominal bebas per influencer. Kasir hanya memilih nama voucher, tidak bisa mengetik nominal. Dicatat sebagai biaya iklan.</p>';
  h += '<label>Nama influencer / akun</label><input id="vc-nama" placeholder="contoh: @kulinersidoarjo">';
  h += '<label>Nilai voucher (Rp)</label><input id="vc-nilai" type="number" inputmode="numeric" placeholder="50000">';
  h += '<div class="cepat">' + [50000, 75000, 100000, 150000].map(v => '<button onclick="el(\'vc-nilai\').value=' + v + '">' + v.toLocaleString('id-ID') + '</button>').join('') + '</div>';
  h += '<label>Boleh dipakai berapa kali</label><input id="vc-maks" type="number" inputmode="numeric" value="1">';
  h += '<label>Berlaku sampai (kosongkan = tanpa batas tanggal)</label><input id="vc-sampai" type="date" value="' + geserHari(14) + '">';
  h += '<label>Catatan (opsional)</label><input id="vc-cat" placeholder="contoh: konten TikTok 1 video + 3 story">';
  h += '<div id="vc-err" class="err hidden"></div>';
  h += '<div class="aksi"><button class="btn-hijau" onclick="kirimVoucher()">Buat voucher</button></div>';
  const T = D.bulanIni;
  h += '<h4>Bulan ' + esc(D.bulan) + '</h4><p class="kecil">' + T.pakai + 'x dipakai · nilai voucher ' + rp(T.nilai) + ' · perkiraan biaya bahan ' + rp(T.biayaBahan) +
    ' · uang tambahan dari influencer ' + rp(T.bayar) + '</p>';
  h += '<h4>Daftar voucher</h4>';
  h += D.voucher.length ? D.voucher.map(v =>
    '<div class="nota"><div class="atas"><span>' + esc(v.nama) + '</span><span>' + rp(v.nilai) + '</span></div>' +
    '<div><span class="badge">' + esc(v.id) + '</span><span class="badge">' + esc(v.status) + '</span><span class="badge">dipakai ' + v.pakai + (v.maks ? '/' + v.maks : '') + 'x</span>' +
    (v.sampai ? '<span class="badge">s.d. ' + esc(v.sampai.split('-').reverse().join('/')) + '</span>' : '') + '</div>' +
    (v.pakai ? '<div class="kecil">Terpakai ' + rp(v.nilaiTerpakai) + ' · bahan ±' + rp(v.biayaBahan) + ' · bayar tambahan ' + rp(v.bayarTambahan) + '</div>' : '') +
    (v.status === 'AKTIF' || v.status === 'BELUM BERLAKU' ? '<button class="hapus" onclick="matikanVoucher(\'' + esc(v.id) + '\')">Nonaktifkan</button>' : '') +
    '</div>').join('') : '<p class="kecil">Belum ada voucher.</p>';
  el('voucher-isi').innerHTML = h;
}
async function kirimVoucher() {
  el('vc-err').classList.add('hidden');
  const data = { clientId: S.vcId, nama: el('vc-nama').value, nilai: Number(el('vc-nilai').value), maks: Number(el('vc-maks').value) || 1,
    sampai: el('vc-sampai').value, catatan: el('vc-cat').value };
  if (!confirm('Buat voucher ' + data.nama + ' senilai ' + rp(data.nilai) + ', ' + data.maks + 'x pakai?')) return;
  loading(true);
  try {
    const r = await panggil('buatVoucher', S.token, data);
    loading(false);
    alert(r.pesan + '\nKasir: pilih "' + r.nama + '" di kotak Voucher saat bayar (Makan di tempat / Bawa pulang).');
    await muatUlangDiam();
    muatVoucher();
  } catch (e) { loading(false); tanganiErr(e, el('vc-err')); }
}
async function matikanVoucher(id) {
  if (!confirm('Nonaktifkan voucher ' + id + '? Kasir tidak bisa memakainya lagi.')) return;
  loading(true);
  try { S.vc = await panggil('nonaktifVoucher', S.token, id); renderVoucher(); await muatUlangDiam(); }
  catch (e) { tanganiErr(e); }
  loading(false);
}

// ---------- LAPORAN (owner/manager) ----------
async function muatLaporan() {
  el('lap-isi').innerHTML = '<p class="kecil">Memuat...</p>';
  try { renderLaporan(await panggil('laporanHarian', S.token, el('lap-tgl').value)); }
  catch (e) { el('lap-isi').innerHTML = ''; tanganiErr(e); }
}
async function kirimLap() {
  loading(true);
  try { alert(await panggil('kirimLaporan', S.token, el('lap-tgl').value)); } catch (e) { tanganiErr(e); }
  loading(false);
}
async function kirimRekapMinggu() {
  loading(true);
  try { alert(await panggil('kirimRekap', S.token, el('lap-tgl').value)); } catch (e) { tanganiErr(e); }
  loading(false);
}
function baris(a, b, tebal) { return '<div class="tot' + (tebal ? ' besar' : '') + '"><span>' + a + '</span><span>' + b + '</span></div>'; }
function renderLaporan(L) {
  let h = '<b>' + esc(L.hari) + ' ' + esc(L.tanggal.split('-').reverse().join('/')) + '</b>';
  h += baris('Uang masuk', rp(L.uangMasuk), true);
  h += '<p class="kecil">' + L.jumlahNota + ' nota · ' + L.dimsum + ' pcs dimsum · rata-rata ' + rp(L.rataNota) + '/nota' + (L.jumlahBatal ? ' · ' + L.jumlahBatal + ' batal' : '') + '</p>';
  h += baris('Tunai', rp(L.tunai)) + baris('QRIS', rp(L.nontunai)) + baris('GoFood (kotor)', rp(L.platform));
  h += '<div class="waspada">Cek QRIS: harus masuk rekening <b>' + rp(L.qrisRekening) + '</b>' + (L.qrisTukar ? ' (penjualan ' + rp(L.nontunai) + ' + tarik tunai ' + rp(L.qrisTukar) + ')' : '') + '. Cocokkan dengan mutasi/aplikasi QRIS.</div>';
  h += '<h4>Laba kotor</h4>';
  h += baris('Penjualan kotor (termasuk fee box ' + rp(L.fee) + ')', rp(L.penjualanKotor));
  if (L.diskonPenjualan) h += baris('- Diskon', rp(L.diskonPenjualan));
  h += baris('- HPP (food cost ' + Math.round(L.foodCost * 100) + '%)', rp(L.hpp));
  if (L.komisi) h += baris('- Komisi GoFood', rp(L.komisi));
  h += baris('Laba kotor', rp(L.labaKotor), true);
  if (L.biayaPromosi) h += baris('- Voucher influencer (biaya iklan)', rp(L.biayaPromosi)) + baris('Setelah voucher', rp(L.labaSetelahPromosi), true);
  if (L.voucher.length) h += '<p class="kecil">' + L.voucher.map(v => esc(v.nama) + ' ' + rp(v.nilai) + ' (nota ' + esc(v.id.slice(-4)) + (v.bayar ? ', bayar tambahan ' + rp(v.bayar) : '') + ')').join('<br>') + '</p>';
  h += '<h4>Per kanal</h4>' + L.kanal.map(k => baris(esc(k.nama) + ' (' + k.nota + ')', rp(k.total))).join('');
  h += '<h4>Terjual per menu</h4><table class="lap"><tr><th>Menu</th><th>Qty</th><th>Omzet</th><th>Margin</th></tr>' +
    L.menu.map(x => '<tr><td>' + esc(x.nama) + '</td><td>' + x.qty + '</td><td>' + rp(x.omzet) + '</td><td>' + rp(x.margin) + '</td></tr>').join('') + '</table>';
  h += '<h4>Kas</h4>' + (L.shift.length ? L.shift.map(s => '<p class="kecil">' + esc(s.id) + ': awal ' + rp(s.kasAwal) +
    (s.tutup ? ', pengeluaran ' + rp(s.pengeluaran) + ', setor ' + rp(s.setor) + ', sisa ' + rp(s.kasFisik) + ', <b>selisih ' + rp(s.selisih) + '</b>' : ' <b>(belum ditutup)</b>') +
    (s.catatan ? '<br>' + esc(s.catatan) : '') + '</p>').join('') : '<p class="kecil">Tidak ada shift.</p>');
  if (L.mutasi.length) h += '<h4>Tarik tunai via QRIS</h4>' + L.mutasi.map(x => '<p class="kecil">' + esc(x.nama) + ' ' + rp(x.nominal) + ' (laci ' + rp(x.laci) + (x.qris ? ', QRIS +' + rp(x.qris) : '') + '): ' + esc(x.catatan) + '</p>').join('');
  if (L.batal.length) h += '<h4>Nota batal</h4>' + L.batal.map(b => '<p class="kecil">' + esc(b.id) + ' ' + rp(b.total) + ': ' + esc(b.alasan) + '</p>').join('');
  const B = L.banding;
  if (B.stok) {
    const st = B.stok, cocok = st.fisik === st.seharusnya;
    h += '<h4>Stok dimsum freezer (pcs)</h4>';
    h += baris('Stok laporan ' + esc(st.tglKemarin.split('-').reverse().join('/')), st.kemarin) + baris('+ Dimsum masuk', st.masuk) +
      baris('- Terjual (POS)', st.terjual) + baris('- Rusak/dibuang', st.rusak) + baris('Seharusnya', st.seharusnya, true) +
      baris('Dihitung Nuha', st.fisik, true) + (cocok ? '<p class="kecil">Cocok.</p>' : '<div class="err">Selisih ' + (st.fisik - st.seharusnya) + ' pcs.</div>');
  }
  h += '<h4>Banding POS vs Form Nuha</h4>';
  if (!B.ada) h += '<p class="kecil">Form untuk tanggal ini belum masuk.</p>';
  else {
    h += '<p class="kecil">' + (B.beda ? B.beda + ' angka beda (merah).' : 'Semua cocok.') + ' Kiriman form: ' + esc(B.kirim) + '</p>';
    h += '<table class="lap"><tr><th></th><th>POS</th><th>Form</th></tr>' + B.baris.map(x =>
      '<tr class="' + (x.cocok ? '' : 'beda') + '"><td>' + esc(x.nama) + '</td><td>' + x.pos.toLocaleString('id-ID') + '</td><td>' + x.form.toLocaleString('id-ID') + '</td></tr>').join('') + '</table>';
  }
  const U = L.bulan;
  if (U) {
    h += '<h4>Bulan ini (data POS)</h4>' + baris('Uang masuk', rp(U.omzet)) + baris('Hari buka', U.hari) + baris('Rata pcs/hari (BEP ' + U.bep + ')', U.rataPcs) +
      baris('Target ' + rp(U.target), (U.target ? Math.round(U.omzet / U.target * 100) : 0) + '%') + baris('Perkiraan sebulan (' + U.hariBuka + ' hari)', rp(U.perkiraan));
    if (U.bonus) h += '<h4>Bonus Nuha ' + esc(U.bulanLabel || '') + ' (sementara)</h4>' + baris('Dimsum tanpa nota voucher', U.bonus.pcs + ' pcs') +
      baris('Hari ramai (≥200 pcs)', U.bonus.hariRamai + ' hari') + baris('Hitungan hari ramai', rp(U.bonus.hariRp)) + baris('Hitungan bulanan', rp(U.bonus.bulanRp)) +
      baris('Dibayar (yang lebih besar)', rp(U.bonus.dibayar), true);
    if (U.omzet > U.pbjt) h += '<div class="err">Omzet bulan ini lewat Rp10 juta: wajib urus PBJT (pajak restoran) Sidoarjo.</div>';
    else if (U.perkiraan > U.pbjt) h += '<div class="waspada">Perkiraan sebulan di atas Rp10 juta (ambang PBJT Sidoarjo).</div>';
  }
  el('lap-isi').innerHTML = h;
}

// ---------- BELANJA BAHAN (owner/manager) ----------
async function muatBelanja() {
  el('belanja-isi').innerHTML = '<p class="kecil">Memuat...</p>';
  try { S.belanja = await panggil('daftarBahan', S.token); S.belanjaId = idAcak(); renderBelanja(); }
  catch (e) { el('belanja-isi').innerHTML = ''; tanganiErr(e); }
}
function renderBelanja() {
  const D = S.belanja;
  const kat = {};
  D.bahan.forEach(b => (kat[b.kategori] = kat[b.kategori] || []).push(b));
  let h = '<b>Belanja bahan</b><p class="kecil">Untuk bahan yang dibeli owner. Harga di HPP ikut diperbarui otomatis.</p>';
  h += '<label>Bahan</label><select id="bl-bahan" onchange="hitBeli()"><option value="">Pilih bahan</option>' + Object.keys(kat).sort().map(k =>
    '<optgroup label="' + esc(k) + '">' + kat[k].map(b => '<option value="' + esc(b.id) + '">' + esc(b.nama) + ' (' + esc(b.satuan) + ')</option>').join('') + '</optgroup>').join('') + '</select>';
  h += '<label>Jumlah beli <span id="bl-sat"></span></label><input id="bl-qty" type="number" inputmode="decimal" oninput="hitBeli()">';
  h += '<label>Total bayar (Rp)</label><input id="bl-total" type="number" inputmode="numeric" oninput="hitBeli()">';
  h += '<label>Ongkir (Rp, kalau ada)</label><input id="bl-ongkir" type="number" inputmode="numeric" value="0" oninput="hitBeli()">';
  h += '<label>Beli di (pemasok/toko)</label><input id="bl-pemasok" list="bl-daftar-pemasok"><datalist id="bl-daftar-pemasok">' +
    D.pemasok.map(p => '<option value="' + esc(p) + '">').join('') + '</datalist>';
  h += '<label>Dibayar dari</label><select id="bl-dari"><option value="owner">Uang owner (bukan dari laci)</option>' +
    (D.shiftBuka ? '<option value="laci">Laci kasir (shift terbuka)</option>' : '') + '</select>';
  h += '<label>Catatan (opsional)</label><input id="bl-cat" placeholder="contoh: disimpan di freezer kedai">';
  h += '<div id="bl-info" class="info hidden"></div><div id="bl-err" class="err hidden"></div>';
  h += '<div class="aksi"><button class="btn-hijau" onclick="kirimBeli(false)">Simpan belanja</button></div>';
  el('belanja-isi').innerHTML = h;
}
function hitBeli() {
  const b = S.belanja.bahan.find(x => x.id === el('bl-bahan').value);
  el('bl-sat').textContent = b ? '(' + b.satuan + (b.satuan === 'gram' ? ', 1 kg = 1000' : b.satuan === 'ml' ? ', 1 liter = 1000' : '') + ')' : '';
  const q = Number(el('bl-qty').value), t = Number(el('bl-total').value) + (Number(el('bl-ongkir').value) || 0);
  const info = el('bl-info');
  if (!b || !(q > 0) || !(t > 0)) { info.classList.add('hidden'); return; }
  const baru = t / q;
  info.classList.remove('hidden');
  info.textContent = 'Harga jadi Rp' + baru.toLocaleString('id-ID', { maximumFractionDigits: 2 }) + ' per ' + b.satuan +
    (b.harga ? ' (terakhir Rp' + b.harga.toLocaleString('id-ID', { maximumFractionDigits: 2 }) + ', ' + b.tanggal + ')' : '');
}
async function kirimBeli(paksa) {
  el('bl-err').classList.add('hidden');
  const data = { clientId: S.belanjaId, idBahan: el('bl-bahan').value, qty: Number(el('bl-qty').value), total: Number(el('bl-total').value),
    ongkir: Number(el('bl-ongkir').value) || 0, pemasok: el('bl-pemasok').value.trim(), dariLaci: el('bl-dari').value === 'laci',
    catatan: el('bl-cat').value.trim(), paksa: paksa };
  if (!data.idBahan) { tanganiErr(new Error('Pilih bahan.'), el('bl-err')); return; }
  loading(true);
  try {
    const r = await panggil('simpanPembelian', S.token, data);
    loading(false);
    if (r.konfirmasi) { if (confirm(r.pesan)) kirimBeli(true); return; }
    alert(r.pesan);
    muatBelanja();
  } catch (e) { loading(false); tanganiErr(e, el('bl-err')); }
}

// ---------- MODAL ----------
function bukaModal(h) { el('modal-isi').innerHTML = h; el('modal').classList.remove('hidden'); }
function tutupModal() { S.strukAktif = null; el('modal').classList.add('hidden'); el('modal-isi').innerHTML = ''; }

// Aplikasi: daftarkan service worker supaya tampilan aplikasi langsung terbuka dari HP (tanpa menunggu unduh).
if (MODE_APP && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  window.addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(() => {}); });
}
mulai();
