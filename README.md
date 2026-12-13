# Fotocopy Jawara — demo cetak online

Simulasi responsive yang mengikuti gaya layar Figma mobile di folder `Figma/`. Aplikasi memakai Python standard library, SQLite, dan Web Crypto di browser; tidak memerlukan paket npm atau pip.

## Menjalankan

1. Pastikan Python 3.10+ tersedia.
2. Dari folder proyek, jalankan `python server.py`.
3. Buka `http://localhost:8000`.
4. Pilih **Cetak**, unggah PDF/JPG/PNG (maksimal 10 MB), lalu coba **Pratinjau**, **Hapus**, dan **Simulasi admin**.

Database lokal dibuat di `data/jawara.sqlite3`. Untuk mengulang demo dari database kosong, hentikan server lalu hapus file database tersebut.

## Yang dapat didemokan

- File dienkripsi dengan AES-256-GCM di browser sebelum dikirim ke server.
- SQLite hanya menyimpan nama/metadata, nonce, dan ciphertext; kunci per file disimpan di `sessionStorage` tab browser dan tidak dikirim lewat API.
- **Simulasi admin** menampilkan baris SQLite serta mengunduh blob terenkripsi (`.enc`), bukan dokumen yang bisa dibaca.
- **Hapus file** menjalankan `DELETE`, mengaktifkan SQLite `secure_delete`, lalu menjalankan `VACUUM`. Setelahnya, daftar admin menunjukkan baris sudah tidak ada dan endpoint unduh mengembalikan 404.

## Batas keamanan demo

Ini demonstrasi enkripsi sisi klien, bukan sistem produksi atau jaminan bahwa file mustahil dipulihkan dari media fisik. `secure_delete` dan `VACUUM` membersihkan konten database aktif, tetapi tidak dapat menghapus salinan dari snapshot, backup, cache, atau lapisan wear-leveling SSD. Kunci di `sessionStorage` dapat diakses JavaScript di origin ini dan akan hilang saat sesi tab berakhir; jika kuncinya hilang, file terenkripsi memang tidak dapat dibuka kembali.

Ancaman admin server hanya terbatas jika admin tidak dapat mengubah kode yang dijalankan browser atau mengakses perangkat pengguna. Produksi perlu autentikasi dan otorisasi, perlindungan XSS, pengiriman kode klien yang diaudit/terpisah dari kendali admin storage, manajemen kunci yang dirancang khusus, audit log, retensi/backup yang jelas, dan proses penghapusan yang sesuai kebijakan hukum. Jangan gunakan data sensitif nyata dalam demo ini.
