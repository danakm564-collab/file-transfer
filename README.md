# Private Share — Temporary P2P File Sharing

Aplikasi berbagi file sementara antar **Laptop** dan **HP** (gaya AirDrop / Snapdrop) menggunakan **WebRTC DataChannel** dan **WebSocket Signaling**, tanpa database dan tanpa server penyimpanan file permanen.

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

Prasyarat: Node.js 20+.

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

> **Catatan Penting tentang Vercel:** Vercel tidak mendukung WebSocket server persisten (`ws`) pada Serverless Functions. Karena itu, **frontend** di-deploy ke **Vercel** (menggunakan [vercel.json](./vercel.json)), sementara **backend signaling** dijalankan di host Node.js yang mendukung WebSocket (mis. **Render** via [render.yaml](./render.yaml), **Railway**, atau **Fly.io**). File tetap dikirim langsung P2P antar perangkat tanpa melewati server.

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

Selain mode **P2P 4 Jalur Langsung**, aplikasi ini mendukung mode **Cloud 24 Jam** agar file tahan *refresh* / *tab reload* di HP dan dapat diunduh ulang kapan saja dalam 24 jam (batas ketat **500 MB per ruang**, otomatis hapus setelah 24 jam).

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
