export function helpFor(role) {
  if (role === "SUPERVISOR") {
    return ["📋 HELP SUPERVISOR", "Setoran <nama> <nominal>", "Edit setoran <nama> <nominal>", "Edit setoran <nama> <tanggal> <nominal>", "Total setoran <nama>", "Total setoran hari ini", "Rekap tim", "Setting target <nominal>", "Setting hari efektif <jumlah>", "Aktifkan sales <nama>", "Nonaktifkan sales <nama>", "Periode", "Cek sistem", "INFO GRUP (hasil dikirim ke chat pribadi)", "Reminder", "Preview reminder", "Riwayat reminder", "Setting reminder <ON|OFF> <jam_mulai> <jam_selesai> <interval_menit>", "Jadwal piket", "Ubah giliran piket", "Stop pengingat", "Pilih piket <nomor>", "Konfirmasi piket", "TIDAK HADIR (balas pengingat piket di grup)", "Ranking mingguan", "Setting ranking mingguan <ON|OFF> <hari> <HH:MM>"].join("\n");
  }
  if (role === "SALES") {
    return ["📋 HELP SALES", "Setoran <nominal>", "Edit setoran <nominal>", "Setoran hari ini", "Total setoran", "Rekap", "Target"].join("\n");
  }
  return null;
}
