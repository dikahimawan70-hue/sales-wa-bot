import "dotenv/config";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import makeWASocket, { DEFAULT_CONNECTION_CONFIG, DisconnectReason, fetchLatestWaWebVersion, generateMessageID, useMultiFileAuthState } from "@whiskeysockets/baileys";
import { Boom } from "@hapi/boom";
import pino from "pino";
import qrcode from "qrcode-terminal";
import { apiDiagnostic, callApi, setApiFailureObserver, setApiHealthObserver, validateApiConfiguration } from "./api.js";
import { createApiHealthTracker } from "./api-health.js";
import { sendDepositConfirmation } from "./deposit-confirmation.js";
import { reconnectDelay, requiresPairing } from "./whatsapp-reconnect.js";
import { createReadRefreshCooldown } from "./read-refresh.js";
import { createScheduledPollDelay } from "./scheduled-poll-delay.js";
import { deliverDailyReport } from "./daily-report-delivery.js";
import { findActiveUser } from "./users.js";
import { formatRupiah, isKnownCommand, parseAmount, parseDateInput, splitTrailingAmount, todayJakarta } from "./commands.js";
import { helpFor } from "./help.js";
import { formatCommandError } from "./errors.js";
import { reminderDefaults, reminderPreviewTimes, validateReminderConfig } from "./reminder-config.js";
import { buildHealthCheck } from "./health.js";
import { readMonitoringErrors, recordMonitoringError, summarizeMonitoringErrors } from "./monitoring-log.js";
import { canRunInChat, isCommandChat, isPrivateWhatsAppChat } from "./message-routing.js";
import { dutyMessage, handleDutyConfirmation } from "./loading-duty.js";

const dutySelections = new Map();
const readRefreshCooldown = createReadRefreshCooldown();
const scheduledPollDelay = createScheduledPollDelay({ transition: ({ name, type, code, lastSuccessAt }) => {
  void recordMonitoringError({ category: "GOOGLE_SHEETS", source: "poll:" + name, type,
    severity: type === "ERROR" ? "ERROR" : "INFO", message: (code || "API recovered") +
      (lastSuccessAt ? " lastSuccessAt=" + new Date(lastSuccessAt).toISOString() : "") });
} });
const apiHealth = createApiHealthTracker(({ action, type, code, lastSuccessAt }) => {
  void recordMonitoringError({ category: "GOOGLE_SHEETS", source: "api:" + action,
    type, severity: type === "ERROR" ? "ERROR" : "INFO",
    message: (code || "API recovered") + (lastSuccessAt ? " lastSuccessAt=" + lastSuccessAt : "") });
});

const allowedGroupId = process.env.BOT_GROUP_ID;
const require = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);
const pm2Config = (() => { try { return require("../ecosystem.config.cjs"); } catch { return null; } })();
const pm2App = pm2Config?.apps?.find((app) => app.name === "sales-wa-bot");
const memoryLimit = String(pm2App?.max_memory_restart || "").match(/^(\d+)([KMG]?)$/i);
const memoryLimitBytes = memoryLimit
  ? Number(memoryLimit[1]) * ({ K: 1024, M: 1024 ** 2, G: 1024 ** 3 }[memoryLimit[2].toUpperCase()] || 1)
  : null;
let whatsappConnected = false;
let schedulerRunning = false;
let messagesProcessed = 0;
let messagesIgnored = 0;
let messageFailures = 0;
let handlerFailureActive = false;
let sheetsChecksSucceeded = 0;
let sheetsChecksFailed = 0;
let lastActivityAt = null;
let reconnectTotal = 0;
let reconnectFailures = 0;
let lastConnectedAt = null;
let lastDisconnectedAt = null;
let lastDisconnectReason = null;
let reconnecting = false;

function errorCategory(message) {
  const value = String(message || "").toLowerCase();
  if (/whatsapp|reconnect|sesi/.test(value)) return "WHATSAPP";
  if (/reminder|pengingat/.test(value)) return "REMINDER";
  if (/sheets|spreadsheet|api gagal/.test(value)) return "GOOGLE_SHEETS";
  if (/ranking/.test(value)) return "SCHEDULER";
  if (/rekap/.test(value)) return "AUTO_RECAP";
  if (/setoran|transaksi|transaction/.test(value)) return "TRANSACTION";
  if (/terjadwal|scheduler/.test(value)) return "SCHEDULER";
  if (/perintah|handler/.test(value)) return "MESSAGE_HANDLER";
  return "SYSTEM";
}

function logError(...args) {
  const message = args.map((part) => typeof part === "string" ? part : "").join(" ").trim() || "Operational error";
  const category = errorCategory(message);
  void recordMonitoringError({ category, source: category, message });
  const safeMessage = message.replace(/\b(token|password|secret|api[_ -]?key)\s*[:=]\s*\S+/gi, "$1=[redacted]")
    .replace(/\b\d{7,}\b/g, "[number]").slice(0, 240);
  console.error("[monitor:" + category + "] " + safeMessage);
}
const processedMessages = new Set();
const completedSlots = new Set();
let reconnectAttempts = 0;
let reconnectTimer;
let activeSocket;
let connectionStarting = false;

function scheduleWhatsAppReconnect() {
  if (reconnectTimer) return;
  const delay = reconnectDelay(reconnectAttempts++);
  reconnecting = true;
  reconnectTotal++;
  console.warn("Mencoba menyambungkan ulang dalam " + Math.ceil(delay / 1000) + " detik.");
  reconnectTimer = setTimeout(() => {
    reconnectTimer = undefined;
    startBot().catch(() => {
      logError("Penyambungan ulang WhatsApp gagal; akan dicoba kembali.");
      scheduleWhatsAppReconnect();
    });
  }, delay);
}
let reportRetryAfter = 0;
let reportFailureCount = 0;
let scheduledRunInProgress = false;
const defaultReminderConfig = reminderDefaults();
let activeReminderConfig = { ...defaultReminderConfig, source: "ENV" };
let reminderConfigRefreshErrorAt = 0;
let reminderConfigLastRefreshAt = 0;
let weeklyRankingConfig = { enabled: true, weekday: 6, time: "20:00" };
let weeklyRankingConfigLastRefreshAt = 0;
let weeklyRankingCheckedDate = "";
let periodRankingCheckedDate = "";

function normalizePhone(jid) {
  if (!jid) return null;
  const number = jid.split("@")[0].split(":")[0].replace(/\D/g, "");
  return number || null;
}

async function resolveSenderPhone(sock, message) {
  const participant = message.key.participant || message.key.remoteJid;
  if (participant?.endsWith("@s.whatsapp.net")) return normalizePhone(participant);
  if (participant?.endsWith("@lid")) {
    try {
      const pn = await sock.signalRepository.lidMapping.getPNForLID(participant);
      if (pn) return normalizePhone(pn);
    } catch {
      console.warn("Gagal mengidentifikasi pengirim.");
    }
  }
  const alternative = message.key.participantPn || message.key.participantAlt || message.key.remoteJidAlt;
  return alternative?.endsWith("@s.whatsapp.net") ? normalizePhone(alternative) : null;
}

function getMessageText(message) {
  return (message?.message?.conversation ||
    message?.message?.extendedTextMessage?.text ||
    message?.message?.imageMessage?.caption ||
    message?.message?.videoMessage?.caption || "").trim();
}

