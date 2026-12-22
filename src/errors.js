const responses = [
  [/sudah ada\. Gunakan Edit setoran/i,
    "Setoran hari ini sudah tercatat. Gunakan `Edit setoran <nominal>` untuk mengubahnya."],
  [/Setoran untuk tanggal tersebut belum ada/i,
    "Belum ada setoran untuk tanggal itu, jadi belum bisa diedit. Periksa tanggal atau hubungi supervisor."],
  [/Sales hanya boleh (?:memasukkan|mengedit) setoran sendiri untuk hari ini/i,
    "Sales hanya dapat memasukkan atau mengedit setoran milik sendiri untuk hari ini. Untuk tanggal lain, hubungi supervisor."],
  [/merupakan hari libur/i,
    "Tanggal tersebut ditandai sebagai hari libur sehingga setoran tidak dapat dicatat."],
  [/cocok dengan beberapa baris Periode|Tanggal berada pada lebih dari satu periode/i,
    "Periode perusahaan saling tumpang tindih. Setoran belum diproses; supervisor perlu memperbaiki rentang pada tab Periode."],
  [/Periode untuk tanggal tersebut belum dikonfigurasi/i,
    "Periode perusahaan untuk tanggal tersebut belum tersedia. Hubungi supervisor untuk melengkapi tab Periode."],
  [/Target atau hari efektif pada sheet Periode tidak valid/i,
    "Pengaturan target atau hari efektif periode belum valid. Hubungi supervisor untuk memeriksa tab Periode."],
  [/Akun WhatsApp sales belum terdaftar/i,
    "Akun WhatsApp sales belum terdaftar dengan benar. Hubungi supervisor untuk memperbarui data sales."],
  [/Sales tidak ditemukan|Sales tujuan tidak ditemukan|Profil sales tidak aktif|Sales tujuan tidak valid/i,
    "Sales tidak ditemukan atau tidak aktif. Periksa nama dan status sales pada daftar."],
  [/Perintah ini hanya untuk supervisor|Akses tidak diizinkan/i,
    "Perintah ini hanya dapat dijalankan oleh supervisor."],
  [/Nomor pengirim tidak terdaftar atau tidak aktif/i,
    "Nomor Anda belum terdaftar atau sedang nonaktif. Hubungi supervisor untuk memeriksa akses."],
  [/Nominal harus berupa rupiah|Nominal target tidak valid|Nominal tidak valid/i,
    "Nominal tidak valid. Kirim angka rupiah positif, misalnya `500000` atau `500rb`."],
  [/Tanggal harus berformat|Tanggal kalender tidak valid/i,
    "Format tanggal tidak valid. Gunakan tanggal kalender yang benar dengan format `DD-MM-YYYY`."],
  [/Hari efektif harus bilangan bulat/i,
    "Hari efektif harus angka bulat antara 1 dan 31."],
  [/Pengaturan reminder tidak valid|REMINDER_ENABLED harus/i,
    "Jadwal reminder tidak valid. Gunakan format HH:MM, jam akhir setelah jam mulai, dan interval 1–1440 menit."],
  [/Layanan sedang sibuk/i,
    "Layanan sedang memproses permintaan lain. Tunggu sebentar, lalu coba kembali."],
  [/Database spreadsheet belum dikonfigurasi|Database spreadsheet tidak dapat dibuka/i,
    "Database bot belum dapat dibuka. Hubungi supervisor/admin untuk memeriksa konfigurasi spreadsheet pada Apps Script."],
  [/tidak merespons tepat waktu|tidak dapat dihubungi|respons yang tidak valid|Permintaan data gagal/i,
    "Layanan data sedang lambat atau tidak terhubung. Tunggu sebentar, lalu coba kembali. Jika perintah mungkin sudah diproses, cek setoran terlebih dahulu."],
  [/API Google Sheets belum dikonfigurasi|URL API Google Sheets tidak valid|Akses API ditolak|Sheet .* belum tersedia|Header sheet .* belum tersedia|Kolom sheet .* belum lengkap|Kolom .* tidak tersedia pada sheet/i,
    "Bot belum dapat membaca database karena konfigurasi Google Sheets bermasalah. Hubungi supervisor/admin."],
  [/tidak valid/i,
    "Data atau format perintah tidak valid. Ketik `HELP` untuk melihat contoh perintah yang benar."]
];

export function formatCommandError(error) {
  const message = String(error?.message || "");
  const response = responses.find(([pattern]) => pattern.test(message));
  if (response) return "❌ " + response[1];
  return "❌ Perintah belum dapat diproses. Coba kembali beberapa saat lagi; jika berulang, hubungi supervisor dengan waktu dan perintah yang dikirim.";
}
