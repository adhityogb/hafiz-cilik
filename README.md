# Hafizku

> **Nama produk:** Hafizku. Slug repo `hafiz-cilik` dipertahankan agar URL GitHub Pages dan instalasi lama tidak terputus.

Hafizku adalah PWA hafalan Al-Fatihah dan Juz 30 untuk anak: dengar ayat, ulangi dengan qari pilihan, pilih target hafalan, dan simpan surah agar tetap bisa diputar tanpa internet.

## Arsitektur

Repo ini **langsung berisi source aplikasi**. Tidak ada framework, bundler, npm, ZIP source, atau rangkaian patch build. GitHub Pages menerbitkan file root apa adanya.

| Berkas | Fungsi |
| --- | --- |
| `index.html` | struktur UI dan sprite SVG |
| `app.css` | seluruh tampilan |
| `app.js` | state, player, offline save, instalasi PWA |
| `data.js` | data Juz 30 + konfigurasi runtime bersama |
| `sw.js` | service worker offline-first |
| `manifest.webmanifest` | metadata PWA |
| `icons/` | logo PWA navy–emerald–gold, ilustrasi header, dan 37 ikon surah duotone |

Semua aset aplikasi memakai path relatif `./`, sehingga aman di subfolder GitHub Pages.

## Menjalankan lokal

Service worker membutuhkan HTTPS atau localhost:

```bash
python3 -m http.server 8000
# buka http://localhost:8000
```

Tidak ada langkah build.

## Cara kerja audio & offline

`data.js` adalah satu-satunya sumber konfigurasi host audio. `app.js` menyusun kandidat URL dari konfigurasi itu dan `sw.js` memuat `data.js` dengan `importScripts('./data.js')`, sehingga player dan service worker tidak bisa tertinggal memakai host berbeda.

Urutan sumber audio:

1. EveryAyah untuk qari yang dipilih.
2. EveryAyah Al-Afasy bila qari pilihan gagal.
3. The Quran Project mirror.
4. Quran Foundation Al-Afasy.

Tombol **Simpan surah untuk offline** mengambil **file penuh HTTP 200 yang dapat dibaca lewat CORS** dan memasukkannya ke cache `hafiz-audio-v2`. Respons opaque/no-cors dan respons media parsial tidak pernah dianggap sebagai file offline yang valid. Jika sumber qari utama tidak dapat disimpan dengan aman, aplikasi mencoba sumber cadangan dan memberi tahu pengguna.

Service worker hanya menyajikan cache audio yang berupa full response 200. Jika elemen `<audio>` meminta `Range`, service worker membentuk respons `206 Partial Content` dari file penuh tersebut. Audio yang diputar online tidak di-cache ketika sedang streaming. Cache lama `hafiz-audio-v1` dihapus saat migrasi karena dapat berisi respons opaque yang tidak aman untuk Range.

### Tes manual audio offline (wajib sebelum rilis besar)

1. Buka Hafizku dengan jaringan aktif.
2. Pilih satu surah dan tekan **Simpan surah untuk offline** sampai 100%.
3. Buka DevTools → Network → pilih **Offline** (atau aktifkan mode pesawat di perangkat).
4. Putar ayat surah yang tadi disimpan.
5. Audio harus tetap berbunyi.

## Data Juz 30

Nilai `id`, `n`, dan `start` di `data.js` adalah data terverifikasi dan tidak boleh diubah sembarangan. CI menghitung fingerprint khusus untuk ketiga field itu dan gagal bila ada perubahan yang tidak disengaja.

`loadText()` memakai API Al-Qur'an hanya untuk teks Arab/latin/terjemahan. Bila nomor global dari API berbeda dengan data lokal, aplikasi mencatat peringatan integritas di console; pemetaan audio surah:ayat tidak diubah.

## Identitas visual (November 2026)

Palet utama navy, emerald, putih, dan soft gold. Ikon surah berupa bentuk benda, geometri, arsitektur, atau fenomena alam, tanpa figur manusia/hewan. SVG individual di `icons/surah/` dicerminkan dalam sprite `index.html` agar langsung tersedia tanpa permintaan tambahan. Ikon adalah penanda visual, bukan tafsir ayat. Pencarian dan filter offline hanya bekerja pada level aktif, sehingga proteksi PIN tetap berlaku. Progres target adalah jumlah surah target yang selesai didengarkan, bukan penilaian kemampuan hafal. Progress player menampilkan durasi ayat aktif.