function formatRows(title, rows) {
  if (!rows?.length) return title + "\nBelum ada data.";
  return title + "\n" + rows.map((row) =>
    "- " + row.nama + ": " + formatRupiah(row.amount) +
    (row.target_met === undefined ? "" : row.target_met ? " ✅" : " ❌")
  ).join("\n");
}

function dueReminderSlots(date, time, config) {
  const toMinutes = (clock) => {
    const parts = String(clock).split(":");
    const hour = Number(parts[0]);
    const minute = Number(parts[1]);
    if (parts.length !== 2 || parts[0].length !== 2 || parts[1].length !== 2 || hour > 23 || minute > 59) {
      throw new Error("Konfigurasi waktu reminder tidak valid.");
    }
    return hour * 60 + minute;
  };
  const start = toMinutes(config.start);
  const end = toMinutes(config.end);
  const current = Math.min(toMinutes(time), end);
  if (!Number.isInteger(config.interval_minutes) || config.interval_minutes < 1 || start > end) throw new Error("Konfigurasi interval reminder tidak valid.");
  const slots = [];
  for (let minute = start; minute <= current; minute += config.interval_minutes) {
    const clock = String(Math.floor(minute / 60)).padStart(2, "0") + ":" + String(minute % 60).padStart(2, "0");
    const slot = date + "T" + clock;
    if (!completedSlots.has(slot)) slots.push({ slot, clock });
  }
  return slots;
}

async function refreshReminderConfig(force = false) {
  if (!force && reminderConfigLastRefreshAt && Date.now() - reminderConfigLastRefreshAt < 5 * 60_000) {
    return activeReminderConfig;
  }
  if (!force && !readRefreshCooldown.allowed("reminder")) return activeReminderConfig;
  let result;
  try {
    result = await callApi("getReminderConfig", { defaults: defaultReminderConfig });
    readRefreshCooldown.succeeded("reminder");
  } catch (error) {
    readRefreshCooldown.failed("reminder");
    throw error;
  }
  activeReminderConfig = {
    ...validateReminderConfig(result.reminder),
    source: result.reminder.source || "SPREADSHEET"
  };
  reminderConfigRefreshErrorAt = 0;
  reminderConfigLastRefreshAt = Date.now();
  return activeReminderConfig;
}

function reminderConfigText(config) {
  const status = config.enabled ? "AKTIF" : "NONAKTIF";
  const source = config.source === "SPREADSHEET" ? "Spreadsheet" :
    config.source === "MIXED" ? "campuran Spreadsheet/server" : "fallback server";
  return status + " | WIB " + config.start + "–" + config.end + " | setiap " +
    config.interval_minutes + " menit | sumber: " + source;
}

function reminderPreviewText(config) {
  const times = reminderPreviewTimes(config);
  const shown = times.length <= 18 ? times : times.slice(0, 10).concat(["…"], times.slice(-3));
  return "Pratinjau jadwal reminder\n" + reminderConfigText(config) +
    "\nWaktu: " + shown.join(", ") +
    (times.length > shown.length ? "\nTotal " + times.length + " jadwal." : "");
}

async function refreshWeeklyRankingConfig() {
  if (weeklyRankingConfigLastRefreshAt && Date.now() - weeklyRankingConfigLastRefreshAt < 5 * 60_000) return weeklyRankingConfig;
  if (!readRefreshCooldown.allowed("ranking")) return null;
  let result;
  try {
    result = await callApi("getWeeklyRankingConfig");
    readRefreshCooldown.succeeded("ranking");
  } catch (error) {
    readRefreshCooldown.failed("ranking");
    throw error;
  }
  weeklyRankingConfig = result.config;
  weeklyRankingConfigLastRefreshAt = Date.now();
  return weeklyRankingConfig;
}

function weeklyRankingText(report) {
  const dates = (value) => new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta", day: "2-digit", month: "short", year: "numeric"
  }).format(new Date(value + "T00:00:00+07:00"));
  const medals = ["🥇", "🥈", "🥉"];
  const rows = report.ranking.map((item, index) =>
    medals[index] + " " + (index + 1) + ". " + item.name +
    "\n💰 Total Setoran: " + formatRupiah(item.total) +
    "\n📊 Pencapaian: " + item.achievement + "%" +
    "\n✅ Target Harian Tercapai: " + item.achieved_days + " hari"
  );
  return "🏆 RANKING SALES MINGGUAN\n━━━━━━━━━━━━━━━━━━\n📅 Periode: " +
    dates(report.start_date) + " – " + dates(report.end_date) + "\n\n" +
    rows.join("\n\n") + "\n\n━━━━━━━━━━━━━━━━━━\n📊 TOTAL PENCAPAIAN TIM" +
    "\n💰 Total Setoran: " + formatRupiah(report.team_total) +
    "\n🎯 Target Tim: " + formatRupiah(report.team_target) +
    "\n📈 Achievement: " + report.team_achievement + "%";
}

async function sendWeeklyRanking(sock, scheduledDate) {
  const claimed = await callApi("claimWeeklyRanking", {
    date: scheduledDate, outbound_message_id: generateMessageID()
  });
  if (!claimed.report) return claimed.complete === true;
  try {
    await sock.sendMessage(allowedGroupId, { text: weeklyRankingText(claimed.report) }, {
      messageId: claimed.report.outbound_message_id
    });
    await callApi("finishRanking", {
      report_key: claimed.report.report_key, success: true,
      whatsapp_message_id: claimed.report.outbound_message_id
    });
    return true;
  } catch (error) {
    try { await callApi("finishRanking", {
      report_key: claimed.report.report_key, success: false,
      whatsapp_message_id: claimed.report.outbound_message_id
    }); } catch {}
    throw error;
  }
}

async function sendPeriodEndRanking(sock) {
  const claimed = await callApi("claimNextPeriodRanking", { outbound_message_id: generateMessageID() });
  const report = claimed.report;
  if (!report) return claimed.complete === true;
  const dates = (value) => new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta", day: "2-digit", month: "short", year: "numeric"
  }).format(new Date(value + "T00:00:00+07:00"));
  const medals = ["🥇 JUARA 1", "🥈 JUARA 2", "🥉 JUARA 3"];
  const entries = report.ranking.map((item, index) => index === 0
    ? medals[index] + " – " + item.name +
      "\n💰 Total Setoran: " + formatRupiah(item.total) +
      "\n🎯 Target Periode: " + formatRupiah(item.target) +
      "\n📊 Achievement: " + item.achievement + "%" +
      "\n✅ Hari Tercapai: " + item.achieved_days +
      "\n❌ Hari Tidak Tercapai: " + item.missed_days
    : medals[index] + " – " + item.name +
      "\n💰 Total Setoran: " + formatRupiah(item.total) +
      "\n📊 Achievement: " + item.achievement + "%"
  );
  const message = "🏆 RANKING AKHIR PERIODE\n━━━━━━━━━━━━━━━━━━" +
    "\n📅 Periode: " + dates(report.start_date) + " – " + dates(report.end_date) +
    "\n📆 Hari Efektif: " + report.effective_days +
    "\n🎯 Target Harian: " + formatRupiah(report.daily_target) +
    "\n\n" + entries.join("\n\n") +
    "\n\n━━━━━━━━━━━━━━━━━━\n📊 REKAP TIM" +
    "\n👥 Sales Aktif: " + report.active_sales +
    "\n🎯 Target Tim: " + formatRupiah(report.team_target) +
    "\n💰 Total Setoran: " + formatRupiah(report.team_total) +
    "\n📈 Achievement Tim: " + report.team_achievement + "%" +
    "\n⚠️ Kekurangan Target: " + formatRupiah(report.team_shortfall);
  try {
    await sock.sendMessage(allowedGroupId, { text: message }, { messageId: report.outbound_message_id });
    await callApi("finishRanking", {
      report_key: report.report_key, success: true, whatsapp_message_id: report.outbound_message_id
    });
    return true;
  } catch (error) {
    try { await callApi("finishRanking", {
      report_key: report.report_key, success: false, whatsapp_message_id: report.outbound_message_id
    }); } catch {}
    throw error;
  }
}

