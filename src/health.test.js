import test from "node:test";
import assert from "node:assert/strict";
import { buildHealthCheck } from "./health.js";

const healthy = {
  socketStatus: "CONNECTED", sheetsStatus: "CONNECTED", schedulerStatus: "RUNNING",
  handlerStatus: "NORMAL", autoRecapStatus: "ACTIVE",
  reminderConfig: { enabled: true, start: "18:00", end: "22:00", interval_minutes: 60 },
  uptimeSeconds: 187296, memory: { heapUsedBytes: 146 * 1048576, heapTotalBytes: 220 * 1048576, rssBytes: 300 * 1048576 },
  rssBytes: 300 * 1048576, memoryLimitBytes: 500 * 1048576, cpuPercent: 12,
  restartCount: 2, lastRestartAt: new Date("2026-12-09T03:15:00Z"),
  lastActivityAt: new Date("2026-12-09T10:31:00Z"), reconnectCount: 1,
  reconnectStatus: "NORMAL", pendingTaskCount: null,
  errorStats: { total: 0, lastHour: 0, last24Hours: 0, WHATSAPP: 0, GOOGLE_SHEETS: 0,
    SCHEDULER: 0, MESSAGE_HANDLER: 0, TRANSACTION: 0, REMINDER: 0, AUTO_RECAP: 0 }
};

test("reports actual services and performance with English labels", () => {
  const report = buildHealthCheck(healthy);
  assert.equal(report.status, "HEALTHY");
  assert.match(report.text, /WhatsApp\s+: CONNECTED/);
  assert.match(report.text, /Google Sheets\s+: CONNECTED/);
  assert.match(report.text, /Uptime\s+: 2d 04h 01m/);
  assert.match(report.text, /Memory\s+: 146 \/ 220 MB heap; 300 MB\s+RSS \/ 500 MB/);
  assert.match(report.text, /CPU\s+: 12\.0%/);
  assert.match(report.text, /Pending Task\s+: N\/A/);
  assert.match(report.text, /Handler Counts\s+: N\/A processed \/ N\/A ignored\s+\/ N\/A failed since restart/);
  assert.match(report.text, /TINDAKAN DIPERLUKAN[\s\S]*Tidak ada tindakan khusus/);
});

test("aligns labels and wraps long values and recommendations for WhatsApp", () => {
  const report = buildHealthCheck({
    ...healthy,
    sheetsChecksSucceeded: 123456789,
    sheetsChecksFailed: 987654321,
    errorStats: { ...healthy.errorStats, lastHour: 4 }
  }).text;
  assert.ok(report.startsWith("```\n") && report.endsWith("\n```"));
  const rows = report.split("\n");
  const colonPositions = rows.filter((row) => /^(WhatsApp|Last Connected|Google Sheets|Sheets Checks|Reconnect Failures)\s*:/.test(row))
    .map((row) => Array.from(row).indexOf(":"));
  assert.equal(new Set(colonPositions).size, 1);
  assert.ok(rows.every((row) => Array.from(row).length <= 48));
  const actionStart = rows.indexOf("⚠️ TINDAKAN DIPERLUKAN");
  const actionEnd = rows.indexOf("━━━━━━━━━━━━━━━━━━━━", actionStart + 1);
  const actions = rows.slice(actionStart + 1, actionEnd).filter(Boolean);
  assert.ok(actions.some((row) => row.startsWith("   ")));
  assert.ok(actions.every((row) => Array.from(row).length <= 48));
});

test("critical services and incomplete monitoring cannot report healthy", () => {
  assert.equal(buildHealthCheck({ ...healthy, socketStatus: "DISCONNECTED" }).status, "CRITICAL");
  assert.equal(buildHealthCheck({ ...healthy, sheetsStatus: "ERROR" }).status, "CRITICAL");
  assert.equal(buildHealthCheck({ ...healthy, schedulerStatus: "STOPPED" }).status, "ATTENTION");
  assert.equal(buildHealthCheck({ ...healthy, sheetsStatus: "N/A" }).status, "WARNING");
  assert.equal(buildHealthCheck({ ...healthy, socketStatus: "RECONNECTING" }).status, "WARNING");
});

test("recommends only actions relevant to current problems", () => {
  const report = buildHealthCheck({
    ...healthy, socketStatus: "RECONNECTING", errorStats: { ...healthy.errorStats, lastHour: 4 },
    rssBytes: 480 * 1048576
  });
  assert.equal(report.status, "WARNING");
  assert.match(report.text, /Periksa koneksi WhatsApp/);
  assert.match(report.text, /kategori error/);
  assert.match(report.text, /penggunaan memory/);
  assert.doesNotMatch(report.text, /Google Sheets dan akses API/);
});

test("persists sanitized categorized errors and calculates time windows", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = await mkdtemp(path.join(os.tmpdir(), "sales-bot-monitor-"));
  process.env.MONITORING_LOG_DIR = dir;
  try {
    const store = await import("./monitoring-log.js?test=" + Date.now());
    await store.recordMonitoringError({
      category: "GOOGLE_SHEETS", source: "api", message: "request failed password=abc123 628123456789"
    });
    await store.recordMonitoringError({
      category: "TRANSACTION", source: "handler", message: "transaction failed"
    });
    await store.recordMonitoringError({
      category: "WHATSAPP", severity: "INFO", type: "RECOVERY",
      source: "socket", message: "connection restored"
    });
    const stats = await store.summarizeMonitoringErrors();
    assert.equal(stats.total, 2);
    assert.equal(stats.GOOGLE_SHEETS, 1);
    assert.equal(stats.TRANSACTION, 1);
    assert.equal(stats.lastHour, 2);
    assert.ok(stats.lastRecoveryAt);
    assert.equal((await store.summarizeMonitoringErrors(Date.now() + 2 * 86400000)).last24Hours, 0);
    const entries = await store.readMonitoringErrors();
    assert.equal(entries.length, 3);
    assert.doesNotMatch(entries[0].message, /abc123|628123456789/);
  } finally {
    await rm(dir, { recursive: true, force: true });
    delete process.env.MONITORING_LOG_DIR;
  }
});
