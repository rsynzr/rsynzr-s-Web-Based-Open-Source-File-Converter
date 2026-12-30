# Keamanan

Anggap semua file unggahan berbahaya.

## Yang sudah ada (tahap 0)
| Ancaman | Perlindungan | Lokasi |
| --- | --- | --- |
| Zip bomb (rasio, ukuran, jumlah) | Byte dihitung saat ekstraksi, batas per file, total, rasio, jumlah entri, waktu | packages/core/src/archive.ts |
| Zip bomb entri tumpang tindih | Ditolak | sama |
| Arsip bersarang | Tidak pernah diekstrak otomatis | sama |
| Path traversal, symlink, nama ganda | Ditolak, hasil parsial dihapus | sama |
| Command injection | Tanpa shell, daftar putih perintah, opsi bertipe | manifest.ts, exec.ts |
| Proses macet | Timeout, seluruh grup proses dimatikan | exec.ts |
| Container dibobol | Non-root, read-only, tanpa capability, batas RAM/CPU/PID, jaringan terpisah | compose.yaml |

## Tambahan tahap 1
- Unggahan maksimal 50 MB; gambar maksimal 50 megapiksel, diperiksa dari header sebelum decode.
- Tipe dideteksi dari isi file; loader libvips tak tepercaya diblokir.
- Batas waktu CPU dan ukuran output per proses (prlimit).
- Penyimpanan job berbasis tmpfs 1 GB, antrean dibatasi, ID job acak, POST lintas situs ditolak.
- Tahap 2: nama di dalam ZIP disanitasi, maksimal 500 file, unggahan ditolak saat penyimpanan hampir penuh.

## Wajib sebelum tahap terkait dirilis
- Sandbox per job (sandbox/sandbox.c): Landlock membatasi akses file ke pustaka sistem dan direktori job itu; seccomp memblokir socket, ptrace, dan kill. Worker menolak jalan tanpa sandbox. Butuh kernel Linux 5.13+ dengan Landlock aktif.
- Keterbatasan sandbox: bukan pemisahan sekuat VM atau gVisor, celah kernel tidak tertahan, dan /etc container bisa dibaca.
- FFmpeg hanya boleh protokol file dengan demuxer sesuai tipe terdeteksi; durasi maksimal 2 jam, sisi video maksimal 4096 piksel.
- Tahap 4: matikan makro dan tautan eksternal Office, batas ekspansi XML.
- Tahap 5: pelindung setara untuk 7z, tar, dan format lain. Pelindung saat ini hanya ZIP dan GZIP.
- Sebelum dibuka ke internet: TLS dan autentikasi di reverse proxy.
- Kunci image Docker dengan digest.

Laporkan celah lewat GitHub private vulnerability reporting, bukan issue publik.

## Tahap 4 dan akun
- Makro Office dimatikan, tautan tidak diperbarui. Khusus soffice, sandbox mengizinkan baca /proc, buat socket di /tmp, dan socket AF_UNIX.
- Kata sandi: scrypt. Sesi di memori, cookie HttpOnly SameSite=Strict. Pasang TLS dan COOKIE_SECURE=true sebelum dibuka ke internet.
- Belum ada: trial dihitung per IP dan hilang saat restart.
- pandoc tanpa --sandbox untuk hasil EPUB/DOCX (butuh file datanya); hanya Landlock yang membatasi, jadi /etc dan /usr container masih terbaca.

## Tahap 5: arsip (ZIP, 7z, TAR)
- Daftar isi diperiksa sebelum ekstraksi: maksimal 2000 entri dan 300 MB, tanpa enkripsi, tautan, path traversal, atau nama ganda.
- Arsip bersarang tidak dibuka. Job hanya bisa diakses pembuatnya (akun, atau IP untuk tamu).
- Pemulihan akun: kode acak sekali pakai, disimpan sebagai hash. Login dikunci 15 menit setelah 10 kali gagal per akun (bisa dipakai orang lain untuk mengunci akun).
