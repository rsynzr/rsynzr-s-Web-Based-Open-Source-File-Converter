# OmniConvert

File converter open source yang di-host sendiri. Status: tahap 3. Konversi satuan dan massal gambar, video (MP4, MOV, MKV, WebM, AVI), audio (MP3, WAV, FLAC, OGG, M4A, AAC, Opus) dan subtitle (SRT, VTT, ASS), unduh ZIP.
Butuh kernel Linux 5.13+ (Landlock). Video hanya trek video dan audio pertama; subtitle di dalam video tidak ikut. File dihapus sekitar 1 jam setelah dibuat.
Metadata (EXIF, GPS, profil warna) dibuang dari hasil.

## Menjalankan
Butuh Docker dengan Compose v2.

    ./start.sh

Buka http://127.0.0.1:8080.

## Mengembangkan
    npm ci --ignore-scripts
    npm test
    npm run build

## Manifest plugin
Satu file JSON di `plugins/`, contohnya `image-vips.json`.

| Field | Aturan |
| --- | --- |
| id | huruf kecil, angka, tanda hubung |
| command | vips, ffmpeg, pandoc, soffice, atau 7zz |
| inputs, outputs | daftar ekstensi |
| args | array argumen; placeholder {input}, {output}, {namaOpsi} |
| suffix | opsi per format hasil, misalnya [Q={quality}] |
| options | tipe integer (min, max, default) atau enum (values, default) |
| timeoutSeconds | 1 sampai 3600 |

Field `suffix` berisi opsi simpan per format hasil.

Lisensi: AGPL-3.0-or-later. Lihat SECURITY.md untuk model keamanan.

## Uji beban
    node scripts/load.mjs http://127.0.0.1:8080 gambar.png

## Tahap 4 sampai 7
- Tambahan: Office/ODF/RTF ke PDF, EPUB, PDF ke teks, OCR, arsip ZIP/7z/TAR, GIF dan TIFF (bingkai pertama).
- Enkripsi file .omni (AES-256-GCM, PBKDF2 600.000 iterasi) di browser; butuh HTTPS atau localhost.
- `.env`: GITHUB_URL, dan DOMAIN untuk TLS: `docker compose -f compose.yaml -f compose.tls.yaml up -d --build`
- Metadata: baca, hapus, tulis (ExifTool). PDF hanya dibaca.
- `.env`: SUPPORT_URL (halaman donasi) dan CONTACT_URL (https: atau mailto:).
