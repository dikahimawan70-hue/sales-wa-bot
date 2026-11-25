import "dotenv/config";
import makeWASocket, { DisconnectReason, useMultiFileAuthState } from "@whiskeysockets/baileys";
import { Boom } from "@hapi/boom";
import pino from "pino";
import qrcode from "qrcode-terminal";
import { callApi, validateApiConfiguration } from "./api.js";
import { findActiveUser } from "./users.js";
import { formatRupiah, isKnownCommand, parseAmount, parseDateInput, splitTrailingAmount, todayJakarta } from "./commands.js";
import { helpFor } from "./help.js";
import { formatCommandError } from "./errors.js";
import { reminderDefaults, reminderPreviewTimes, validateReminderConfig } from "./reminder-config.js";

const allowedGroupId = process.env.BOT_GROUP_ID;
const processedMessages = new Set();
const completedSlots = new Set();
let reconnectAttempts = 0;
let reconnectTimer;
let reportRetryAfter = 0;
let reportFailureCount = 0;
let scheduledRunInProgress = false;
const defaultReminderConfig = reminderDefaults();
let activeReminderConfig = { ...defaultReminderConfig, source: "ENV" };
let reminderConfigRefreshErrorAt = 0;
let reminderConfigLastRefreshAt = 0;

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
  const result = await callApi("getReminderConfig", { defaults: defaultReminderConfig });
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

async function handleCommand({ sock, message, text, user, senderPhone }) {
  const reply = (body) => sock.sendMessage(message.key.remoteJid, { text: body });
  const lower = text.toLowerCase().trim();
  const requestId = message.key.id;

  if (lower === "help" || lower === "/help") {
    const help = helpFor(user.role);
    if (help) await reply(help);
    return;
  }

  if (lower === "cek sistem" && user.role === "SUPERVISOR") {
    const result = await callApi("getSystemCheck", {
      actor_phone: senderPhone, defaults: defaultReminderConfig
    });
    const checks = result.checks || [];
    const errors = checks.filter((check) => check.status === "ERROR");
    const warnings = checks.filter((check) => check.status === "WARN");
    await reply("🔎 Pemeriksaan sistem\n" +
      "WhatsApp/grup: OK (perintah diterima di grup ini)\n" +
      "Google Sheets API: OK\n" +
      checks.map((check) => (check.status === "OK" ? "✅ " : check.status === "WARN" ? "⚠️ " : "❌ ") + check.name + ": " + check.detail).join("\n") +
      (errors.length ? "\nTindak lanjut: hubungi admin untuk memperbaiki baris ERROR." :
        warnings.length ? "\nSistem berjalan, tetapi konfigurasi perlu dirapikan." : "\nSemua pemeriksaan lulus."));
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
    await callApi("saveDeposit", {
      actor_phone: senderPhone, target_phone: target?.nomor_wa || senderPhone,
      date: todayJakarta(), amount: parsed.amount, message_id: requestId
    });
    await reply("✅ Setoran " + (target ? target.nama : user.nama) + " tersimpan: " + formatRupiah(parsed.amount));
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
    await callApi("editDeposit", {
      actor_phone: senderPhone, target_phone: targetPhone,
      date, amount: parsed.amount, message_id: requestId
    });
    await reply("✅ Setoran " + targetName + " diperbarui untuk " + date + ": " + formatRupiah(parsed.amount));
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
      console.error("Konfigurasi reminder belum dapat diperbarui; memakai konfigurasi terakhir:", reminderConfigRefreshError(error));
      reminderConfigRefreshErrorAt = Date.now();
    }
  }

  const clock = time.hour + ":" + time.minute;
  const [dueSlot] = activeReminderConfig.enabled ? dueReminderSlots(date, clock, activeReminderConfig) : [];
  if (dueSlot) {
    let reminderSales = [];
    try {
      const result = await callApi("getReminderCandidates", { date, time: dueSlot.clock });
      reminderSales = result.sales || [];
      if (reminderSales.length) {
        const mentions = reminderSales.map((sales) => sales.nomor_wa + "@s.whatsapp.net");
        const messageText = "⏰ Pengingat setoran:\n" +
          reminderSales.map((sales) => "• @" + sales.nomor_wa + " (" + sales.nama + ")").join("\n");
        const sent = await sock.sendMessage(allowedGroupId, { text: messageText, mentions });
        await callApi("recordReminder", {
          date, time: dueSlot.clock, sales_ids: reminderSales.map((sales) => sales.sales_id),
          whatsapp_message_id: sent?.key?.id || ""
        });
      }
      if (!result.pending) completedSlots.add(dueSlot.slot);
    } catch (error) {
      try {
        await callApi("recordReminder", {
          date, time: dueSlot.clock, success: false,
          sales_ids: reminderSales.map((sales) => sales.sales_id)
        });
      } catch {}
      console.error("Pengingat gagal diproses:", error.message);
    }
  }

  try {
    const report = await callApi("claimDailyReport", { date });
    reportFailureCount = 0;
    reportRetryAfter = 0;
    if (report.report) {
      try {
        const sent = await sock.sendMessage(allowedGroupId, { text: report.report.text });
        await callApi("finishDailyReport", { date, success: true, whatsapp_message_id: sent?.key?.id || "" });
      } catch (error) {
        await callApi("finishDailyReport", { date, success: false });
        throw error;
      }
    }
  } catch (error) {
    reportFailureCount += 1;
    const delay = Math.min(60_000 * 2 ** (reportFailureCount - 1), 15 * 60_000);
    reportRetryAfter = Date.now() + delay;
    console.error("Rekap otomatis gagal diproses. Coba lagi dalam " + Math.ceil(delay / 60_000) + " menit:", error.message);
  }
}