## Penyempurnaan tampilan v2

Kartu surah kembali memakai enam warna pastel semantik yang lebih kuat, ikon besar, tata letak dua kolom pada ponsel, serta ayat berwarna sesuai kebutuhan mode fokus. Pemilihan level diringkas dalam panel yang dapat dibuka; seluruh aturan PIN tetap berlaku. Rilis ini memperbarui cache shell tanpa menghapus cache teks, font, atau audio yang kompatibel.

## Reference Artwork v3 (29 November 2026)

Aplikasi memakai paket artwork yang diekstrak dari brand board yang disetujui pengguna: logo dan wordmark transparan, ilustrasi header, lima ukuran ikon PWA, serta 15 ilustrasi WebP asli di `icons/reference/`. Seluruh 37 surah dipetakan ke 15 kategori visual melalui `REFERENCE_ART` di app.js. Kategori boleh digunakan bersama; bukan 37 ilustrasi unik dan bukan tafsir ayat. Seluruh nama, ayat, nomor global, dan pengaturan hafalan tetap berasal dari data dan logika lama. SVG lama tetap tersedia sebagai aset cadangan; kartu dan detail kini menampilkan artwork referensi. Semua aset referensi di-precache untuk offline; cache audio, teks dan font yang kompatibel dipertahankan. Resolusi sumber raster terbatas; tidak ada detail baru dari pembesaran.

## Unique artwork v4

Seluruh 37 surah Juz 30 memakai 37 file WebP berbeda di `icons/surah-unique/078.webp` hingga `114.webp`. Pemetaan memakai nomor surah secara langsung agar tidak ada pengulangan kategori. Ikon An-Nas menggambarkan seorang anak dari belakang tanpa fitur wajah dan perisai sebagai simbol perlindungan. Al-Falaq memakai lanskap fajar yang berbeda dari Adh-Dhuha dan Al-Fajr; Al-Fil memakai jejak gajah, bukan figur hewan. Aset berasal dari papan ilustrasi yang disetujui pengguna, dengan transparansi, ukuran dan padding konsisten. Penjelasan singkat pada panel Makna ilustrasi adalah pengingat tema, bukan tafsir lengkap. Seluruh aset baru di-precache; cache audio, font, dan teks serta data Quran dipertahankan. Lapisan UI v4 berada di `ui-v4.css`.

## Layout v6

Nomor surah dan status (selesai/offline) dipisahkan ke baris atas kartu. Ilustrasi 144 × 144 yang sama memiliki ruang khusus dan diperbesar secara responsif; transparansi asli, proporsi dan 37 file unik dipertahankan. Nama Arab, nama Latin, arti dan jumlah ayat memiliki area sendiri, dengan footer navigasi. Detail surah menggunakan panel ilustrasi berwarna pastel di sebelah kolom identitas (nomor, Arab, Latin, jumlah ayat dan arti). Seluruh kontrol hafalan, PIN, teks dan audio offline tetap sama. Layout ponsel dua kolom, termasuk lebar 320 px. Cache shell diperbarui tanpa mengganti cache konten.

## Artwork containment v7

Pada saat build GitHub Pages, `tests/normalize-surah-art.py` memvalidasi 37 ikon unik dan menyiapkan WebP lossless 384 × 384 dengan margin minimal 46 px. File yang sudah sesuai dipertahankan tanpa re-encoding; ikon legacy dinormalkan dari artwork repo (resampling dan penajaman ringan, tidak menambah detail asli). Build hanya mengubah working copy yang dipublikasikan, bukan commit biner. Paket 384 px eksternal dapat menggantikan 37 WebP di folder yang sama. Kartu dan detail memakai flex containment, padding simetris, dan batas ukuran horizontal/vertikal, tanpa absolute positioning. URL artwork dan cache shell diberi versi v7; cache audio, font, teks dan data lokal tidak diubah.

## Warna surah

Tema visual ditentukan oleh pemetaan `SURAH_ART_THEMES` (dengan field `sky` lama sebagai fallback). Kartu dan halaman detail memakai token yang sama, sehingga warna suatu surah tetap konsisten walaupun filter level berubah.

