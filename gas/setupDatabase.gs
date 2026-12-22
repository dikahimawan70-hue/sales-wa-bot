// Run from the spreadsheet-bound editor once to connect the web app to this database.
function configureDatabaseSpreadsheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error("Jalankan configureDatabaseSpreadsheet dari editor spreadsheet yang dipakai bot.");
  const properties = PropertiesService.getScriptProperties();
  const id = ss.getId();
  const existing = properties.getProperty("SPREADSHEET_ID");
  if (existing && existing !== id) {
    throw new Error("SPREADSHEET_ID sudah menunjuk spreadsheet lain. Periksa Script Properties sebelum mengubahnya.");
  }
  properties.setProperty("SPREADSHEET_ID", id);
  Logger.log("Database spreadsheet berhasil dikonfigurasi.");
}

function setupDatabase() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error("Jalankan setupDatabase dari spreadsheet yang akan dipakai bot.");
  configureDatabaseSpreadsheet();

  const structures = {
    Sales: [
      "ID", "Nama", "Nomor WhatsApp", "Role", "Status", "Tanggal Bergabung"
    ],
    Periode: [
      "ID", "Nama", "Tanggal Mulai", "Tanggal Selesai", "Hari Efektif", "Target Harian", "Status"
    ],
    Setoran: [
      "ID", "Tanggal", "Periode ID", "Sales ID", "Nama Sales", "Nominal",
      "Penginput", "Waktu Input", "Status", "Waktu Update", "Message ID"
    ],
    Log_Edit: [
      "Waktu", "ID Setoran", "Sales ID", "Nama Sales", "Tanggal Setoran",
      "Nominal Lama", "Nominal Baru", "Pengubah", "Keterangan", "Message ID", "Status"
    ],
    Config_Log: ["timestamp", "actor", "config_key", "old_value", "new_value", "message_id", "status"],
    Pengaturan: ["Parameter", "Nilai", "Keterangan"],
    Reminder_Log: [
      "Tanggal", "Waktu", "Sales ID", "Nama Sales", "Status", "WhatsApp Message ID", "Waktu Update"
    ],
    Daily_Report_Log: [
      "Tanggal", "Status", "WhatsApp Message ID", "Waktu Update",
      "Dirty", "Claim Signature", "Sent Signature"
    ],
    Transaction_Log: [
      "Message ID", "Actor Phone", "Sales ID", "Sales Name", "Tanggal", "Amount",
      "Status", "Confirmation Status", "Confirmation Message ID",
      "Confirmation Updated At", "Uncertain Notified", "Reconcile Attempts", "Reconcile Updated At", "Updated At"
    ],
    Ranking_Log: ["Report Key", "Report Type", "Period ID", "Start Date", "End Date", "Status", "WhatsApp Message ID", "Updated At"]
  };

  Object.entries(structures).forEach(([name, headers]) => {
    let sheet = ss.getSheetByName(name);
    if (!sheet) sheet = ss.insertSheet(name);

    // Existing rows and headers stay untouched; the bot adds any newer columns it needs.
    if (sheet.getLastRow() === 0) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      sheet.getRange(1, 1, 1, headers.length)
        .setFontWeight("bold")
        .setBackground("#d9ead3");
      sheet.setFrozenRows(1);
      sheet.autoResizeColumns(1, headers.length);
    }
  });

  const settings = ss.getSheetByName("Pengaturan");
  if (settings.getLastRow() === 1) {
    settings.getRange(2, 1, 2, 3).setValues([
      ["TARGET_HARIAN", 500000, "Default target harian; target pada Periode akan dipakai jika diisi"],
      ["HOLIDAY_DATES", "", "Tanggal libur tambahan, pisahkan dengan koma (YYYY-MM-DD)"]
    ]);
  }

  SpreadsheetApp.flush();
  Logger.log("Database berhasil disiapkan: " + ss.getUrl());
}
