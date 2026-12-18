---
version: 1
slug: "src-app-tsx"
primary_target: "src/App.tsx"
related_targets: ["src/index.css","src/components/PairingView.tsx","src/components/DeviceStatus.tsx","src/components/FilePicker.tsx","src/components/TransferProgress.tsx","src/components/ReceiveModal.tsx"]
---

# Surface Brief — Private Share Main Workspace

- **Scope:** Primary web/PWA application (`frontend/src/App.tsx`, `frontend/src/index.css`, pairing, status, file picker, transfer queue, receive dialog).
- **Visitor mode:** Operate.
- **Audience & job:** Pengguna umum yang ingin menghubungkan Laptop ↔ HP dan memindahkan file besar secara langsung (4 jalur WebRTC P2P) secepat, semudah, dan seringkas mungkin.

## Direction contract

- **THESIS:** Glass Prism Split-Deck — membagi kanvas pasir hangat menjadi dua bidang berkarakter (kartu kaca buram di kiri + bidang porselen bersih di kanan) yang mengapit bola cahaya oranye hangat terbias secara optik, dengan dok status obsidian mengambang di bawah; menolak tata letak kartu tunggal gelap-neon dan paragraf instruksi panjang.
- **OWN-WORLD:** Ground pasir porselen hangat (`#f3ede6` → `#e6dcd0`), lembar kaca buram hangat (`rgba(248, 243, 237, 0.62)`, `backdrop-filter: blur(34px)`, tepi cahaya putih tipis), porselen bersih (`rgba(255, 255, 255, 0.88)`), bola cahaya oranye solar (`#ff6e20` / `#ff9347`) yang bereaksi halus terhadap status koneksi, dan aksen kontras obsidian matte (`#151413`) untuk tombol kapsul utama dan dok status. Tipografi `Albert Sans` (kontras bobot 300/400/500/600) + `JetBrains Mono` khusus untuk kode 6 karakter, kode verifikasi 4 digit, ukuran, dan kecepatan tabular.
- **STORY:** Pengguna membuka halaman terang yang tenang, langsung memahami status sinyal (`Siap`) dan dua cara terhubung (klik **Mulai Sesi →** atau ketik 6 karakter kode di kolom kapsul) tanpa membaca instruksi panjang; setelah terhubung, area kanan langsung berubah menjadi bidang pilih/jatuhkan file dan antrean transfer tabular, sementara dok obsidian di kiri bawah terus menampilkan status `P2P Langsung · 4 jalur` dan kontrol sesi.
- **FIRST VIEWPORT:** Pada desktop (`1440×900`), top bar minimal (`Private Share` di kiri, chip nama perangkat yang bisa diedit + pill status sinyal di kanan) di atas grid 2 kolom (`420px` kiri, `1fr` kanan) dengan bola cahaya oranye terbias tepat di celah antar kolom; kiri berisi kartu kaca buram aksi utama (`Mulai Sesi →` + kolom kapsul gabung kode) di atas dok obsidian status P2P, kanan berisi bidang porselen bersih (pratinjau 3 langkah ringkas saat idle, QR + kode raksasa saat menunggu, area drop + antrean transfer saat terhubung). Pada mobile (`390×844`), tumpukan vertikal ringkas menempatkan aksi utama langsung di atas lipatan dengan target sentuh ≥ 44px.
- **FORM:** Glass Prism Split-Deck, kandidat #3 dari daftar terarah (dipilih pengguna lewat papan keputusan Impeccable), `seed:bf08cf1e8f7e3eee`, diperkaya dengan kontinuitas koordinat spasial antar fase, status koridor 4 jalur P2P tanpa paragraf, kepadatan baris antrean yang mudah dipindai, dan hierarki skala angka tabular murni.
- **FINISH:** unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