## Pemasangan ke layar utama

- Android/Chromium memakai `beforeinstallprompt` asli browser.
- iOS Safari menampilkan panduan Bagikan → Tambahkan ke Layar Utama → Tambah.
- iOS Chrome/Firefox/Edge meminta pengguna membuka Hafizku lewat Safari terlebih dahulu.
- Tawaran pemasangan tidak muncul ketika aplikasi sudah berjalan dalam mode standalone.

## Deployment

Push ke `main` memicu `.github/workflows/pages.yml`. CI hanya memverifikasi source (`node --check`, integritas data, konsistensi versi/path) lalu mengunggah root repo ke GitHub Pages. Tidak ada transformasi source saat deploy.

## Import paket artwork v8

Unggah file asli `HafizKu_37_Icons_384px.zip` ke root branch `main` (tidak perlu ekstrak manual). Workflow Pages memeriksa SHA-256 ZIP yang telah disetujui, kemudian menyalin 37 WebP 384 × 384 persis seperti di arsip, memeriksa margin alfa minimal 46 px, keunikan, dan checksum setiap file. Tidak ada resize atau kompresi ulang. Versi URL ikon dan cache shell menjadi v8 di working copy deployment. Cache audio, teks, font, data Quran, dan progres pengguna tidak berubah. Build Chromium dan tes integritas tetap harus lulus sebelum publikasi. Arsip disimpan di repo, bukan di situs; `icons/surah-unique/pack-manifest.json` pada situs menunjukkan checksum file yang benar-benar dipublikasikan. Jika ZIP belum tersedia, build tetap memakai v7; jika ZIP berbeda, build gagal tanpa mengganti situs terakhir yang berhasil dipublikasikan.

## Al-Fatihah dan mode fokus opsional (v9)

Beranda pertama kali menampilkan 38 surah: Al-Fatihah (7 ayat, global 1–7) diikuti 37 surah Juz 30 dalam urutan sebelumnya. Basmalah Al-Fatihah tetap menjadi ayat 1, tidak dihapus atau ditampilkan ganda. Gunakan Pengaturan → Target Hafalan → Aktifkan Fokus Hafalan untuk menyimpan mode khusus target; tombol Tampilkan Semua Surah mematikan mode tanpa menghapus pilihan. Tab Hafalan dapat digunakan sebagai filter biasa sebelum mode diaktifkan. PIN tetap melindungi pengaturan dan pembukaan surah di luar fokus jika mode fokus aktif. Target lama dipertahankan tetapi tidak otomatis mengaktifkan mode baru. Panel Makna ilustrasi dihapus. SVG 384 × 384 Al-Fatihah ditambahkan dengan margin aman dan disimpan offline; 37 WebP asli dari ZIP disalin tanpa perubahan. Cache shell v9, cache audio/font/teks dan progres lama dipertahankan.

## Stabilitas PWA v10 (30 November 2026)

Tampilan, 38 surah dan aset v8 yang disetujui tetap sama. Beranda dirender sebelum operasi penyimpanan; markup identik tidak dipasang ulang dan gambar di luar enam kartu pertama memakai lazy loading. Teks memakai batas 10 detik, audio macet 12 detik tanpa kemajuan mencoba sumber cadangan, unduhan audio memakai batas 15 detik per sumber dan tombol Batalkan. Kembali dari background membersihkan sesi audio/unduhan/overlay dan memulihkan kontrol tanpa autoplay; cache audio, teks, font, progres dan PIN dipertahankan. Pembaruan service worker mengikuti lifecycle standar (worker menunggu klien lama ditutup), tanpa navigasi paksa. Navigasi memakai fallback shell setelah batas waktu koneksi. Font eksternal tidak menghalangi tampilan awal; efek backdrop blur dikurangi. Tes stabilitas dan layout dijalankan sebelum deployment. Watchdog tidak dapat memulihkan proses WebKit yang benar-benar berhenti; perlu verifikasi pada perangkat iOS fisik.

## Navigasi dan fokus terkunci v11

