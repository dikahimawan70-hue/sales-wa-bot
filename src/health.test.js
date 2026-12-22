import test from "node:test";
import assert from "node:assert/strict";
import { buildHealthCheck } from "./health.js";
import { createApiHealthTracker } from "./api-health.js";

const healthy = {
  socketStatus: "CONNECTED", sheetsStatus: "CONNECTED", apiConnected: true,
  schedulerStatus: "RUNNING", handlerStatus: "NORMAL",
  checks: ["Sales", "Setoran", "Periode"].map(name => ({ name, status: "OK" })),
  reminderConfig: { enabled: true }, uptimeSeconds: 187296,
  rssBytes: 300 * 1048576, memoryLimitBytes: 500 * 1048576,
  restartCount: 2, version: "58af3e3", sheetsResponseMs: 850,
  errorStats: { total: 0, lastHour: 0, last24Hours: 0 }
};

test("reports a concise healthy system in Indonesian", () => {
  const report = buildHealthCheck(healthy);
  assert.equal(report.status, "HEALTHY");
  for (const text of ["🟢 SEHAT", "✅ Terhubung", "850 ms", "300 MB", "58af3e3", "Tidak ada tindakan diperlukan"])
    assert.ok(report.text.includes(text), text);
  assert.doesNotMatch(report.text, /CPU|Pending Task/);
});

test("a failed sheet is visible and cannot report healthy", () => {
  const report = buildHealthCheck({ ...healthy, checks: healthy.checks.map(x => x.name === "Setoran" ? { ...x, status: "ERROR" } : x) });
  assert.equal(report.status, "WARNING");
  assert.match(report.text, /Sheets.*❌/);
  assert.match(report.text, /Setoran.*❌/);
  assert.match(report.text, /Sheets \/ Setoran/);
});

test("critical services and missing checks do not report healthy", () => {
  const failed = buildHealthCheck({ ...healthy, apiConnected: false, sheetsStatus: "ERROR" });
  assert.equal(failed.status, "CRITICAL");
  assert.match(failed.text, /Setoran\s+⚪ Belum diperiksa/);
  assert.equal(buildHealthCheck({ ...healthy, socketStatus: "DISCONNECTED" }).status, "CRITICAL");
  assert.equal(buildHealthCheck({ ...healthy, schedulerStatus: "STOPPED" }).status, "CRITICAL");
  assert.equal(buildHealthCheck({ ...healthy, checks: [] }).status, "WARNING");
});

test("warnings include safe actions and last error time", () => {
  const report = buildHealthCheck({ ...healthy, rssBytes: 480 * 1048576,
    errorStats: { total: 1, lastHour: 1, last24Hours: 1, lastErrorAt: "2026-12-09T07:32:00Z" } });
  assert.equal(report.status, "WARNING");
  assert.match(report.text, /Lokasi: RAM\n\s*Masalah: Mendekati batas/);
  assert.match(report.text, /Terakhir.*14.32 WIB/);
  assert.doesNotMatch(report.text, /undefined|Invalid Date/);
});

test("historical errors do not signal an active failure after the same operation recovers", () => {
  const transitions = [];
  const tracker = createApiHealthTracker(event => transitions.push(event));
  tracker.observe({ action: "getPeriod", ok: true }, "2026-12-09T07:00:00Z");
  tracker.observe({ action: "getPeriod", ok: false, code: "API_TIMEOUT" }, "2026-12-09T07:01:00Z");
  tracker.observe({ action: "getMyDeposit", ok: true }, "2026-12-09T07:02:00Z");
  let report = buildHealthCheck({ ...healthy, apiHealth: tracker.snapshot() });
  assert.equal(report.status, "WARNING");
  assert.match(report.text, /getPeriod/);
  assert.match(report.text, /Terakhir berhasil/);
  tracker.observe({ action: "getPeriod", ok: true }, "2026-12-09T07:03:00Z");
  report = buildHealthCheck({ ...healthy, apiHealth: tracker.snapshot(), errorStats: { total: 5, lastHour: 5 } });
  assert.equal(report.status, "HEALTHY");
  assert.match(report.text, /API PULIH/);
  assert.deepEqual(transitions.map(x => x.type), ["ERROR", "RECOVERY"]);
  const restored = createApiHealthTracker();
  restored.restore(transitions.map(x => ({ category: "GOOGLE_SHEETS", source: "api:" + x.action,
    type: x.type, timestamp: x.timestamp, message: x.code || "API recovered" })));
  assert.equal(restored.snapshot()[0].failure, undefined);
  assert.equal(restored.snapshot()[0].lastSuccessAt, "2026-12-09T07:03:00Z");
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