function reminderConfigRefreshError(error) {
  const message = String(error?.message || "");
  if (/Pengaturan reminder tidak valid|REMINDER_ENABLED harus/i.test(message)) {
    return "Format di Pengaturan belum sesuai. Periksa REMINDER_ENABLED (ON/OFF), REMINDER_START/END (HH:MM), dan REMINDER_INTERVAL(_MINUTES) (1–1440).";
  }
  if (/REMINDER_CONFIG pada sheet tidak valid/i.test(message)) {
    return "Nilai REMINDER_CONFIG di Pengaturan bukan konfigurasi JSON yang valid. Gunakan perintah SETTING REMINDER agar format dibuat otomatis.";
  }
  return formatCommandError(error);
}

function findSalesByName(sales, name) {
  const matches = sales.filter((item) => String(item.nama || "").toLowerCase() === name.toLowerCase());
  return matches.length === 1 ? matches[0] : null;
}

function isAmbiguousApiError(error) {
  return ["API_TIMEOUT", "API_NETWORK", "API_INVALID_RESPONSE", "API_SERVER"].includes(error?.code);
}

async function pollTransactionStatus(transaction) {
  let latest = null;
  for (const delay of [1500, 3000, 5000]) {
    await new Promise((resolve) => setTimeout(resolve, delay));
    try {
      latest = await callApi("getTransactionStatus", {
        actor_phone: transaction.actor_phone, message_id: transaction.message_id
      });
      if (latest.status === "SAVED" || latest.status === "CONFLICT") return latest;
    } catch (error) {
      console.warn("Pemeriksaan ulang transaksi gagal:", error.message);
    }
  }
  return latest || { status: "UNKNOWN" };
}

async function sendClaimedTransactionConfirmation(sock, saved) {
  return sendDepositConfirmation({ saved, callApi, formatAmount: formatRupiah,
    send: (content, options) => sock.sendMessage(allowedGroupId, content, options),
    log: message => logError(message) });
}

async function confirmSavedTransaction(sock, transaction) {
  try {
    const claim = await callApi("claimTransactionConfirmation", {
      actor_phone: transaction.actor_phone,
      message_id: transaction.message_id,
      outbound_message_id: generateMessageID()
    });
    return claim.transaction ? sendClaimedTransactionConfirmation(sock, claim.transaction) : false;
  } catch (error) {
    logError("Klaim konfirmasi setoran gagal:", error.message);
    return false;
  }
}

async function sendUncertainTransactionNotice(sock, transaction, reply) {
  const result = await callApi("markTransactionUncertain", transaction);
  if (result.status === "SAVED") {
    await confirmSavedTransaction(sock, transaction);
    return;
  }
  if (result.status !== "UNCERTAIN") {
    console.info("Rekonsiliasi setoran:", JSON.stringify({ outcome: result.status || "UNKNOWN", message_id: transaction.message_id }));
    await reply("⚠️ Status setoran belum dapat dipastikan. Jangan kirim ulang dulu; cek setoran terlebih dahulu atau hubungi supervisor.");
    return;
  }
  const notice = await callApi("claimTransactionUncertainNotice", transaction);
  if (notice.claimed) {
    console.info("Rekonsiliasi setoran:", JSON.stringify({ outcome: "UNCERTAIN", message_id: transaction.message_id }));
    await reply("⚠️ Status setoran belum dapat dipastikan. Jangan kirim ulang dulu; cek setoran terlebih dahulu atau hubungi supervisor.");
  }
}

async function submitDepositTransaction(sock, transaction, reply) {
  let registration;
  try {
    registration = await callApi("registerTransaction", transaction);
  } catch (error) {
    if (!isAmbiguousApiError(error)) throw error;
    const status = await pollTransactionStatus(transaction);
    if (status.status === "NOT_FOUND") {
      await sendUncertainTransactionNotice(sock, transaction, reply);
      return;
    }
    registration = { status: status.status };
  }

  if (registration.status === "REJECTED") throw new Error("Transaksi setoran ini sudah ditolak.");
  if (registration.status === "UNCERTAIN") {
    const status = await pollTransactionStatus(transaction);
    if (status.status !== "SAVED") {
      await sendUncertainTransactionNotice(sock, transaction, reply);
      return;
    }
  } else if (registration.status !== "SAVED") {
    try {
      await callApi("saveDeposit", transaction);
    } catch (error) {
      const status = await pollTransactionStatus(transaction);
      if (status.status !== "SAVED") {
        if (isAmbiguousApiError(error)) {
          await sendUncertainTransactionNotice(sock, transaction, reply);
          return;
        }
        try { await callApi("markTransactionRejected", transaction); } catch {}
        throw error;
      }
    }
  }

  const sent = await confirmSavedTransaction(sock, transaction);
  if (!sent) {
    console.info("Rekonsiliasi setoran:", JSON.stringify({ outcome: "CONFIRMATION_QUEUED", message_id: transaction.message_id }));
  }
}

async function recoverPendingTransaction(sock) {
  const result = await callApi("claimNextPendingTransaction");
  const transaction = result.transaction;
  if (!transaction) return;
  if (transaction.status === "SAVED") {
    await confirmSavedTransaction(sock, transaction);
    return;
  }
  const status = await pollTransactionStatus(transaction);
  if (status.status === "SAVED") {
    await confirmSavedTransaction(sock, transaction);
  } else if (transaction.reconcile_attempts >= 3) {
    await sendUncertainTransactionNotice(sock, transaction, (body) => sock.sendMessage(allowedGroupId, { text: body }));
  }
}

async function getPm2Runtime() {
  if (!process.env.pm_id) return {};
  try {
    const { stdout } = await execFileAsync("pm2", ["jlist"], { timeout: 1500, maxBuffer: 1024 * 1024 });
    const apps = JSON.parse(stdout);
    const current = apps.find((app) => String(app.pm2_env?.pm_id) === String(process.env.pm_id));
    return {
      restartCount: Number.isInteger(current?.pm2_env?.restart_time) ? current.pm2_env.restart_time : null,
      lastRestartAt: Number.isFinite(current?.pm2_env?.pm_uptime) ? new Date(current.pm2_env.pm_uptime) : null
    };
  } catch {
    return {};
  }
}

function getNextReminder(config) {
  try {
    if (!config?.enabled) return "N/A";
    const times = reminderPreviewTimes(config);
    if (!times.length) return "N/A";
    const clock = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
    }).format(new Date());
    const next = times.find((time) => time > clock);
    return (next ? "Today " + next : "Next day " + times[0]) + " WIB";
  } catch { return "N/A"; }
}

