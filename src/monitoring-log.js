import { mkdir, readFile, rename, stat, appendFile } from "node:fs/promises";
import path from "node:path";

const logDir = path.resolve(process.env.MONITORING_LOG_DIR || path.join(process.cwd(), "logs"));
const logPath = path.join(logDir, "monitor-errors.jsonl");
const maxBytes = 1024 * 1024;
let writes = Promise.resolve();
let cachedSummary;
let cachedAt = 0;

function sanitize(value) {
  return String(value || "Unknown error").replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\b(token|password|secret|api[_ -]?key)\s*[:=]\s*\S+/gi, "$1=[redacted]")
    .replace(/\b\d{7,}\b/g, "[number]")
    .replace(/\s+/g, " ").slice(0, 240);
}

export function recordMonitoringError({ category, severity = "ERROR", source = "SYSTEM", message, type = "ERROR" }) {
  const entry = {
    timestamp: new Date().toISOString(), category, severity, type,
    source: sanitize(source), message: sanitize(message)
  };
  writes = writes.then(async () => {
    await mkdir(logDir, { recursive: true });
    try {
      if ((await stat(logPath)).size >= maxBytes) {
        await rename(logPath + ".1", logPath + ".2").catch(() => {});
        await rename(logPath, logPath + ".1");
      }
    } catch {}
    await appendFile(logPath, JSON.stringify(entry) + "\n", { mode: 0o600 });
    cachedSummary = null;
  }).catch(() => {});
  return writes;
}

export async function readMonitoringErrors() {
  await writes;
  const entries = [];
  for (const file of [logPath + ".2", logPath + ".1", logPath]) {
    try {
      const lines = (await readFile(file, "utf8")).split("\n");
      for (const line of lines) {
        if (!line) continue;
        try {
          const entry = JSON.parse(line);
          if (entry && Number.isFinite(Date.parse(entry.timestamp)) && entry.category) entries.push(entry);
        } catch {}
      }
    } catch {}
  }
  return entries;
}

export async function summarizeMonitoringErrors(now = Date.now()) {
  const useCache = Math.abs(now - Date.now()) < 2000;
  if (useCache && cachedSummary && Date.now() - cachedAt < 15000) return cachedSummary;
  const entries = await readMonitoringErrors();
  const errors = entries.filter((entry) => entry.type === "ERROR" || !entry.type);
  if (!entries.length) return { total: null, lastHour: null, last24Hours: null, since: null, lastRecoveryAt: null };
  const result = {
    total: errors.length,
    lastErrorAt: errors.at(-1)?.timestamp || null,
    lastHour: 0,
    last24Hours: 0,
    since: entries.find((entry) => entry.type === "BASELINE")?.timestamp || entries[0].timestamp,
    lastRecoveryAt: entries.filter((entry) => entry.type === "RECOVERY").at(-1)?.timestamp || null,
    lastConnectedAt: entries.filter((entry) => entry.category === "WHATSAPP" && entry.type === "CONNECTED").at(-1)?.timestamp || null,
    lastWhatsAppError: entries.filter((entry) => entry.category === "WHATSAPP" && entry.type === "ERROR").at(-1) || null,
    autoRecapSent: entries.filter((entry) => entry.category === "AUTO_RECAP" && entry.type === "SUCCESS").length,
    reminderSent: entries.filter((entry) => entry.category === "REMINDER" && entry.type === "SUCCESS").length
  };
  for (const category of ["WHATSAPP", "GOOGLE_SHEETS", "SCHEDULER", "MESSAGE_HANDLER", "TRANSACTION", "REMINDER", "AUTO_RECAP", "SYSTEM"]) {
    const matching = errors.filter((entry) => entry.category === category);
    result[category] = matching.length;
    result[category + "_LAST_HOUR"] = matching.filter((entry) => now - Date.parse(entry.timestamp) <= 3600000).length;
  }
  for (const entry of errors) {
    const age = now - Date.parse(entry.timestamp);
    if (age <= 3600000) result.lastHour++;
    if (age <= 86400000) result.last24Hours++;
  }
  if (useCache) { cachedSummary = result; cachedAt = Date.now(); }
  return result;
}
