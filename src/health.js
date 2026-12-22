function duration(seconds) {
  if (!Number.isFinite(seconds)) return "Belum diketahui";
  const minutes = Math.floor(Math.max(0, seconds) / 60);
  return Math.floor(minutes / 1440) + " hari " + Math.floor(minutes % 1440 / 60) + " jam " + minutes % 60 + " menit";
}

function lastTime(value) {
  if (!value || !Number.isFinite(new Date(value).getTime())) return "Belum diketahui";
  return new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).format(new Date(value)) + " WIB";
}

export function buildHealthCheck(input) {
  const checks = input.checks || [];
  const errors = input.errorStats || {};
  const check = name => checks.find(item => item.name === name)?.status;
  const actions = [];
  const apiHealth = input.apiHealth || [];
  const activeFailures = apiHealth.filter(item => item.failure);
  const recovered = apiHealth.filter(item => !item.failure && item.recoveredAt)
    .sort((a, b) => Date.parse(b.recoveredAt) - Date.parse(a.recoveredAt)).slice(0, 3);
  const add = (location, problem, solution) => actions.push({ location, problem, solution });
  const connected = input.socketStatus === "CONNECTED";
  const api = input.apiConnected ?? (input.sheetsStatus === "CONNECTED");
  const sheets = api && ["Sales", "Setoran", "Periode"].every(name => check(name) === "OK");
  const critical = !api || ["DISCONNECTED", "ERROR"].includes(input.socketStatus) || input.schedulerStatus === "STOPPED";
  if (!connected) add("WhatsApp", "Koneksi " + (input.socketStatus === "RECONNECTING" ? "sedang dipulihkan" : "belum tersambung"), "Periksa sesi WhatsApp dan log reconnect PM2.");
  if (!api) add("Apps Script / Sheets", "Permintaan API gagal", "Periksa deployment, izin Apps Script dan koneksi VPS.");
  else for (const name of ["Sales", "Setoran", "Periode"]) {
    if (check(name) !== "OK") add("Sheets / " + name, check(name) ? "Pemeriksaan gagal" : "Belum dapat diperiksa",
      "Periksa tab " + name + ", header dan izin spreadsheet.");
  }
  if (input.schedulerStatus !== "RUNNING") add("Scheduler", "Belum berjalan", "Periksa proses dan log PM2.");
  if (input.handlerStatus === "ATTENTION" || input.handlerStatus === "ERROR")
    add("Message handler", "Ada kegagalan pemrosesan pesan", "Periksa log handler di VPS.");
  if (checks.some(x => x.name === "Pengaturan reminder" && x.status === "ERROR"))
    add("Reminder", "Pengaturan tidak valid", "Periksa pengaturan reminder di Sheets.");
  const memoryHigh = Number.isFinite(input.memoryLimitBytes) && input.memoryLimitBytes > 0 &&
    input.rssBytes / input.memoryLimitBytes >= 0.85;
  if (memoryHigh) add("RAM", "Mendekati batas PM2", "Periksa penggunaan memori proses.");
  for (const item of activeFailures.slice(0, 5))
    add("Apps Script / " + item.action, item.failure + " · " + lastTime(item.failedAt),
      "Periksa koneksi dan log VPS. Terakhir berhasil " + lastTime(item.lastSuccessAt) + ".");
  const status = critical ? "CRITICAL" : actions.length || !sheets || !Number.isInteger(errors.total) ? "WARNING" : "HEALTHY";
  const label = { CRITICAL: "🔴 KRITIS", WARNING: "🟠 PERINGATAN", HEALTHY: "🟢 SEHAT" }[status];
  const state = value => value === "OK" ? "✅ Normal" : value ? "❌ Gagal" : "⚪ Belum diperiksa";
  const line = (name, value) => name.padEnd(13) + value;
  const reminder = input.reminderConfig;
  const text = [
    "🩺 CEK SISTEM", "━━━━━━━━━━━━━━━━━━", line("Status", label), "",
    "📡 LAYANAN",
    line("WhatsApp", connected ? "✅ Terhubung" : input.socketStatus === "RECONNECTING" ? "🟠 Menghubungkan ulang" : "❌ Terputus"),
    line("Apps Script", api ? "✅ " + (Number.isFinite(input.sheetsResponseMs) ? input.sheetsResponseMs + " ms" : "Terhubung") : "❌ Gagal"),
    line("Sheets", sheets ? "✅ Normal" : api ? "❌ Pemeriksaan gagal" : "⚪ Belum diperiksa"),
    line("Setoran", state(api ? check("Setoran") : null)),
    line("Piket", api && input.schedulerStatus === "RUNNING" ? "✅ Scheduler aktif" : "⚪ Belum dapat diperiksa"),
    line("Reminder", reminder ? reminder.enabled ? "✅ Aktif" : "⏸️ Nonaktif" : "⚪ Belum diperiksa"),
    line("Scheduler", input.schedulerStatus === "RUNNING" ? "✅ Berjalan" : "❌ Belum berjalan"),
    "", "📊 VPS", line("Uptime", duration(input.uptimeSeconds)),
    line("RAM", Number.isFinite(input.rssBytes) ? Math.round(input.rssBytes / 1048576) + " MB" : "Belum diketahui"),
    line("Restart", Number.isInteger(input.restartCount) ? input.restartCount + " kali" : "Belum diketahui"),
    line("Versi", /^[a-f0-9]{7,40}$/i.test(input.version || "") ? input.version.slice(0, 7) : "Belum diketahui"),
    "", "⚠️ ERROR", line("1 jam", errors.lastHour ?? "Belum diketahui"),
    line("24 jam", errors.last24Hours ?? "Belum diketahui"),
    ...(errors.lastErrorAt ? [line("Terakhir", lastTime(errors.lastErrorAt))] : []),
    line("API aktif", activeFailures.length),
    ...(recovered.length ? ["", "✅ API PULIH", ...recovered.map(item => item.action + " · " + lastTime(item.recoveredAt) +
      " · terakhir berhasil " + lastTime(item.lastSuccessAt))] : []),
    "", "🛠️ TINDAKAN",
    ...(actions.length ? actions.map((a, i) => (i + 1) + ". Lokasi: " + a.location + "\n   Masalah: " + a.problem + "\n   Solusi: " + a.solution)
      : ["✅ Tidak ada tindakan diperlukan."])
  ].join("\n");
  return { status, text };
}
