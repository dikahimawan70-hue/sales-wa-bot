function formatDuration(seconds) {
  if (!Number.isFinite(seconds)) return "N/A";
  let value = Math.max(0, Math.floor(seconds));
  const days = Math.floor(value / 86400); value %= 86400;
  const hours = Math.floor(value / 3600); value %= 3600;
  const minutes = Math.floor(value / 60);
  return days + "d " + String(hours).padStart(2, "0") + "h " + String(minutes).padStart(2, "0") + "m";
}

function formatTime(value) {
  if (!value) return "N/A";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).format(new Date(value)) + " WIB";
}

function formatDateTime(value) {
  if (!value) return "N/A";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta", day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).format(new Date(value)) + " WIB";
}

const REPORT_LABEL_WIDTH = 19;
const REPORT_LINE_WIDTH = 48;
const REPORT_VALUE_INDENT = " ".repeat(REPORT_LABEL_WIDTH + 2);

function wrapText(value, firstWidth, continuationWidth = firstWidth, indent = "") {
  const lines = [];
  let line = "";
  for (const word of String(value).split(/\s+/)) {
    const available = lines.length ? continuationWidth : firstWidth;
    if (line && Array.from(line + " " + word).length <= available) {
      line += " " + word;
      continue;
    }
    if (line) lines.push((lines.length ? indent : "") + line);
    line = "";
    const chars = Array.from(word);
    while (chars.length > (lines.length ? continuationWidth : firstWidth)) {
      const take = lines.length ? continuationWidth : firstWidth;
      lines.push((lines.length ? indent : "") + chars.splice(0, take).join(""));
    }
    line = chars.join("");
  }
  if (line) lines.push((lines.length ? indent : "") + line);
  return lines;
}

function formatReportLine(label, value) {
  const labelText = Array.from(label).join("").padEnd(REPORT_LABEL_WIDTH);
  const valueWidth = REPORT_LINE_WIDTH - REPORT_LABEL_WIDTH - 2;
  const values = wrapText(value, valueWidth, REPORT_LINE_WIDTH - REPORT_VALUE_INDENT.length, REPORT_VALUE_INDENT);
  return labelText + ": " + values[0] + (values.length > 1 ? "\n" + values.slice(1).join("\n") : "");
}

function statusFor(input, checks) {
  if (["ERROR", "DISCONNECTED"].includes(input.socketStatus) ||
      ["ERROR", "DISCONNECTED"].includes(input.sheetsStatus)) return "CRITICAL";
  if (!Number.isInteger(input.errorStats?.total)) return "WARNING";
  if (input.schedulerStatus === "STOPPED" || input.handlerStatus === "ERROR" ||
      input.handlerStatus === "ATTENTION" || checks.some((item) => item.status === "ERROR")) return "ATTENTION";
  if (input.socketStatus === "RECONNECTING" || input.sheetsStatus === "N/A" ||
      input.schedulerStatus === "N/A" || input.handlerStatus === "N/A" ||
      checks.some((item) => item.status === "WARN") || input.errorStats?.lastHour > 0 ||
      input.memoryLimitBytes && input.rssBytes / input.memoryLimitBytes >= 0.85) return "WARNING";
  if (input.socketStatus !== "CONNECTED" || input.sheetsStatus !== "CONNECTED" ||
      input.schedulerStatus !== "RUNNING" || input.handlerStatus !== "NORMAL") return "WARNING";
  return "HEALTHY";
}

