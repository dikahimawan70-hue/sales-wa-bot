function formatDuration(seconds) {
  let remaining = Math.max(0, Math.floor(seconds));
  const days = Math.floor(remaining / 86400);
  remaining %= 86400;
  const hours = Math.floor(remaining / 3600);
  remaining %= 3600;
  const minutes = Math.floor(remaining / 60);
  const parts = [];
  if (days) parts.push(days + " hari");
  if (hours) parts.push(hours + " jam");
  if (minutes || !parts.length) parts.push(minutes + " menit");
  return parts.join(" ");
}

function formatTime(date) {
  return new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).format(date) + " WIB";
}

function formatDate(date) {
  return new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta", day: "2-digit", month: "short", year: "numeric"
  }).format(new Date(date + "T00:00:00+07:00"));
}

export function buildHealthCheck(input) {
  const checks = input.checks || [];
  const backendErrors = checks.filter((item) => item.status === "ERROR");
  const backendWarnings = checks.filter((item) => item.status === "WARN");
  const apiNormal = input.apiConnected && backendErrors.length === 0;
  const criticalFailure = !input.socketConnected || !input.sheetsConnected || !apiNormal ||
    !input.schedulerRunning || !input.handlerOperational;
  const status = criticalFailure ? "ERROR" : (backendWarnings.length || input.errorCount ? "ATTENTION" : "NORMAL");
  const operations = input.operations || {};
  const period = operations.period;
  const memory = Math.round(input.rssBytes / 1024 / 1024);
  const limit = input.memoryLimitBytes ? Math.round(input.memoryLimitBytes / 1024 / 1024) + " MB" : "tidak tersedia";
  const warnings = [];
  if (!input.socketConnected) warnings.push("WhatsApp disconnected.");
  if (!input.sheetsConnected) warnings.push("Google Sheets tidak dapat diperiksa.");
  if (!apiNormal && input.apiConnected) warnings.push(...backendErrors.map((item) => item.name + ": " + item.detail));
  if (!input.apiConnected) warnings.push("Google Sheets/API tidak terhubung.");
  if (!input.schedulerRunning) warnings.push("Scheduler berhenti.");
  if (!input.handlerOperational) warnings.push("Message Handler tidak beroperasi.");
  if (input.errorCount) warnings.push(input.errorCount + " error tercatat.");
  warnings.push(...backendWarnings.map((item) => item.name + ": " + item.detail));

  const line = (ok, label, value) => (ok ? "🟢" : "🔴") + " " + label.padEnd(19) + ": " + value;
  const periodText = period ? formatDate(period.start_date) + " – " + formatDate(period.end_date) : "tidak tersedia";
  const reminder = input.reminderConfig;
  const reminderText = reminder
    ? (reminder.enabled ? "ON" : "OFF") + " | " + reminder.start + "–" + reminder.end + " / " + reminder.interval_minutes + " menit"
    : "tidak tersedia";
  const warningText = warnings.length ? warnings.join("\n") : "Tidak ada masalah.";
  const text = [
    "🩺 HEALTH CHECK BOT",
    "━━━━━━━━━━━━━━━━━━",
    line(true, "Status Bot", "ONLINE"),
    line(input.socketConnected, "WhatsApp", input.socketConnected ? "CONNECTED" : "DISCONNECTED"),
    line(input.sheetsConnected, "Google Sheets", input.sheetsConnected ? "CONNECTED" : "DISCONNECTED"),
    line(apiNormal, "Database/API", apiNormal ? "NORMAL" : "ERROR"),
    line(input.schedulerRunning, "Scheduler", input.schedulerRunning ? "RUNNING" : "STOPPED"),
    line(Boolean(reminder && input.schedulerRunning), "Reminder", reminderText),
    line(input.schedulerRunning, "Auto Recap", input.schedulerRunning ? "ON" : "OFF"),
    line(input.handlerOperational, "Message Handler", input.handlerOperational ? "NORMAL" : "ERROR"),
    "",
    "📊 OPERASIONAL",
    "━━━━━━━━━━━━━━━━━━",
    "👥 Sales Aktif      : " + (Number.isInteger(operations.active_sales) ? operations.active_sales : "tidak tersedia"),
    "📅 Periode          : " + periodText,
    "🎯 Target Harian    : " + (period ? "Rp" + new Intl.NumberFormat("id-ID").format(period.daily_target) : "tidak tersedia"),
    "📆 Hari Efektif     : " + (period ? period.effective_days + " hari" : "tidak tersedia"),
    "⏰ Reminder         : " + reminderText,
    "",
    "🤖 SISTEM",
    "━━━━━━━━━━━━━━━━━━",
    "⏱️ Uptime           : " + formatDuration(input.uptimeSeconds),
    "💾 Memory           : " + memory + " MB / " + limit,
    "🔄 Restart          : " + (Number.isInteger(input.restartCount) ? input.restartCount + "x" : "tidak tersedia"),
    "📨 Pesan diproses   : " + input.messageCount,
    "❌ Error            : " + input.errorCount,
    "🕐 Last activity    : " + (input.lastActivityAt ? formatTime(input.lastActivityAt) : "belum ada"),
    "",
    "⚠️ PERINGATAN",
    "━━━━━━━━━━━━━━━━━━",
    warningText,
    "",
    (status === "NORMAL" ? "✅ SISTEM NORMAL" : status === "ATTENTION" ? "⚠️ SISTEM ATTENTION" : "❌ SISTEM ERROR")
  ].join("\n");
  return { status, text };
}