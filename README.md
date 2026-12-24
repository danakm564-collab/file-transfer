# Private Share

## Mode berbagi

- **Local Share** mengirim langsung melalui WebRTC tanpa login. Penerima menyetujui file, lalu browser menulisnya ke OPFS jika tersedia. Gunakan HTTPS atau localhost. Tanpa OPFS, unduh sebelum sesi berakhir. Saat penyimpanan gagal, periksa ruang kosong dan ulangi transfer. Hapus data situs hanya setelah menyimpan salinan.
- **Cloud Vault** memakai R2 dan PostgreSQL tanpa login. Batas bawaan 500 MiB per ruang. Pilih 15 menit, 1 jam, 6 jam atau 24 jam sesuai batas server. Pengaturan muncul setelah backend mendukungnya. Jika auto-hapus diaktifkan, penerima mengetuk **Sudah tersimpan** sesudah memeriksa unduhan. Setiap browser memakai satu penanda per ruang. Ini menghitung konfirmasi, bukan identitas terverifikasi. Siapa saja dengan kode ruang bisa mengakses dan menghapus file. Bagikan hanya dengan penerima tepercaya.
- **Personal Cloud** mengunggah salinan terenkripsi ke akun pengirim dan membuat tautan baca bagi pemilik tautan. Kebijakan organisasi dapat menolak tautan publik. Periksa akun penyedia jika pembuatan tautan gagal setelah unggahan selesai. Penerima tidak perlu akun Private Share. Tanpa konfigurasi OAuth, unduh paket terenkripsi untuk dibagikan manual.

### Penyimpanan dan keamanan

Local Vault hanya tersedia pada browser, profil, dan asal situs yang sama. File lokal bisa hilang jika browser menghapus data situs. Riwayat perangkat mencatat hingga 80 aktivitas dengan nama dan ukuran file. Hapus riwayat dan file lokal secara terpisah. Pratinjau PDF dibatasi pada halaman pertama dan ukuran 50 MiB. Folder dikirim sebagai ZIP berisi file beserta jalurnya.

Pengiriman ke beberapa orang memakai sesi independen. Setelah terhubung, tambahkan hingga tiga penerima lain dan periksa kode verifikasi masing-masing. Kiriman berikutnya masuk ke semua penerima yang sudah terhubung. Jalur tambahan hanya untuk mengirim. Pertahankan halaman selama transfer. Pemulihan potongan hanya berlaku selama sesi masih aktif dengan kanal kontrol yang berfungsi. Jika browser dimatikan, buat sesi baru.

Enkripsi isi file berformat **age** berlaku otomatis untuk Personal Cloud dan dapat diaktifkan untuk unggahan R2. Nama dan ukuran file tetap terlihat. Simpan kunci sebelum meninggalkan mode dan kirim secara terpisah lewat kanal tepercaya. Satu kunci membuka semua file yang dibuat dengan kunci tersebut. Kunci tidak dikirim ke backend. Penerima mengunduh file .age, membuka **Penyimpanan & riwayat**, menempelkan kunci, lalu memilih file untuk didekripsi di browser. Tanpa kunci, file tidak dapat dipulihkan.

### Konfigurasi Personal Cloud

Gunakan Node 22.13+ atau 24 untuk pengembangan dan build. Isi pengenal publik di frontend sesuai `frontend/.env.example`, lalu build ulang. Jangan menaruh client secret di variabel VITE. Gunakan aplikasi OAuth yang terpisah untuk setiap penyedia dan daftarkan origin yang dipakai saat pengujian maupun produksi.

| Penyedia | Variabel | Konfigurasi |
|---|---|---|
| Google Drive | VITE_GOOGLE_CLIENT_ID | Aktifkan Drive API, buat klien Web, daftarkan JavaScript origin dan akses drive.file |
| OneDrive | VITE_MICROSOFT_CLIENT_ID | Aplikasi SPA, akun Microsoft yang didukung, izin delegasi Files.ReadWrite, callback di bawah |
| Dropbox | VITE_DROPBOX_APP_KEY | App folder, izin files.content.write dan sharing.write, callback di bawah |