async function deliverDutyJob(sock, job) {
  let success=false;
  try {
    await sock.sendMessage(allowedGroupId,dutyMessage(job),{messageId:job.message_id});
    success=true;
  } catch { logError("Pengingat piket gagal dikirim."); }
  try { await callApi("finishDuty",{date:job.date,slot:job.slot,success,message_id:job.message_id}); }
  catch { logError("Status pengingat piket belum tercatat."); }
}

async function handleCommand({ sock, message, text, user, senderPhone }) {
  const reply = (body) => sock.sendMessage(message.key.remoteJid, { text: body });
  const lower = text.toLowerCase().trim();
  const requestId = message.key.id;

  if (lower === "tidak hadir") {
    if (user.role !== "SUPERVISOR") { await reply("Perintah ini khusus supervisor."); return; }
    const quoted = message.message?.extendedTextMessage?.contextInfo?.stanzaId;
    if (message.key.remoteJid !== allowedGroupId || !quoted) {
      await reply("Balas pesan pengingat piket aktif di grup dengan TIDAK HADIR."); return;
    }
    const result = await callApi("absentDuty", {actor_phone:senderPhone,message_id:requestId,
      quoted_id:quoted,outbound_message_id:generateMessageID()});
    if (result.replay) return;
    if (result.job) await deliverDutyJob(sock,result.job);
    else await reply("✅ Penggantian piket tersimpan. Konfirmasi pengganti mengikuti jadwal berikutnya.");
    return;
  }

  if (lower === "hadir") {
    await handleDutyConfirmation({ message, senderPhone, callApi, reply });
    return;
  }
  if (["jadwal piket", "ubah giliran piket", "stop pengingat"].includes(lower) || /^(pilih piket|konfirmasi piket)\b/i.test(text)) {
    if (user.role !== "SUPERVISOR") return;
    const actor_phone = senderPhone;
    if (lower === "stop pengingat") {
      await callApi("stopDuty", {actor_phone, message_id: requestId});
      await reply("⏹️ Pengingat piket hari ini dihentikan.");
    } else if (lower === "jadwal piket" || lower === "ubah giliran piket") {
      const r = await callApi("listDuty", {actor_phone});
      await reply("📅 JADWAL PIKET LOADING\n" + r.days.map((d,i)=> (i+1)+". "+d.date+" : "+d.name).join("\n") + "\nMinggu : LIBUR" + (lower === "ubah giliran piket" ? "\nPilih piket <nomor> untuk memilih tanggal." : ""));
      if (lower === "ubah giliran piket") dutySelections.set(senderPhone, {days:r.days, expires:Date.now()+600000});
    } else {
      const state = dutySelections.get(senderPhone);
      if (!state || state.expires < Date.now()) { await reply("Mulai dengan Ubah giliran piket."); return; }
      if (lower.startsWith("pilih piket")) {
        const n = Number(lower.replace(/^pilih piket\s*/, ""));
        if (!state.date) {
          if (!state.days[n-1]) { await reply("Nomor tanggal tidak valid."); return; }
          const r = await callApi("listDuty", {actor_phone});
          state.date = state.days[n-1].date; state.people = r.people;
          await reply(r.people.map((p,i)=>(i+1)+". "+p.name).join("\n")+"\nPilih piket <nomor> untuk pengganti.");
        } else {
          if (!state.people[n-1]) { await reply("Nomor petugas tidak valid."); return; }
          state.person = state.people[n-1];
          await reply("Ganti "+state.date+" menjadi "+state.person.name+"? Balas Konfirmasi piket.");
        }
      } else if (state.date && state.person) {
        await callApi("changeDuty", {actor_phone, date:state.date, sales_id:state.person.id, message_id:requestId});
        dutySelections.delete(senderPhone); await reply("✅ Giliran piket tersimpan.");
      }
    }
    return;
  }
  if (lower === "help" || lower === "/help") {
    const help = helpFor(user.role);
    if (help) await reply(help);
    return;
  }

  if (lower === "cek sistem" && user.role === "SUPERVISOR") {
    let result = null;
    let apiConnected = true;
    let sheetsResponseMs = null;
    const checkStartedAt = Date.now();
    try {
      result = await callApi("getSystemCheck", { actor_phone: senderPhone, defaults: defaultReminderConfig });
      sheetsResponseMs = Date.now() - checkStartedAt;
    } catch (error) {
      apiConnected = false;
      sheetsResponseMs = Date.now() - checkStartedAt;
      logError("Health check API gagal:", error.message);
    }
    const checks = result?.checks || [];
    const sheetChecks = checks.filter((check) => ["Sales", "Setoran", "Periode"].includes(check.name));
    const sheetsStatus = !apiConnected ? "ERROR" : sheetChecks.length === 3
      ? (sheetChecks.every((check) => check.status === "OK") ? "CONNECTED" : "ERROR") : "N/A";
    if (sheetsStatus === "CONNECTED") sheetsChecksSucceeded++;
    else if (sheetsStatus === "ERROR") sheetsChecksFailed++;
    const runtime = await getPm2Runtime();
    let version;
    try {
      const { stdout } = await execFileAsync("git", ["rev-parse", "--short", "HEAD"], { timeout: 1500 });
      version = stdout.trim();
    } catch {}
    const memory = process.memoryUsage();
    const cpu = process.cpuUsage();
    const cpuPercent = ((cpu.user + cpu.system) / (process.uptime() * 1_000_000)) * 100;
    let errorStats;
    try { errorStats = await summarizeMonitoringErrors(); } catch { errorStats = {}; }
    const report = buildHealthCheck({
      socketStatus: whatsappConnected ? "CONNECTED" : reconnecting ? "RECONNECTING" : "DISCONNECTED",
      sheetsStatus, apiConnected, version, schedulerStatus: schedulerRunning ? "RUNNING" : "STOPPED",
      handlerStatus: handlerFailureActive ? "ATTENTION" : "NORMAL",
      apiHealth: [...apiHealth.snapshot(), ...scheduledPollDelay.snapshot().filter(s => s.failure || s.recoveredAt)
        .map(s => ({ ...s, failedAt: s.failedAt ? new Date(s.failedAt).toISOString() : undefined,
          recoveredAt: s.recoveredAt ? new Date(s.recoveredAt).toISOString() : undefined,
          lastSuccessAt: s.lastSuccessAt ? new Date(s.lastSuccessAt).toISOString() : undefined }))],
      autoRecapStatus: schedulerRunning ? "ACTIVE" : "INACTIVE",
      checks, operations: result?.operations, reminderConfig: result?.operations?.reminder || activeReminderConfig,
      messageIgnored: messagesIgnored, messageFailures,
      sheetsChecksSucceeded, sheetsChecksFailed,
      nextReminder: getNextReminder(result?.operations?.reminder || activeReminderConfig),
      sheetsResponseMs, uptimeSeconds: process.uptime(), rssBytes: memory.rss, memory,
      memoryLimitBytes, cpuPercent, restartCount: runtime.restartCount, lastRestartAt: runtime.lastRestartAt,
      messageCount: messagesProcessed, errorStats, lastActivityAt,
      reconnectCount: reconnectTotal, reconnectFailures,
      reconnectStatus: whatsappConnected ? "NORMAL" : reconnecting ? "RECONNECTING" : "NOT CONNECTED",
      lastConnectedAt: lastConnectedAt || errorStats.lastConnectedAt,
      lastDisconnectedAt: lastDisconnectedAt || errorStats.lastWhatsAppError?.timestamp,
      disconnectReason: lastDisconnectReason || errorStats.lastWhatsAppError?.message,
      lastRecoveryAt: errorStats.lastRecoveryAt,
      restartReason: "Unknown", pendingTaskCount: null
    });
    await reply(report.text);
    return;
  }
  if (lower === "reminder" && user.role === "SUPERVISOR") {
    const result = await callApi("getReminderConfig", { defaults: defaultReminderConfig });
    activeReminderConfig = { ...validateReminderConfig(result.reminder), source: result.reminder.source || "SPREADSHEET" };
    reminderConfigLastRefreshAt = Date.now();
    await reply("Pengaturan reminder\n" + reminderConfigText(activeReminderConfig));
    return;
  }

  if (lower === "preview reminder" && user.role === "SUPERVISOR") {
    const result = await callApi("getReminderConfig", { defaults: defaultReminderConfig });
    activeReminderConfig = { ...validateReminderConfig(result.reminder), source: result.reminder.source || "SPREADSHEET" };
    reminderConfigLastRefreshAt = Date.now();
    await reply(reminderPreviewText(activeReminderConfig));
    return;
  }

  if (lower === "riwayat reminder" && user.role === "SUPERVISOR") {
    const result = await callApi("getReminderConfigHistory", { actor_phone: senderPhone });
    const changes = result.changes || [];
    if (!changes.length) {
      await reply("Belum ada perubahan reminder yang tercatat.");
      return;
    }
    const lines = changes.map((change) => {
      const timestamp = new Intl.DateTimeFormat("id-ID", {
        timeZone: "Asia/Jakarta", dateStyle: "short", timeStyle: "short"
      }).format(new Date(change.timestamp));
      const describe = (config) => config
        ? (config.enabled ? "ON" : "OFF") + " " + config.start + "–" + config.end + " / " + config.interval_minutes + " menit"
        : "nilai audit tidak valid";
      return timestamp + " | " + change.actor + "\n" + describe(change.old_config) + " → " + describe(change.new_config);
    });
    await reply("Riwayat perubahan reminder (maks. 5 terbaru)\n" + lines.join("\n\n"));
    return;
  }

  if (/^setting\s+reminder\b/i.test(text) && user.role === "SUPERVISOR") {
    const match = text.match(/^setting\s+reminder\s+(on|off)\s+(\S+)\s+(\S+)\s+(\d+)$/i);
    if (!match) {
      await reply("Format: Setting reminder <ON|OFF> <jam_mulai> <jam_selesai> <interval_menit>\nContoh: Setting reminder ON 18:00 22:00 60");
      return;
    }
    const config = validateReminderConfig({
      enabled: match[1].toLowerCase() === "on",
      start: match[2], end: match[3], interval_minutes: Number(match[4])
    });
    const result = await callApi("setReminderConfig", {
      actor_phone: senderPhone, defaults: defaultReminderConfig, config, message_id: requestId
    });
    activeReminderConfig = { ...validateReminderConfig(result.reminder), source: "SPREADSHEET" };
    reminderConfigLastRefreshAt = Date.now();
    await reply("✅ Pengaturan reminder tersimpan dan tercatat.\n" + reminderConfigText(activeReminderConfig));
    return;
  }

  if (lower === "ranking mingguan" && user.role === "SUPERVISOR") {
    const result = await callApi("getWeeklyRankingConfig", { actor_phone: senderPhone });
    const days = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
    await reply("Ranking mingguan: " + (result.config.enabled ? "ON" : "OFF") +
      " | " + days[result.config.weekday] + " pukul " + result.config.time + " WIB");
    return;
  }

  if (/^setting\s+ranking\s+mingguan\b/i.test(text) && user.role === "SUPERVISOR") {
    const match = text.match(/^setting\s+ranking\s+mingguan\s+(on|off)\s+(minggu|senin|selasa|rabu|kamis|jumat|sabtu)\s+([0-2]\d:[0-5]\d)$/i);
    if (!match || Number(match[3].slice(0, 2)) > 23) {
      await reply("Format: Setting ranking mingguan <ON|OFF> <hari> <HH:MM>\nContoh: Setting ranking mingguan ON Sabtu 20:00");
      return;
    }
    const days = ["minggu", "senin", "selasa", "rabu", "kamis", "jumat", "sabtu"];
    const result = await callApi("setWeeklyRankingConfig", {
      actor_phone: senderPhone, message_id: requestId,
      config: { enabled: match[1].toLowerCase() === "on", weekday: days.indexOf(match[2].toLowerCase()), time: match[3] }
    });
    weeklyRankingConfig = result.config;
    weeklyRankingConfigLastRefreshAt = Date.now();
    await reply("✅ Jadwal ranking mingguan tersimpan: " +
      (result.config.enabled ? "ON" : "OFF") + " " + match[2] + " " + result.config.time + " WIB.");
    return;
  }

  if (lower === "setoran hari ini") {
    const result = await callApi("getMyDeposit", { actor_phone: senderPhone, date: todayJakarta() });
    await reply(result.deposit ? "Setoran hari ini: " + formatRupiah(result.deposit.amount) : "Belum ada setoran hari ini.");
    return;
  }

  if (/^setoran\b/i.test(text)) {
    const parsed = splitTrailingAmount(text.replace(/^setoran\s+/i, ""));
    if (!parsed || !parsed.amount) {
      await reply("❌ Nominal atau format perintah tidak valid. Contoh: Setoran 500rb");
      return;
    }
    let target = null;
    if (user.role === "SALES") {
      if (parsed.label) {
        await reply("Format sales: Setoran <nominal>");
        return;
      }
    } else if (user.role === "SUPERVISOR") {
      if (!parsed.label) {
        await reply("Format supervisor: Setoran <nama> <nominal>");
        return;
      }
      const { sales = [] } = await callApi("getActiveSales", { actor_phone: senderPhone });
      target = findSalesByName(sales, parsed.label);
      if (!target) {
        await reply("Sales aktif tidak ditemukan. Gunakan nama sesuai sheet Sales.");
        return;
      }
    }
    await submitDepositTransaction(sock, {
      actor_phone: senderPhone, target_phone: target?.nomor_wa || senderPhone,
      date: todayJakarta(), amount: parsed.amount, message_id: requestId
    }, reply);
    return;
  }

  if (/^edit\s+setoran\b/i.test(text)) {
    const parsed = splitTrailingAmount(text.replace(/^edit\s+setoran\s+/i, ""));
    if (!parsed || !parsed.amount) {
      await reply("❌ Nominal atau format perintah tidak valid.");
      return;
    }
    let targetPhone = senderPhone;
    let targetName = user.nama;
    let date = todayJakarta();
    if (user.role === "SALES") {
      if (parsed.label) {
        const requestedDate = parseDateInput(parsed.label);
        await reply(requestedDate && requestedDate < date
          ? "Sales hanya boleh mengedit setoran hari ini. Hubungi supervisor untuk tanggal lain."
          : "Format sales: Edit setoran <nominal>");
        return;
      }
    } else if (user.role === "SUPERVISOR") {
      const dateMatch = parsed.label.match(/^(.*?)\s+(\d{1,2}[-/]\d{1,2}[-/]\d{4})$/);
      const targetNameInput = dateMatch ? dateMatch[1].trim() : parsed.label;
      if (dateMatch) date = parseDateInput(dateMatch[2]);
      if (!targetNameInput || (dateMatch && !date)) {
        await reply("❌ Nama sales atau tanggal tidak valid.");
        return;
      }
      const { sales = [] } = await callApi("getSalesDirectory", { actor_phone: senderPhone });
      const target = findSalesByName(sales, targetNameInput);
      if (!target) {
        await reply("Sales aktif tidak ditemukan. Gunakan nama sesuai sheet Sales.");
        return;
      }
      targetPhone = target.nomor_wa;
      targetName = target.nama;
    }
    const edit = await callApi("editDeposit", {
      actor_phone: senderPhone, target_phone: targetPhone,
      date, amount: parsed.amount, message_id: requestId
    });
    await reply("✅ Setoran " + targetName + " diperbarui untuk " + date + ": " + formatRupiah(parsed.amount));
    if (!edit.replay) {
      try {
        await sendDailyReportUpdate(sock, date);
      } catch (error) {
        logError("Pembaruan rekap gagal diproses:", error.message);
      }
    }
    return;
  }

  if (lower === "total setoran hari ini" && user.role === "SUPERVISOR") {
    const result = await callApi("getTeamSummary", { actor_phone: senderPhone, date: todayJakarta() });
    await reply(formatRows("Total setoran hari ini", result.sales) +
      "\nTotal: " + formatRupiah(result.total) +
      "\nTarget tim: " + formatRupiah(result.team_target) +
      "\nPencapaian: " + (result.achievement_percent || 0) + "%");
    return;
  }

  if (lower === "total setoran" && user.role === "SALES") {
    const result = await callApi("getPeriodSummary", { actor_phone: senderPhone });
    await reply("Total periode " + result.period.name + ": " + formatRupiah(result.total));
    return;
  }

  if (/^total\s+setoran\s+.+/i.test(text) && user.role === "SUPERVISOR") {
    const name = text.replace(/^total\s+setoran\s+/i, "").trim();
    const { sales = [] } = await callApi("getSalesDirectory", { actor_phone: senderPhone });
    const target = findSalesByName(sales, name);
    if (!target) {
      await reply("Sales aktif tidak ditemukan. Gunakan nama sesuai sheet Sales.");
      return;
    }
    const result = await callApi("getPeriodSummary", { actor_phone: senderPhone, target_phone: target.nomor_wa });
    await reply("Total periode " + result.period.name + " " + target.nama + ": " + formatRupiah(result.total));
    return;
  }

  if (lower === "rekap" && user.role === "SALES") {
    const result = await callApi("getPeriodSummary", { actor_phone: senderPhone });
    await reply(formatRows("Rekap " + result.period.name, result.days) +
      "\nTotal: " + formatRupiah(result.total) +
      "\nTarget periode: " + formatRupiah(result.target) +
      "\nPencapaian: " + (result.achievement_percent || 0) + "%");
    return;
  }

  if (lower === "rekap tim" && user.role === "SUPERVISOR") {
    const result = await callApi("getTeamSummary", { actor_phone: senderPhone });
    await reply(formatRows("Rekap tim " + result.period.name, result.sales) +
      "\nTotal: " + formatRupiah(result.total) +
      "\nTarget tim: " + formatRupiah(result.team_target) +
      "\nPencapaian: " + (result.achievement_percent || 0) + "%");
    return;
  }

  if (lower === "target" && user.role === "SALES") {
    const result = await callApi("getTargetInfo", { actor_phone: senderPhone, date: todayJakarta() });
    await reply("Target hari ini: " + formatRupiah(result.daily_target) +
      "\nSetoran hari ini: " + formatRupiah(result.today_amount) +
      "\nTarget periode: " + formatRupiah(result.period_target) +
      "\nTotal periode: " + formatRupiah(result.period_total));
    return;
  }

  if (lower === "periode" && user.role === "SUPERVISOR") {
    const result = await callApi("getPeriod", { actor_phone: senderPhone });
    await reply("Periode aktif: " + result.period.name + "\n" +
      result.period.start_date + " s.d. " + result.period.end_date +
      "\nHari efektif: " + result.period.effective_days +
      "\nTarget harian: " + formatRupiah(result.period.daily_target));
    return;
  }

  if (/^(?:aktifkan|nonaktifkan)\s+sales\s+/i.test(text) && user.role === "SUPERVISOR") {
    const name = text.replace(/^(?:aktifkan|nonaktifkan)\s+sales\s+/i, "").trim();
    const { sales = [] } = await callApi("getSalesDirectory", { actor_phone: senderPhone });
    const target = findSalesByName(sales, name);
    if (!target) {
      await reply("Sales tidak ditemukan atau namanya tidak unik.");
      return;
    }
    const active = /^aktifkan/i.test(text);
    await callApi("setSalesStatus", {
      actor_phone: senderPhone, sales_id: target.sales_id, active, message_id: requestId
    });
    await reply("✅ Sales " + target.nama + (active ? " diaktifkan." : " dinonaktifkan."));
    return;
  }

  if (/^setting\s+target\s+/i.test(text) && user.role === "SUPERVISOR") {
    const amount = parseAmount(text.replace(/^setting\s+target\s+/i, ""));
    if (!amount) {
      await reply("Nominal target tidak valid.");
      return;
    }
    await callApi("setDailyTarget", { actor_phone: senderPhone, amount, message_id: requestId });
    await reply("✅ Target harian diperbarui: " + formatRupiah(amount));
    return;
  }

  if (/^setting\s+hari\s+efektif\s+/i.test(text) && user.role === "SUPERVISOR") {
    const days = Number(text.replace(/^setting\s+hari\s+efektif\s+/i, "").trim());
    if (!Number.isInteger(days) || days < 1 || days > 31) {
      await reply("Jumlah hari efektif harus bilangan bulat 1–31.");
      return;
    }
    await callApi("setEffectiveDays", { actor_phone: senderPhone, days, message_id: requestId });
    await reply("✅ Hari efektif periode diperbarui: " + days);
    return;
  }
  if (user.role === "SALES" && /^(?:cek\s+sistem\b|preview\s+reminder\b|riwayat\s+reminder\b|reminder\b|rekap\s+tim|total\s+setoran\s+.+|periode\b|setting\b|aktifkan\s+sales\b|nonaktifkan\s+sales\b)/i.test(text)) {
    await reply("Perintah ini khusus supervisor.");
    return;
  }
  await reply("Format perintah tidak dikenali. Ketik HELP untuk melihat perintah.");
}