export function buildHealthCheck(input) {
  const checks = input.checks || [];
  const operations = input.operations || {};
  const errors = input.errorStats || {};
  const health = statusFor(input, checks);
  const memory = input.memory || {};
  const memoryLimit = Number.isFinite(input.memoryLimitBytes)
    ? Math.round(input.memoryLimitBytes / 1048576) + " MB" : "N/A";
  const memoryLine = Number.isFinite(memory.heapUsedBytes)
    ? Math.round(memory.heapUsedBytes / 1048576) + " / " +
      Math.round(memory.heapTotalBytes / 1048576) + " MB heap; " +
      Math.round(memory.rssBytes / 1048576) + " MB RSS / " + memoryLimit
    : "N/A";
  const reminder = input.reminderConfig;
  const recommendations = [];
  if (input.socketStatus !== "CONNECTED") recommendations.push("Periksa koneksi WhatsApp dan proses reconnect.");
  if (input.sheetsStatus !== "CONNECTED") recommendations.push("Periksa koneksi Google Sheets dan akses API.");
  if (input.errorStats?.lastHour > 0) recommendations.push("Periksa kategori error dengan frekuensi tertinggi.");
  if (Number.isFinite(input.memoryLimitBytes) && input.rssBytes / input.memoryLimitBytes >= 0.85) recommendations.push("Evaluasi penggunaan memory aplikasi.");
  if (input.schedulerStatus !== "RUNNING" || input.handlerStatus !== "NORMAL") recommendations.push("Periksa Scheduler dan Message Handler.");
  if (!recommendations.length) recommendations.push("Tidak ada tindakan khusus. Sistem berjalan normal.");
  const actionLines = recommendations.slice(0, 5)
    .flatMap((text, i) => wrapText((i + 1) + ". " + text, REPORT_LINE_WIDTH, REPORT_LINE_WIDTH - 3, "   "));
  const line = formatReportLine;
  const text = [
    "```",
    "🩺 SALES BOT SYSTEM MONITOR",
    "━━━━━━━━━━━━━━━━━━━━",
    "",
    "🟢 CORE SERVICES",
    line("WhatsApp", input.socketStatus || "N/A"),
    line("Last Connected", formatDateTime(input.lastConnectedAt)),
    line("Google Sheets", input.sheetsStatus || "N/A"),
    line("Sheets Response", Number.isFinite(input.sheetsResponseMs) ? input.sheetsResponseMs + " ms" : "N/A"),
    line("Sheets Checks", (input.sheetsChecksSucceeded ?? "N/A") + " successful / " + (input.sheetsChecksFailed ?? "N/A") + " failed"),
    line("Scheduler", input.schedulerStatus || "N/A"),
    line("Message Handler", input.handlerStatus || "N/A"),
    line("Handler Counts", (input.messageCount ?? "N/A") + " processed / " +
      (Number.isInteger(input.messageIgnored) ? input.messageIgnored : "N/A") + " ignored / " +
      (Number.isInteger(input.messageFailures) ? input.messageFailures : "N/A") + " failed since restart"),
    line("Auto Recap", input.autoRecapStatus || "N/A"),
    line("Auto Recap Sent", Number.isInteger(errors.autoRecapSent) ? String(errors.autoRecapSent) : "N/A"),
    line("Auto Recap Failed", Number.isInteger(errors.AUTO_RECAP) ? String(errors.AUTO_RECAP) : "N/A"),
    line("Reminder", reminder ? (reminder.enabled ? "ACTIVE" : "OFF") : "N/A"),
    line("Reminder Schedule", reminder ? reminder.start + "-" + reminder.end + " / " + reminder.interval_minutes + " min" : "N/A"),
    line("Next Reminder", input.nextReminder || "N/A"),
    line("Reminder Sent", Number.isInteger(errors.reminderSent) ? String(errors.reminderSent) : "N/A"),
    line("Reminder Failed", Number.isInteger(errors.REMINDER) ? String(errors.REMINDER) : "N/A"),
    "",
    "━━━━━━━━━━━━━━━━━━━━",
    "",
    "📊 SYSTEM PERFORMANCE",
    line("Uptime", formatDuration(input.uptimeSeconds)),
    line("Memory", memoryLine),
    line("CPU", Number.isFinite(input.cpuPercent) ? input.cpuPercent.toFixed(1) + "%" : "N/A"),
    line("Restart", Number.isInteger(input.restartCount) ? input.restartCount + "x" : "N/A"),
    line("Last Activity", formatTime(input.lastActivityAt)),
    "",
    "━━━━━━━━━━━━━━━━━━━━",
    "",
    "🚨 ERROR ANALYTICS",
    line("Total Error", Number.isInteger(errors.total) ? String(errors.total) : "N/A"),
    line("Last 1 Hour", Number.isInteger(errors.lastHour) ? String(errors.lastHour) : "N/A"),
    line("Last 24 Hours", Number.isInteger(errors.last24Hours) ? String(errors.last24Hours) : "N/A"),
    line("WhatsApp Error", errors.WHATSAPP ?? "N/A"),
    line("Sheets Error", errors.GOOGLE_SHEETS ?? "N/A"),
    line("Scheduler Error", errors.SCHEDULER ?? "N/A"),
    line("Handler Error", errors.MESSAGE_HANDLER ?? "N/A"),
    line("Transaction Error", errors.TRANSACTION ?? "N/A"),
    line("Reminder Error", errors.REMINDER ?? "N/A"),
    line("Auto Recap Error", errors.AUTO_RECAP ?? "N/A"),
    line("History Since", formatDateTime(errors.since)),
    "",
    "━━━━━━━━━━━━━━━━━━━━",
    "",
    "🔄 RECOVERY STATUS",
    line("Last Restart", formatDateTime(input.lastRestartAt)),
    line("Restart Reason", input.restartReason || "Unknown"),
    line("Reconnect", input.reconnectStatus || "N/A"),
    line("Reconnect Count", Number.isInteger(input.reconnectCount) ? String(input.reconnectCount) : "N/A"),
    line("Reconnect Failures", Number.isInteger(input.reconnectFailures) ? String(input.reconnectFailures) : "N/A"),
    line("Pending Task", Number.isInteger(input.pendingTaskCount) ? String(input.pendingTaskCount) : "N/A"),
    line("Last Disconnect", formatDateTime(input.lastDisconnectedAt)),
    line("Disconnect Reason", input.disconnectReason || "N/A"),
    line("Last Recovery", formatDateTime(input.lastRecoveryAt)),
    "",
    "━━━━━━━━━━━━━━━━━━━━",
    "",
    "⚠️ TINDAKAN DIPERLUKAN",
    ...actionLines,
    "",
    "━━━━━━━━━━━━━━━━━━━━",
    "",
    "⚠️ SYSTEM STATUS: " + health,
    "```"
  ].join("\n");
  return { status: health, text };
}