Callback OneDrive dan Dropbox memakai URL persis `https://private-share.cure.my.id/oauth.html` atau origin pengujian diikuti `/oauth.html`. Token berlaku di memori tampilan Personal Cloud. Batas unggahan sekali kirim OneDrive 250 MB dan Dropbox 150 MB termasuk enkripsi. Jika perlu, unduh paket lalu gunakan antarmuka penyedia.

### Urutan rilis

Pasang backend lebih dahulu. Migrasi menambahkan kolom delete_after dan tabel vault_receipts. Ruang lama tetap memakai kedaluwarsa biasa. Uji ruang baru, penghapusan setelah jumlah konfirmasi tercapai, dan izin R2 pada origin preview sebelum rilis frontend. Pertahankan aturan siklus hidup bucket sebagai cadangan. Uji login setiap penyedia dengan akun uji yang diizinkan.

## Struktur Proyek

```text
├── frontend/                 # React + TypeScript + Vite + PWA
│   ├── public/               # Manifest PWA, Service Worker, ikon SVG
│   └── src/
│       ├── components/
│       │   ├── PairingView.tsx
│       │   ├── FilePicker.tsx
│       │   ├── TransferProgress.tsx
│       │   ├── DeviceStatus.tsx
│       │   ├── ReceiveModal.tsx
│       │   └── Icons.tsx
│       ├── services/
│       │   ├── connection.ts
│       │   └── fileTransfer.ts
│       └── App.tsx
├── backend/                  # Node.js + TypeScript + Express + WebSocket
│   └── src/
│       ├── server.ts
│       ├── sessionManager.ts
│       └── connectionCoordinator.ts
└── shared/
    └── types.ts              # Kontrak tipe bersama frontend & backend
```

## Menjalankan Secara Lokal

Gunakan Node.js 24.

```bash
npm install
npm run dev
```

- Frontend (Vite): `http://localhost:5173` (juga terbuka di IP LAN Wi-Fi laptop agar bisa diakses dari HP)
- Backend (Signaling): `http://localhost:3001` (di-proxy otomatis melalui `/api` dan `/ws`)

### Menghubungkan Laptop dan HP (Wi-Fi yang sama)

1. Jalankan `npm run dev` di laptop.
2. Buka `http://localhost:5173` di browser laptop dan klik **Mulai Sesi Berbagi**.
3. Aplikasi otomatis mendeteksi alamat IP LAN Wi-Fi laptop (mis. `http://192.168.1.12:5173`) dan membuat **QR Code lokal** (tanpa layanan pihak ketiga).
4. Pindai QR Code dari HP, pastikan **Kode Verifikasi 4 digit** sama di kedua layar, lalu klik **Izinkan Terhubung** di laptop.
5. Pilih atau seret file ke area **Pilih / Drop File** — penerima dapat meninjau nama & ukuran file sebelum menekan **Terima** lalu menyimpannya ke perangkat.

> **Catatan Firewall Windows:** Jika HP tidak bisa membuka halaman dari IP LAN laptop, izinkan port `5173` (mode dev) atau `3001` (mode produksi) pada Windows Defender Firewall untuk jaringan *Private*.

## Build & Produksi

```bash
npm run build
npm start
```

Pada mode produksi, backend melayani build frontend sekaligus endpoint `/api` dan `/ws` pada satu port (`PORT`, default `3001`).

### Deploy ke Vercel (Frontend) + Backend Signaling (Render / Railway)

> **Catatan Penting tentang Vercel:** Vercel tidak mendukung WebSocket server persisten (`ws`) pada Serverless Functions. Karena itu, **frontend** di-deploy ke **Vercel** (menggunakan [vercel.json](./vercel.json)), sementara **backend signaling** dijalankan di host Node.js yang mendukung WebSocket (mis. **Render** via [render.yaml](./render.yaml), **Railway**, atau **Fly.io**). Pada Local Share, server signaling hanya mengoordinasikan koneksi.

1. **Deploy Backend Signaling (mis. di Render — gratis):**
   - Hubungkan repo GitHub ini di Render (bisa memakai Blueprint `render.yaml`, atau Web Service dengan Build Command `npm install && npm run build --workspace=backend` dan Start Command `npm run start --workspace=backend`).
   - Salin URL HTTPS backend yang dihasilkan, mis. `https://private-share-signaling.onrender.com`.