async function sendClaimedDailyReport(sock, date, report) {
  await deliverDailyReport({ date, report,
    send: (content, options) => sock.sendMessage(allowedGroupId, content, options),
    finish: body => callApi("finishDailyReport", body) });
  void recordMonitoringError({
    category: "AUTO_RECAP", severity: "INFO", type: "SUCCESS",
    source: "Daily report", message: "Automatic recap sent"
  });
}

async function sendDailyReportUpdate(sock, date) {
  const result = await callApi("claimDailyReport", { date });
  if (result.report) await sendClaimedDailyReport(sock, date, result.report);
}

async function runScheduledTasks(sock) {
  if (!allowedGroupId) return;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date());
  const time = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const date = time.year + "-" + time.month + "-" + time.day;
  for (const slot of completedSlots) {
    if (!slot.startsWith(date + "T")) completedSlots.delete(slot);
  }

  try {
    await refreshReminderConfig();
  } catch (error) {
    if (!reminderConfigRefreshErrorAt || Date.now() - reminderConfigRefreshErrorAt >= 5 * 60_000) {
      logError("Konfigurasi reminder belum dapat diperbarui; memakai konfigurasi terakhir:", reminderConfigRefreshError(error));
      reminderConfigRefreshErrorAt = Date.now();
    }
  }

  const clock = time.hour + ":" + time.minute;
  try {
    const rankingConfig = await refreshWeeklyRankingConfig();
    if (rankingConfig) {
      const weekday = new Date(date + "T00:00:00Z").getUTCDay();
      const daysSinceRanking = (weekday - rankingConfig.weekday + 7) % 7;
      const scheduledDate = new Date(date + "T00:00:00Z");
      scheduledDate.setUTCDate(scheduledDate.getUTCDate() - daysSinceRanking);
      const rankingDate = scheduledDate.toISOString().slice(0, 10);
      if (rankingConfig.enabled && (daysSinceRanking > 0 || clock >= rankingConfig.time) &&
          weeklyRankingCheckedDate !== rankingDate) {
        const complete = await sendWeeklyRanking(sock, rankingDate);
        if (complete) weeklyRankingCheckedDate = rankingDate;
      }
    }
  } catch (error) {
    logError("Ranking mingguan gagal diproses:", error.message);
  }
  try {
    if (periodRankingCheckedDate !== date) {
      const complete = await sendPeriodEndRanking(sock);
      if (complete) periodRankingCheckedDate = date;
    }
  } catch (error) {
    logError("Ranking akhir periode gagal diproses:", error.message);
  }
  if (scheduledPollDelay.allowed("tickDuty")) try {
    const id = generateMessageID();
    const result = await callApi("tickDuty", {outbound_message_id:id});
    scheduledPollDelay.success("tickDuty");
    for (const job of result.jobs || []) {
      await deliverDutyJob(sock,{...job,message_id:job.message_id || id});
    }
  } catch (error) {
    scheduledPollDelay.failure("tickDuty", error);
    logError("Pemeriksaan piket gagal:", apiDiagnostic(error) || "Periksa log pemrosesan piket.");
  }
  const [dueSlot] = activeReminderConfig.enabled ? dueReminderSlots(date, clock, activeReminderConfig) : [];
  if (dueSlot && scheduledPollDelay.allowed("reminders")) {
    let reminderSales = [];
    let candidatesReceived = false;
    try {
      const result = await callApi("getReminderCandidates", { date, time: dueSlot.clock });
      candidatesReceived = true;
      scheduledPollDelay.success("reminders");
      reminderSales = result.sales || [];
      if (reminderSales.length) {
        const mentions = reminderSales.map((sales) => sales.nomor_wa + "@s.whatsapp.net");
        const messageText = "⏰ Pengingat setoran:\n" +
          reminderSales.map((sales) => "• @" + sales.nomor_wa + " (" + sales.nama + ")").join("\n");
        // Delivery may succeed even if the send or subsequent status update times out.
        // Do not release this claim for another send on an uncertain outcome.
        completedSlots.add(dueSlot.slot);
        const sent = await sock.sendMessage(allowedGroupId, { text: messageText, mentions });
        await callApi("recordReminder", {
          date, time: dueSlot.clock, sales_ids: reminderSales.map((sales) => sales.sales_id),
          whatsapp_message_id: sent?.key?.id || ""
        });
        void recordMonitoringError({
          category: "REMINDER", severity: "INFO", type: "SUCCESS",
          source: "Scheduled reminder", message: "Reminder sent"
        });
      }
      if (!result.pending) completedSlots.add(dueSlot.slot);
    } catch (error) {
      if (!candidatesReceived) scheduledPollDelay.failure("reminders", error);
      logError("Pengingat gagal diproses:", apiDiagnostic(error) || "Periksa status pengiriman reminder.");
    }
  }

  if (scheduledPollDelay.allowed("claimNextPendingTransaction")) try {
    await recoverPendingTransaction(sock);
    scheduledPollDelay.success("claimNextPendingTransaction");
  } catch (error) {
    scheduledPollDelay.failure("claimNextPendingTransaction", error);
    logError("Pemeriksaan transaksi tertunda gagal:", apiDiagnostic(error) || "Periksa log transaksi.");
  }

  if (scheduledPollDelay.allowed("claimNextTransactionConfirmation")) try {
    const pendingConfirmation = await callApi("claimNextTransactionConfirmation", {
      outbound_message_id: generateMessageID()
    });
    scheduledPollDelay.success("claimNextTransactionConfirmation");
    if (pendingConfirmation.transaction) {
      await sendClaimedTransactionConfirmation(sock, pendingConfirmation.transaction);
    }
  } catch (error) {
    scheduledPollDelay.failure("claimNextTransactionConfirmation", error);
    logError("Pemulihan konfirmasi setoran gagal:", apiDiagnostic(error) || "Periksa log konfirmasi.");
  }

  if (Date.now() >= reportRetryAfter && scheduledPollDelay.allowed("dailyReports")) try {
    await sendDailyReportUpdate(sock, date);
    const previousReport = await callApi("claimDirtyDailyReport");
    if (previousReport.report) {
      await sendClaimedDailyReport(sock, previousReport.report.date, previousReport.report);
    }
    scheduledPollDelay.success("dailyReports");
    reportFailureCount = 0;
    reportRetryAfter = 0;
  } catch (error) {
    scheduledPollDelay.failure("dailyReports", error);
    reportFailureCount += 1;
    const delay = Math.min(60_000 * 2 ** (reportFailureCount - 1), 15 * 60_000);
    reportRetryAfter = Date.now() + delay;
    logError("Rekap otomatis gagal diproses. Coba lagi dalam " + Math.ceil(delay / 60_000) + " menit:", error.message);
  }
}

