# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Pengguna umum — baik untuk memindahkan file antar perangkat pribadi (Laptop ↔ HP) maupun berbagi file sementara dengan perangkat orang lain (rekan kerja atau teman) secara cepat tanpa akun atau instalasi rumit.

## Product Purpose

**Private Share** adalah aplikasi web/PWA berbagi file sementara berbasis WebRTC P2P (4 jalur paralel) + WebSocket signaling tanpa server penyimpanan file permanen. Tujuannya membuat proses menyambungkan perangkat, menyetujui koneksi, mengirim/menerima file besar, dan menyimpan hasil unduhan terasa secepat, semudah, dan seringkas mungkin di layar laptop maupun HP.

## Positioning

Transfer file langsung antar browser dengan 4 jalur WebRTC paralel terenkripsi DTLS, kode sesi 6 karakter + QR Code lokal sekali pakai, dan persetujuan eksplisit host berverifikasi 4 digit — tanpa login, tanpa upload ke cloud, dan tanpa jejak file setelah sesi berakhir.

## Operating Context

- Digunakan lintas perangkat secara simultan: satu perangkat (sering kali Laptop) membuat sesi dan menampilkan QR/kode, perangkat kedua (sering kali HP via kamera/browser/PWA) memindai QR atau memasukkan kode 6 karakter.
- Penggunaan berlangsung cepat dan transaksional (buka halaman → hubungkan → kirim/terima file → tutup sesi).
- Berjalan di jaringan lokal (Wi-Fi / hotspot) maupun publik (Vercel frontend + Render WebSocket signaling).

## Capabilities and Constraints

- Nama produk **Private Share**, antarmuka berbahasa **Indonesia**, responsif untuk desktop dan mobile (PWA).
- Seluruh fungsi teknis yang ada wajib tetap bekerja utuh: pembuatan sesi + QR Code lokal + salin tautan/kode, gabung dengan kode 6 karakter, persetujuan host dengan kode verifikasi 4 digit, pemilih alamat LAN saat lokal, indikator status sinyal (termasuk bangun dari mode hemat Render), indikator jalur aktif (`P2P Langsung · 4 jalur` / `Via Relay`), drag-and-drop & file picker banyak file, toggle terima otomatis opsional, dialog konfirmasi file masuk (`<dialog>` native), progres transfer (`<progress>` native) dengan kecepatan & ETA, pembatalan instan, dan simpan file.
- Pengaturan nama perangkat tetap bisa diubah namun tidak boleh membebani alur utama; teks penjelasan yang panjang dan tidak esensial harus dipangkas.

## Brand Commitments

- **Minimalis profesional, bersih, ringkas, mudah, dan cepat:** minim teks yang tidak penting; aksi utama langsung terlihat jelas tanpa terasa ramai.
- **Referensi visual yang disepakati pengguna** (`.impeccable/reference/user-ref.jpg`, bukan tiruan kaku melainkan acuan material & suasana yang dikreasikan layout-nya untuk Private Share):
  - Tema terang yang bersih dan hangat (kanvas porselen/pasir terang, putih bersih) dengan **kartu kaca buram (*frosted glass*)** yang lembut, nyaman, dan elegan dipandang.
  - Aksen warna hangat bercahaya (oranye-amber lembut yang sebagian terbias di balik kaca buram) dipadukan dengan permukaan gelap **obsidian/hitam matte** secara selektif untuk kontras tombol utama, kapsul aksi, atau panel status kunci.
  - Tipografi geometris modern yang ringan, tegas, dengan hierarki bobot yang tenang dan ruang napas luas.

## Product Principles

1. **Langsung ke aksi, minim klik:** Pengguna yang membuka halaman langsung melihat aksi inti (Mulai Sesi / Gabung Kode, atau Drop File saat terhubung) tanpa dinding teks penjelasan.
2. **Kejelasan status instan:** Kondisi sinyal, perangkat yang terhubung, kode verifikasi 4 digit, jumlah jalur P2P, dan progres transfer terbaca sekilas lewat bentuk, warna, dan angka tabular — bukan paragraf panjang.
3. **Material kaca & cahaya yang melayani fungsi:** Efek kaca buram dan cahaya hangat membangun kedalaman dan fokus tanpa pernah mengorbankan kontras baca (≥ 4.5:1) atau keterbacaan QR Code.
4. **Nyaman satu tangan di HP, lega terstruktur di Laptop:** Desktop memanfaatkan ruang secara seimbang (bukan kotak sempit di tengah ruang kosong), sementara HP menjaga target sentuh ≥ 44px dan alur vertikal ringkas.

## Accessibility & Inclusion

- Kontras teks utama dan placeholder memenuhi WCAG AA (≥ 4.5:1), teks besar ≥ 3:1.
- Tetap menggunakan elemen semantik native (`<dialog>`, `<progress>`, tombol/label aksesibel, focus ring yang jelas, dan dukungan `prefers-reduced-motion`).