Tiga tujuan: Surah (koleksi, pencarian dan filter tersimpan/panjang), Hafalan (target, progres selesai didengarkan, lanjutkan target yang terakhir belum selesai), Orang Tua (empat kelompok pengaturan). Belajar bebas tetap menjadi awal baru. Jika orang tua mengaktifkan Mode Fokus, PIN wajib; koleksi penuh hanya dapat dibuka sementara setelah verifikasi, lalu izin dicabut saat kembali ke Hafalan, membuka pengaturan atau masuk background. Pencarian/filter tidak dapat memperluas target. Pemutar anak hanya menyajikan putar, berhenti, pilih ayat dan info latihan; unduhan saat fokus dilakukan dari koleksi yang dibuka orang tua. Semua pengaturan latihan berada di panel orang tua. Kontrol otorisasi juga diperiksa pada handler, bukan hanya CSS. Mekanisme ini adalah proteksi lokal untuk penggunaan anak, bukan autentikasi akun. Cache shell v11; data, 38 ikon dan logika watchdog/cache audio v10 dipertahankan.

## v12 – polished controls and Cloudflare hosting

Unified stroke icons, equal navigation tiles, clear target icon versus reward stars, aligned audio buttons, actual focus toggle states, accessible close controls and mobile settings. All 38 original artworks, audio, PIN and offline-first behavior are retained. Cloudflare build command: `python3 -m pip install --disable-pip-version-check Pillow==11.3.0 && python3 tests/build-cloudflare.py`; output directory `dist`. The build validates source syntax, stability regressions and the approved artwork checksum, and publishes only the runtime files, with no-cache headers for the service worker. GitHub Pages remains a fallback. A new host has separate browser-local settings and offline audio.

## v13 – default latihan

Pengguna baru: Syekh Al-Afasy (`ar.alafasy`), kecepatan 1×, teks ayat tampil, ulang tiap ayat 1×, jeda 1 detik. Preferensi valid yang telah tersimpan tetap dipakai; nilai tidak valid kembali ke default. Progres, PIN, target dan cache audio tidak dihapus. Pengujian regresi memeriksa lima default serta pelestarian preferensi lama.

## v14 – child touch and focus switch

The Mode Fokus switch remains tappable with no targets and explains the minimum-one-target prerequisite; the label also activates it. PIN and session-scoped unlocking are unchanged. Target rows retain their DOM and scroll position when selected; avoid redundant grid, filter and authenticator work. Disable ordinary text selection, drag/callout, pinch zoom and double-tap zoom where the browser permits, while keeping search and PIN inputs editable and native single-finger scroll. Sticky settings header, lighter shadows and no hover motion on touch devices. Tests cover empty targets, reactivation, real label activation and preservation of target DOM. iOS browser accessibility zoom and physical-device responsiveness still require device testing.

## v15 – repeat whole surah

Orang Tua → Pengaturan latihan → Ulang satu surah: 1×, 3×, 5×, 10× (default 1×). Independent from repeat each ayah; the selected surah repeats from ayah one after the final ayah and configured gap. Only applies to Putar semua; the round limit is captured at the start. Single-ayah playback, stop, suspension, fallbacks and PIN policy remain unchanged. Each fully completed round earns existing ayah rewards plus five stars; the completion marker is stored once. Audio cache/data unchanged. Tests cover the nested repeat sequence, progress, fallback, stop during a round gap, default/persistence, parent authorization and responsive layout.

## v16 – background audio and lock-screen controls

On visibilitychange the app closes protected panels and revokes temporary library access, but preserves the active authorized HTMLAudioElement, repetition counters and ended/error identity. Only the foreground watchdog timer is stopped; on return it is rearmed without restarting playback. Media Session play/pause/stop and metadata are registered on supported browsers, and Audio Session requests playback where available. Single-finger UI remains suspended while hidden. For reliable transition attempts, intentional mimic gaps are skipped while the page is hidden (including an already-pending gap); foreground gaps and saved settings remain unchanged. An OS pause is respected, explicit media-control play resumes position, and actual pagehide/navigation stops playback. Non-target audio in temporary parent library mode stops on lock. No silent audio, wake lock, background network keepalive or forced autoplay. WebKit can suspend standalone PWA execution or reject cross-track playback on lock, so physical iOS testing is required; simulated tests cannot guarantee uninterrupted background audio.