async function runScheduledTasksSafely(sock) {
  if (scheduledRunInProgress) return;
  scheduledRunInProgress = true;
  try {
    await runScheduledTasks(sock);
  } catch {
    console.error("Pekerjaan terjadwal gagal sebelum selesai. Bot akan mencoba lagi pada pemeriksaan berikutnya.");
  } finally {
    scheduledRunInProgress = false;
  }
}

async function startBot() {
  if (!allowedGroupId) throw new Error("BOT_GROUP_ID belum dikonfigurasi.");
  if (!allowedGroupId.endsWith("@g.us")) throw new Error("BOT_GROUP_ID bukan ID grup WhatsApp yang valid.");
  validateApiConfiguration();
  validateReminderConfig(activeReminderConfig);
  const { state, saveCreds } = await useMultiFileAuthState("./auth");
  const sock = makeWASocket({ auth: state, logger: pino({ level: "silent" }), printQRInTerminal: false });
  let scheduler;
  let schedulerStart;
  let schedulerStarted = false;
  sock.ev.on("creds.update", saveCreds);
  sock.ev.on("connection.update", ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      console.log("\nScan QR ini menggunakan WhatsApp:\n");
      qrcode.generate(qr, { small: true });
    }
    if (connection === "open") {
      reconnectAttempts = 0;
      clearTimeout(reconnectTimer);
      console.log("WhatsApp bot terhubung.");
      if (!schedulerStarted) {
        schedulerStarted = true;
        runScheduledTasksSafely(sock);
        schedulerStart = setTimeout(() => {
          runScheduledTasksSafely(sock);
          scheduler = setInterval(() => runScheduledTasksSafely(sock), 60_000);
        }, 60_000 - Date.now() % 60_000);
      }
    }
    if (connection === "close") {
      clearInterval(scheduler);
      clearTimeout(schedulerStart);
      const statusCode = new Boom(lastDisconnect?.error)?.output?.statusCode;
      console.warn("Koneksi WhatsApp terputus:", statusCode);
      if (statusCode !== DisconnectReason.loggedOut && !reconnectTimer) {
        const delay = Math.min(3000 * 2 ** reconnectAttempts, 300_000);
        reconnectAttempts += 1;
        console.warn("Mencoba menyambungkan ulang dalam " + Math.ceil(delay / 1000) + " detik.");
        reconnectTimer = setTimeout(() => {
          reconnectTimer = undefined;
          startBot().catch((error) => console.error("Reconnect gagal:", error.message));
        }, delay);
      } else {
        console.error("Sesi WhatsApp logout; pairing ulang diperlukan.");
      }
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;
    for (const message of messages) {
      try {
        if (!message?.message || message.key.fromMe) continue;
        const text = getMessageText(message);
        const remoteJid = message.key.remoteJid;
        if (remoteJid?.endsWith("@g.us") && text.toLowerCase().trim() === "info grup") {
          try {
            const senderPhone = await resolveSenderPhone(sock, message);
            if (!senderPhone) continue;
            const user = await findActiveUser(senderPhone);
            if (!user || user.role !== "SUPERVISOR") continue;
            const metadata = await sock.groupMetadata(remoteJid);
            await sock.sendMessage(senderPhone + "@s.whatsapp.net", {
              text: "ℹ️ Info grup\nNama: " + (metadata.subject || "(tanpa nama)") + "\nID: " + remoteJid
            });
          } catch {
            console.warn("Permintaan INFO GRUP gagal diproses.");
          }
          continue;
        }
        if (remoteJid !== allowedGroupId || !text || !isKnownCommand(text)) continue;
        const messageId = message.key.id;
        if (messageId && processedMessages.has(messageId)) continue;

        const senderPhone = await resolveSenderPhone(sock, message);
        if (!senderPhone) {
          await sock.sendMessage(allowedGroupId, {
            text: "❌ Nomor pengirim tidak dapat dikenali. Pastikan Anda memakai akun terdaftar, lalu coba lagi. Jika tetap terjadi, hubungi supervisor."
          });
          continue;
        }
        const user = await findActiveUser(senderPhone);
        if (!user) {
          await sock.sendMessage(allowedGroupId, {
            text: "❌ Nomor Anda belum terdaftar atau sedang nonaktif. Hubungi supervisor untuk memeriksa akses pada daftar Sales."
          });
        } else {
          await handleCommand({ sock, message, text, user, senderPhone });
        }
        if (messageId) {
          processedMessages.add(messageId);
          if (processedMessages.size > 5000) processedMessages.delete(processedMessages.values().next().value);
        }
      } catch (error) {
        const replyText = formatCommandError(error);
        console.error("Perintah gagal diproses:", replyText);
        try {
          await sock.sendMessage(allowedGroupId, { text: replyText });
        } catch {
          console.error("Balasan error gagal dikirim karena koneksi WhatsApp bermasalah.");
        }
      }
    }
  });
}

startBot().catch((error) => {
  console.error("Bot gagal dijalankan:", error.message);
  process.exitCode = 1;
});