2. **Deploy Frontend di Vercel:**
   - Import repo GitHub ini di Vercel (`vercel.json` otomatis mengatur build `frontend` ke `frontend/dist`).
   - Tambahkan Environment Variable di Vercel Project Settings:
     - `VITE_BACKEND_URL` = `https://private-share-signaling.onrender.com` (tanpa garis miring `/` di akhir)
   - Klik **Deploy** (atau **Redeploy** setelah mengisi variabel).
   - Opsional: set `CORS_ORIGIN=https://nama-app-anda.vercel.app` pada backend.

### Mengaktifkan Mode Hybrid: Cloud Sementara 24 Jam (Neon Postgres + Cloudflare R2 — 500 MB/ruang)

Cloud Vault mendukung file sementara yang bisa diunduh selama masa simpan ruang.

1. **Siapkan Database Neon Postgres (Gratis):**
   - Buat project di https://console.neon.tech.
   - Salin **Pooled connection string** (`-pooler`) untuk `DATABASE_URL`, dan **Direct connection string** (tanpa `-pooler`) untuk `DATABASE_URL_UNPOOLED`.
   - Schema tabel (`backend/src/db/schema.sql`) otomatis diterapkan saat server menyala (atau manual via `npm run db:migrate --workspace=backend`).
2. **Siapkan Bucket Cloudflare R2 (Gratis 10 GB + \$0 Egress):**
   - Di Cloudflare Dashboard → **R2 Object Storage** → buat bucket baru (mis. `private-share-temp`).
   - Buka **Settings → CORS Policy** pada bucket lalu tempelkan aturan berikut (ganti domain dengan URL Vercel Anda):
     ```json
     [
       {
         "AllowedOrigins": [
           "https://nama-app-anda.vercel.app",
           "http://localhost:5173"
         ],
         "AllowedMethods": ["PUT", "GET", "HEAD"],
         "AllowedHeaders": ["Content-Type"],
         "ExposeHeaders": ["ETag"],
         "MaxAgeSeconds": 3600
       }
     ]
     ```
   - Buka **Settings → Object Lifecycle Rules** → tambahkan aturan **Delete uploaded objects after 1 day** sebagai jaring pengaman otomatis 24 jam.
   - Buka **R2 → Manage R2 API Tokens → Create API Token** (izin *Object Read & Write* untuk bucket tersebut) lalu salin `Access Key ID`, `Secret Access Key`, dan `Account ID`.
3. **Tambahkan Environment Variables di Render (Backend Service):**
   - `DATABASE_URL` *(pooled Neon)*
   - `DATABASE_URL_UNPOOLED` *(direct Neon)*
   - `R2_ACCOUNT_ID`
   - `R2_ACCESS_KEY_ID`
   - `R2_SECRET_ACCESS_KEY`
   - `R2_BUCKET_NAME`
   - Opsional (sudah ada default aman): `VAULT_QUOTA_MB=500`, `VAULT_GLOBAL_MAX_MB=9500` *(9,5 GB agar selalu di bawah batas gratis 10 GB Cloudflare R2)*, `VAULT_RETENTION_HOURS=24`
   *(Lihat contoh lengkap di [backend/.env.example](./backend/.env.example).)*

### Konfigurasi Relay (TURN) Opsional

Jika perangkat berada di jaringan berbeda dengan NAT/firewall ketat sehingga P2P langsung tidak tersedia, Anda dapat menambahkan relay TURN (tanpa menyimpan file) melalui environment variable:

```bash
TURN_URL=turn:turn.domain-anda.com:3478
TURN_USERNAME=user
TURN_CREDENTIAL=password
```

Atau override penuh lewat `ICE_SERVERS_JSON`.

## Mekanisme Privasi & Keamanan Sesi