async function runScheduledTasksSafely(sock) {
  if (scheduledRunInProgress) return;
  scheduledRunInProgress = true;
  try {
    await runScheduledTasks(sock);
  } catch {
    logError("Pekerjaan terjadwal gagal sebelum selesai. Bot akan mencoba lagi pada pemeriksaan berikutnya.");
  } finally {
    scheduledRunInProgress = false;
  }
}

async function startBot() {
  if (activeSocket || connectionStarting) return;
  connectionStarting = true;
  try {
  if (!allowedGroupId) throw new Error("BOT_GROUP_ID belum dikonfigurasi.");
  if (!allowedGroupId.endsWith("@g.us")) throw new Error("BOT_GROUP_ID bukan ID grup WhatsApp yang valid.");
  validateApiConfiguration();
  validateReminderConfig(activeReminderConfig);
  const { state, saveCreds } = await useMultiFileAuthState("./auth");
  let version = DEFAULT_CONNECTION_CONFIG.version;
  let versionSource = "default Baileys";
  try {
    const latest = await fetchLatestWaWebVersion();
    if (latest.error) throw latest.error;
    if (!Array.isArray(latest.version) || latest.version.length !== 3 || !latest.version.every(Number.isInteger)) {
      throw new Error("Baileys mengembalikan versi WhatsApp Web yang tidak valid.");
    }
    version = latest.version;
    versionSource = "fetchLatestWaWebVersion";
  } catch (error) {
    console.warn("Gagal mengambil versi WhatsApp Web; memakai versi bawaan Baileys:", error?.message || error);
  }
  console.log("Versi WhatsApp Web:", JSON.stringify(version), "(sumber:", versionSource + ")");
  const sock = makeWASocket({ version, auth: state, logger: pino({ level: "silent" }), printQRInTerminal: false });
  activeSocket = sock;
  let scheduler;
  let schedulerStart;
  let stableConnectionTimer;
  let schedulerStarted = false;
  sock.ev.on("creds.update", saveCreds);
  sock.ev.on("connection.update", ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      console.log("\nScan QR ini menggunakan WhatsApp:\n");
      qrcode.generate(qr, { small: true });
    }
    if (connection === "open") {
      whatsappConnected = true;
      reconnecting = false;
      lastConnectedAt = new Date();
      void recordMonitoringError({
        category: "WHATSAPP", severity: "INFO", type: "CONNECTED",
        source: "Baileys connection.update", message: "WhatsApp connected"
      });
      if (lastDisconnectedAt) {
        void recordMonitoringError({
          category: "WHATSAPP", severity: "INFO", type: "RECOVERY",
          source: "Baileys connection.update", message: "WhatsApp connection restored"
        });
      }
      clearTimeout(stableConnectionTimer);
      stableConnectionTimer = setTimeout(() => { reconnectAttempts = 0; }, 60_000);
      clearTimeout(reconnectTimer);
      console.log("WhatsApp bot terhubung.");
      if (!schedulerStarted) {
        schedulerStarted = true;
        schedulerRunning = true;
        runScheduledTasksSafely(sock);
        schedulerStart = setTimeout(() => {
          runScheduledTasksSafely(sock);
          scheduler = setInterval(() => runScheduledTasksSafely(sock), 60_000);
        }, 60_000 - Date.now() % 60_000);
      }
    }
    if (connection === "close") {
      if (activeSocket !== sock) return;
      activeSocket = undefined;
      whatsappConnected = false;
      lastDisconnectedAt = new Date();
      reconnectFailures++;
      reconnecting = true;
      schedulerRunning = false;
      clearInterval(scheduler);
      clearTimeout(schedulerStart);
      clearTimeout(stableConnectionTimer);
      const disconnectError = lastDisconnect?.error;
      const boom = new Boom(disconnectError);
      console.warn("Koneksi WhatsApp terputus:", {
        statusCode: boom.output?.statusCode,
        message: disconnectError?.message || boom.message,
        output: boom.output,
        reason: disconnectError?.data?.reason || boom.data?.reason
      });
      const statusCode = boom.output?.statusCode;
      lastDisconnectReason = statusCode ? "WhatsApp disconnect code " + statusCode : "Unknown";
      void recordMonitoringError({
        category: "WHATSAPP", source: "Baileys connection.update",
        message: lastDisconnectReason + "; " + (disconnectError?.message || "Connection closed")
      });
      if (!requiresPairing(statusCode, DisconnectReason.loggedOut)) {
        scheduleWhatsAppReconnect();
      } else {
        reconnecting = false;
        logError("Sesi WhatsApp logout; pairing ulang diperlukan.");
      }
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;
    for (const message of messages) {
      try {
        if (!message?.message || message.key.fromMe) { messagesIgnored++; continue; }
        lastActivityAt = new Date();
        const text = getMessageText(message);
        const remoteJid = message.key.remoteJid;
        const isPrivateChat = isPrivateWhatsAppChat(remoteJid);
        if ((remoteJid?.endsWith("@g.us") || isPrivateChat) && text.toLowerCase().trim() === "info grup") {
          try {
            const senderPhone = await resolveSenderPhone(sock, message);
            if (!senderPhone) continue;
            const user = await findActiveUser(senderPhone);
            if (!user || user.role !== "SUPERVISOR") continue;
            const groupJid = isPrivateChat ? allowedGroupId : remoteJid;
            const metadata = await sock.groupMetadata(groupJid);
            await sock.sendMessage(isPrivateChat ? remoteJid : senderPhone + "@s.whatsapp.net", {
              text: "ℹ️ Info grup\nNama: " + (metadata.subject || "(tanpa nama)") + "\nID: " + groupJid
            });
          } catch {
            console.warn("Permintaan INFO GRUP gagal diproses.");
          }
          continue;
        }
        if (!isCommandChat(remoteJid, allowedGroupId) || !text || !isKnownCommand(text)) { messagesIgnored++; continue; }
        const messageId = message.key.id;
        if (messageId && processedMessages.has(messageId)) { messagesIgnored++; continue; }

        const senderPhone = await resolveSenderPhone(sock, message);
        if (!senderPhone) {
          messagesIgnored++;
          await sock.sendMessage(isPrivateChat ? remoteJid : allowedGroupId, {
            text: "❌ Nomor pengirim tidak dapat dikenali. Pastikan Anda memakai akun terdaftar, lalu coba lagi. Jika tetap terjadi, hubungi supervisor."
          });
          continue;
        }
        const user = await findActiveUser(senderPhone);
        if (!user || !canRunInChat(remoteJid, allowedGroupId, user.role)) {
          messagesIgnored++;
          await sock.sendMessage(isPrivateChat ? remoteJid : allowedGroupId, {
            text: isPrivateChat
              ? "❌ Chat pribadi hanya menerima perintah dari supervisor terdaftar."
              : "❌ Nomor Anda belum terdaftar atau sedang nonaktif. Hubungi supervisor untuk memeriksa akses pada daftar Sales."
          });
        } else {
          await handleCommand({ sock, message, text, user, senderPhone });
          messagesProcessed++;
            handlerFailureActive = false;
        }
        if (messageId) {
          processedMessages.add(messageId);
          if (processedMessages.size > 5000) processedMessages.delete(processedMessages.values().next().value);
        }
      } catch (error) {
        messageFailures++;
          handlerFailureActive = true;
        const replyText = formatCommandError(error);
        const diagnostic = apiDiagnostic(error);
        if (diagnostic) logError("Google Sheets gagal:", diagnostic);
        else logError("Perintah gagal diproses:", replyText);
        try {
          await sock.sendMessage(message.key.remoteJid, { text: replyText });
        } catch {
          logError("Balasan error gagal dikirim karena koneksi WhatsApp bermasalah.");
        }
      }
    }
  });
  } finally {
    connectionStarting = false;
  }
}

void recordMonitoringError({
  category: "SYSTEM", severity: "INFO", type: "BASELINE",
  source: "Monitoring", message: "Error monitoring started"
});

async function initializeBot() {
  try {
    const entries = await readMonitoringErrors();
    apiHealth.restore(entries);
    scheduledPollDelay.restore(entries);
  } catch {}
  setApiHealthObserver(event => apiHealth.observe(event));
  setApiFailureObserver(({ diagnostic }) => {
    // Operational metadata only, without request bodies, URLs or credentials.
    void recordMonitoringError({ category: "GOOGLE_SHEETS", source: "API diagnostics",
      severity: "WARN", type: "DIAGNOSTIC", message: diagnostic });
    console.warn("[api] " + diagnostic);
  });
  await startBot();
}

initializeBot().catch((error) => {
  logError("Bot gagal dijalankan:", error.message);
  process.exitCode = 1;
});
