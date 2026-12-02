import test from "node:test";
import assert from "node:assert/strict";
import { buildHealthCheck } from "./health.js";

const normal = {
  apiConnected: true, sheetsConnected: true, checks: [], operations: {
    active_sales: 5, period: {
      start_date: "2026-11-26", end_date: "2026-12-30",
      daily_target: 500000, effective_days: 24
    }
  },
  socketConnected: true, schedulerRunning: true, handlerOperational: true,
  reminderConfig: { enabled: true, start: "18:00", end: "22:00", interval_minutes: 60 },
  uptimeSeconds: 100, rssBytes: 128 * 1024 * 1024, memoryLimitBytes: 500 * 1024 * 1024,
  restartCount: 0, messageCount: 10, errorCount: 0, lastActivityAt: new Date("2026-12-02T06:12:00Z")
};

test("health check reports NORMAL only when live checks are healthy", () => {
  const result = buildHealthCheck(normal);
  assert.equal(result.status, "NORMAL");
  assert.match(result.text, /WhatsApp.*CONNECTED/);
  assert.match(result.text, /Google Sheets.*CONNECTED/);
  assert.match(result.text, /Scheduler.*RUNNING/);
  assert.match(result.text, /Tidak ada masalah/);
  assert.equal(buildHealthCheck({ ...normal, checks: [{ name: "Pengaturan", status: "WARN", detail: "fallback" }] }).status, "ATTENTION");
});

test("health check flags disconnected WhatsApp, failed Sheets, and stopped scheduler", () => {
  const whatsapp = buildHealthCheck({ ...normal, socketConnected: false });
  assert.equal(whatsapp.status, "ERROR");
  assert.match(whatsapp.text, /WhatsApp disconnected/);

  const sheets = buildHealthCheck({ ...normal, sheetsConnected: false });
  assert.equal(sheets.status, "ERROR");
  assert.match(sheets.text, /Google Sheets tidak dapat diperiksa/);

  const scheduler = buildHealthCheck({ ...normal, schedulerRunning: false });
  assert.equal(scheduler.status, "ERROR");
  assert.match(scheduler.text, /Scheduler berhenti/);
});