- **Kode Sesi Acak Kriptografis:** 6 karakter bebas ambigu (`crypto.randomBytes`) + token QR sekali pakai 128-bit (`crypto.timingSafeEqual`).
- **Kunci Ruang 2 Perangkat:** Maksimal 1 host + 1 guest per sesi. Setelah disetujui, ruang dikunci dan permintaan ke-3 ditolak.
- **Persetujuan Eksplisit Host + Kode Verifikasi 4 Digit:** Perangkat baru tidak bisa langsung terhubung atau menukar SDP/ICE sebelum host menekan **Izinkan Terhubung**.
- **Perlindungan Brute-Force & Kedaluwarsa Otomatis:** Pembatasan percobaan kode salah per IP, pembersihan sesi otomatis di memori saat kedaluwarsa atau saat perangkat keluar.
- **Enkripsi Jalur Transfer:** Data file hanya melewati WebRTC DataChannel (terenkripsi DTLS) dalam potongan terukur dengan kontrol backpressure; server signaling tidak pernah menerima payload biner file.
- **Catatan Deployment Publik:** Saat di-deploy ke internet publik, jalankan selalu di balik **HTTPS / WSS** (agar PWA aktif dan token signaling terenkripsi selama transit).

## Pengujian & Verifikasi

```bash
npm run typecheck
npm test
```

### Diagnosis rilis produksi

Workflow GitHub Actions menjalankan tes probe dan build sintetis pada PR,
tanpa memanggil produksi. Hanya event non-PR di branch `main` yang menjalankan
tujuh pemeriksaan read-only (halaman utama, OAuth callback, health, config,
readiness, serta metadata versi frontend/backend). Setiap hasil independen
(`fail-fast: false`), lalu dua metadata versi diperiksa kembali setelah
semua endpoint lulus. Log hanya berisi kode HTTP/curl, waktu DNS/koneksi/TLS/
TTFB/total dan klasifikasi kegagalan, bukan body atau header mentah.

Retry menunggu hingga anggaran waktu sembilan menit per endpoint (batas
keselamatan 60 percobaan, backoff 10/20/30 detik dengan jitter dan penghormatan
`Retry-After`). Permintaan frontend dibatasi 30 detik dan backend 90 detik;
job matriks dibatasi 12 menit. Snapshot SHA akhir tidak menunggu versi lama
muncul kembali. Respons 200 masih harus memenuhi kontrak HTML/JSON/CORS.

Vercel menyematkan SHA dari `VERCEL_GIT_COMMIT_SHA` pada hasil build
`index.html`, `oauth.html` dan `release.json`. Render mengirim
`X-Private-Share-Release` pada setiap respons API yang diperiksa dan
`releaseSha` pada `/api/version`, berdasarkan `RENDER_GIT_COMMIT`.
SHA 40 karakter harus cocok dengan `GITHUB_SHA` pada respons yang sama;
query cache-buster tidak membuktikan identitas deployment. Jika metadata
hilang, salah, atau ada dua marker HTML, pemeriksaan gagal (tidak fallback
ke SHA target). Backend API mengirim `Cache-Control: no-store`.

Probe API mengirim origin frontend produksi dan memvalidasi CORS tanpa
mengubah kebijakan hosting. Kontrak config memeriksa struktur ICE/STUN/TURN,
TTL sesi, panjang kode, status Vault, kuota dan retensi. `/api/health`
tetap kompatibel dengan Render health check; `/api/ready` adalah pemeriksaan
read-only terpisah: akses skema PostgreSQL tanpa membaca baris pengguna,
dan HEAD bucket R2 tanpa membaca, mengunggah, atau menghapus objek.
Respons readiness hanya berisi status dependensi; satu pasangan pemeriksaan
per proses per 60 detik (cache internal juga untuk kegagalan, single-flight).
Readiness tidak membuktikan kemampuan upload/delete atau akses OAuth/TURN
secara end-to-end. Jika HEAD bucket ditolak, jangan mengubah izin otomatis.

Regresi lokal (Node 24, curl, fixture sintetis/loopback saja):

```bash
node --test scripts/production-checks.test.mjs
npm run typecheck
npm test
# SHA contoh untuk build/tes lokal, bukan deployment.
export GITHUB_SHA=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
VERCEL_GIT_COMMIT_SHA="$GITHUB_SHA" npm run build
node --test scripts/release-build.test.mjs
```

Tidak ada perubahan pada variabel atau konfigurasi hosting jika metadata
bawaan tersedia. Preview dan produksi tetap memerlukan otorisasi sesuai
kebijakan tim.
