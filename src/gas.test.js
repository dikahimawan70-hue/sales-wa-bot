import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source = await readFile(new URL("../gas/Code.gs", import.meta.url), "utf8");

function makeSheet(name, values) {
  const rows = values.map((row) => [...row]);
  return {
    getName: () => name,
    getLastRow: () => rows.length,
    getLastColumn: () => Math.max(0, ...rows.map((row) => row.length)),
    getDataRange: () => ({ getValues: () => rows.map((row) => [...row]) }),
    getRange(row, column, height = 1, width = 1) {
      return {
        getValues() {
          return Array.from({ length: height }, (_, rowOffset) =>
            Array.from({ length: width }, (_, columnOffset) => rows[row - 1 + rowOffset]?.[column - 1 + columnOffset] ?? ""));
        },
        setValues(values) {
          values.forEach((value, rowOffset) => {
            while (rows.length < row + rowOffset) rows.push([]);
            value.forEach((cell, columnOffset) => { rows[row - 1 + rowOffset][column - 1 + columnOffset] = cell; });
          });
        },
        setValue(value) {
          while (rows.length < row) rows.push([]);
          rows[row - 1][column - 1] = value;
        }
      };
    },
    rows
  };
}

function makeApi({ legacySetup = false } = {}) {
  const today = "2026-11-23";
  const tables = new Map([
    ...(!legacySetup ? [["User", makeSheet("User", [
      ["nomor_wa", "nama", "role", "sales_id", "status"],
      ["TEST_PHONE_1", "TEST_SALES_A", "SALES", "S1", "AKTIF"],
      ["TEST_PHONE_2", "TEST_SALES_B", "SALES", "S2", "NONAKTIF"],
      ["TEST_PHONE_3", "TEST_SUPERVISOR", "SUPERVISOR", "", "AKTIF"]
    ])]] : []),
    ["Sales", makeSheet("Sales", [
      ...(legacySetup
        ? [["ID", "Nama", "Nomor WhatsApp", "Role", "Status", "Tanggal Bergabung"],
          ["S1", "TEST_SALES_A", "TEST_PHONE_1", "SALES", "AKTIF", "2026-01-01"],
          ["S2", "TEST_SALES_B", "TEST_PHONE_2", "SALES", "NONAKTIF", "2026-01-01"],
          ["", "TEST_SUPERVISOR", "TEST_PHONE_3", "SUPERVISOR", "AKTIF", ""]]
        : [["id", "nama", "status"], ["S1", "TEST_SALES_A", "AKTIF"], ["S2", "TEST_SALES_B", "NONAKTIF"]])
    ])],
    ["Periode", makeSheet("Periode", [
      ["id", "nama", "start_date", "end_date", "effective_days", "daily_target", "status"],
      ["P1", "Periode Uji", "2020-01-01", "2030-12-31", 22, legacySetup ? "" : 500000, "AKTIF"]
    ])],
    ["Setoran", makeSheet("Setoran", legacySetup
      ? [["ID", "Tanggal", "Nomor WhatsApp", "Nama Sales", "Nominal", "Waktu Input", "Penginput"],
        ["legacy-deposit", today, "TEST_PHONE_1", "TEST_SALES_A", 300000, "2026-11-23 10:00", "TEST_PHONE_1"]]
      : [["id", "tanggal", "periode_id", "sales_id", "sales_name", "amount", "sender", "timestamp", "status", "updated_at", "message_id"]])],
    ...(legacySetup ? [["Pengaturan", makeSheet("Pengaturan", [
      ["Parameter", "Nilai", "Keterangan"], ["TARGET_HARIAN", 600000, "Target harian"]
    ])]] : [])
  ]);
  const spreadsheet = {
    getSheetByName: (name) => tables.get(name) || null,
    insertSheet(name) {
      const sheet = makeSheet(name, []);
      tables.set(name, sheet);
      return sheet;
    }
  };
  let id = 0;
  const logs = [];
  const context = {
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : ["2026-11-23T03:00:00Z"])); }
      static now() { return Date.parse("2026-11-23T03:00:00Z"); }
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => "test-secret" }) },
    SpreadsheetApp: { getActiveSpreadsheet: () => spreadsheet },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    Logger: { log: (message) => logs.push(message) },
    Utilities: {
      getUuid: () => "test-id-" + (++id),
      formatDate: (date, zone, pattern) => new Intl.DateTimeFormat("en-CA", {
        timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit"
      }).format(date)
    },
    ContentService: {
      MimeType: { JSON: "application/json" },
      createTextOutput(content) { return { content, setMimeType() { return this; } }; }
    }
  };
  vm.runInNewContext(source, context);
  return {
    today,
    tables,
    logs,
    dispatch: context.dispatch,
    post(action, body = {}, secret = "test-secret") {
      const response = context.doPost({ postData: { contents: JSON.stringify({ action, secret, ...body }) } });
      return JSON.parse(response.content);
    }
  };
}

test("manual dispatch without a POST payload reports how to run it", () => {
  const api = makeApi();
  const result = api.dispatch(undefined);
  assert.equal(result.success, false);
  assert.match(result.error, /doPost|POST/i);
});

test("API auth failure logs safe diagnostic flags without secrets", () => {
  const api = makeApi();
  assert.equal(api.post("getPeriod", {}, "wrong-secret").error, "Akses API ditolak.");
  assert.deepEqual(JSON.parse(api.logs[0]), { authConfigured: true, authReceived: true, authMatches: false });
  assert.equal(api.logs[0].includes("wrong-secret"), false);
});

test("Apps Script rejects duplicate and cross-sales deposits", () => {
  const api = makeApi();
  const base = { actor_phone: "TEST_PHONE_1", target_phone: "TEST_PHONE_1", date: api.today, amount: 500000 };
  const saved = api.post("saveDeposit", { ...base, message_id: "save-1" });
  assert.equal(saved.success, true, JSON.stringify(saved));
  assert.match(api.post("saveDeposit", { ...base, message_id: "save-2" }).error, /sudah ada/i);
  assert.match(api.post("saveDeposit", { ...base, target_phone: "TEST_PHONE_2", message_id: "save-3" }).error, /tidak ditemukan|tidak aktif/i);
  assert.equal(api.tables.get("Setoran").rows.length, 2);
});

test("supervisor historical edits preserve one audit row and replay safely", () => {
  const api = makeApi();
  const date = "2026-11-20";
  api.tables.get("Setoran").rows.push([
    "deposit-1", date, "P1", "S2", "TEST_SALES_B", 100000, "TEST_PHONE_2", new Date(), "AKTIF", "", ""
  ]);
  const body = {
    actor_phone: "TEST_PHONE_3", target_phone: "TEST_PHONE_2", date,
    amount: 250000, message_id: "edit-1"
  };
  const edited = api.post("editDeposit", body);
  assert.equal(edited.success, true, JSON.stringify(edited));
  assert.equal(api.post("editDeposit", body).replay, true);
  const setoran = api.tables.get("Setoran").rows[1];
  assert.equal(setoran[5], 250000);
  const log = api.tables.get("Log_Edit").rows;
  assert.equal(log.length, 2);
  assert.equal(log[1][5], 100000);
  assert.equal(log[1][6], 250000);
  assert.equal(log[1][log[0].indexOf("status")], "TERKIRIM");
});

test("legacy deposit headers gain idempotency fields without losing rows", () => {
  const api = makeApi();
  const sheet = api.tables.get("Setoran");
  sheet.rows[0] = sheet.rows[0].slice(0, 9);
  sheet.rows.push(["legacy-1", api.today, "P1", "S1", "TEST_SALES_A", 100000, "TEST_PHONE_1", new Date(), "AKTIF"]);
  const result = api.post("editDeposit", {
    actor_phone: "TEST_PHONE_1", target_phone: "TEST_PHONE_1", date: api.today,
    amount: 200000, message_id: "legacy-edit-1"
  });
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(sheet.rows[1][5], 200000);
  assert.equal(sheet.rows[0].includes("message_id"), true);
});

test("Apps Script denies protected reports to sales", () => {
  const api = makeApi();
  assert.match(api.post("getTeamSummary", { actor_phone: "TEST_PHONE_1" }).error, /hanya untuk supervisor/i);
  assert.match(api.post("editDeposit", {
    actor_phone: "TEST_PHONE_1", target_phone: "TEST_PHONE_1", date: "2026-11-20",
    amount: 200000, message_id: "sales-past-edit"
  }).error, /hanya boleh mengedit setoran sendiri untuk hari ini/i);
});

test("legacy setupDatabase Sales and Pengaturan schema remains compatible", () => {
  const api = makeApi({ legacySetup: true });
  assert.equal(api.post("lookupUser", { nomor_wa: "TEST_PHONE_1" }).user.sales_id, "S1");
  assert.equal(api.post("lookupUser", { nomor_wa: "TEST_PHONE_3" }).user.role, "SUPERVISOR");
  assert.equal(api.post("getMyDeposit", { actor_phone: "TEST_PHONE_1", date: api.today }).deposit.amount, 300000);
  assert.equal(api.post("getPeriod", {}).period.daily_target, 600000);
  assert.match(api.post("saveDeposit", {
    actor_phone: "TEST_PHONE_1", target_phone: "TEST_PHONE_1", date: api.today,
    amount: 400000, message_id: "legacy-duplicate"
  }).error, /sudah ada/i);
  assert.equal(api.post("setSalesStatus", {
    actor_phone: "TEST_PHONE_3", sales_id: "S2", active: true, message_id: "legacy-activate"
  }).success, true);
  assert.equal(api.tables.has("User"), false);
});

test("overlapping company periods identify the conflicting spreadsheet rows", () => {
  const api = makeApi();
  api.tables.get("Periode").rows.push([
    "P2", "Periode Tumpang Tindih", "2026-11-01", "2026-12-01", 20, 500000, "AKTIF"
  ]);

  assert.match(api.post("getPeriod", {}).error, /baris Periode: 2, 3/);
});

test("identical per-sales period rows act as one company period", () => {
  const api = makeApi();
  const sheet = api.tables.get("Periode");
  sheet.rows[0] = ["ID", "Nama", "Tanggal Mulai", "Tanggal Selesai", "Hari Efektif", "Target Harian", "Status"];
  sheet.rows.splice(1, 1,
    ["1", "Dika", "23/11/2026", "27/12/2026", 29, 500000, "AKTIF"],
    ["2", "Reza", "23/11/2026", "27/12/2026", 29, 500000, "AKTIF"],
    ["3", "Satria", "23/11/2026", "27/12/2026", 29, 500000, "AKTIF"],
    ["4", "Marlinto", "23/11/2026", "27/12/2026", 29, 500000, "AKTIF"],
    ["5", "Masruri", "23/11/2026", "27/12/2026", 29, 500000, "AKTIF"],
    ["6", "Yayan", "23/11/2026", "27/12/2026", 29, 500000, "AKTIF"]
  );

  const period = api.post("getPeriod", {}).period;
  assert.equal(period.start_date, "2026-11-23");
  assert.equal(period.end_date, "2026-12-27");
  assert.equal(period.effective_days, 29);
  assert.match(period.name, /^Periode 2026-11-23 s\.d\. 2026-12-27$/);
  assert.equal(api.post("setDailyTarget", { actor_phone: "TEST_PHONE_3", amount: 600000 }).success, true);
  assert.equal(api.post("setEffectiveDays", { actor_phone: "TEST_PHONE_3", days: 28 }).success, true);
  assert.ok(sheet.rows.slice(1).every((row) => row[4] === 28 && row[5] === 600000));
});

test("Sales and supervisor can complete the deposit and report workflow", () => {
  const api = makeApi();
  const sheet = api.tables.get("Periode");
  sheet.rows[0] = ["ID", "Nama", "Tanggal Mulai", "Tanggal Selesai", "Hari Efektif", "Target Harian", "Status"];
  sheet.rows.splice(1, 1,
    ["1", "Dika", "23/11/2026", "27/12/2026", 29, 500000, "AKTIF"],
    ["2", "Reza", "23/11/2026", "27/12/2026", 29, 500000, "AKTIF"],
    ["3", "Satria", "23/11/2026", "27/12/2026", 29, 500000, "AKTIF"],
    ["4", "Marlinto", "23/11/2026", "27/12/2026", 29, 500000, "AKTIF"],
    ["5", "Masruri", "23/11/2026", "27/12/2026", 29, 500000, "AKTIF"],
    ["6", "Yayan", "23/11/2026", "27/12/2026", 29, 500000, "AKTIF"]
  );
  const supervisor = "TEST_PHONE_3";
  const sales = "TEST_PHONE_1";

  api.post("setSalesStatus", { actor_phone: supervisor, sales_id: "S2", active: true, message_id: "workflow-activate" });
  assert.deepEqual(
    Array.from(api.post("getActiveSales", { actor_phone: supervisor }).sales, (person) => person.sales_id),
    ["S1", "S2"]
  );
  assert.equal(api.post("getSalesDirectory", { actor_phone: supervisor }).sales.length, 2);
  api.post("setDailyTarget", { actor_phone: supervisor, amount: 600000 });
  api.post("setEffectiveDays", { actor_phone: supervisor, days: 28 });
  assert.equal(api.post("saveDeposit", {
    actor_phone: sales, target_phone: sales, date: api.today, amount: 700000, message_id: "workflow-sales-save"
  }).success, true);
  assert.equal(api.post("editDeposit", {
    actor_phone: sales, target_phone: sales, date: api.today, amount: 750000, message_id: "workflow-sales-edit"
  }).success, true);
  assert.match(api.post("editDeposit", {
    actor_phone: sales, target_phone: sales, date: "2026-11-22", amount: 750000, message_id: "workflow-sales-past"
  }).error, /hanya boleh mengedit setoran sendiri untuk hari ini/i);

  assert.equal(api.post("saveDeposit", {
    actor_phone: supervisor, target_phone: "TEST_PHONE_2", date: api.today, amount: 400000,
    message_id: "workflow-supervisor-save"
  }).success, true);
  const today = api.post("getTeamSummary", { actor_phone: supervisor, date: api.today });
  assert.equal(today.total, 1150000);
  assert.equal(today.team_target, 1200000);
  assert.equal(api.post("editDeposit", {
    actor_phone: supervisor, target_phone: "TEST_PHONE_2", date: api.today, amount: 500000,
    message_id: "workflow-supervisor-edit"
  }).success, true);
  assert.equal(api.tables.get("Log_Edit").rows.length, 4);

  const userDeposit = api.post("getMyDeposit", { actor_phone: sales, date: api.today });
  assert.equal(userDeposit.deposit.amount, 750000);
  const target = api.post("getTargetInfo", { actor_phone: sales, date: api.today });
  assert.equal(target.daily_target, 600000);
  assert.equal(target.period_target, 16800000);
  assert.equal(api.post("getPeriodSummary", { actor_phone: sales }).total, 750000);
  const periodRecap = api.post("getTeamSummary", { actor_phone: supervisor });
  assert.equal(periodRecap.total, 1250000);
  assert.equal(periodRecap.team_target, 33600000);
  const report = api.post("claimDailyReport", { date: api.today }).report;
  assert.match(report.text, /Total: Rp1\.250\.000/);
  assert.match(report.text, /Target tim: Rp1\.200\.000/);
  assert.equal(api.post("claimDailyReport", { date: api.today }).report, null);
});

test("supervisors can activate a salesperson without creating a new user", () => {
  const api = makeApi();
  const result = api.post("setSalesStatus", {
    actor_phone: "TEST_PHONE_3", sales_id: "S2", active: true, message_id: "activate-1"
  });
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(api.tables.get("Sales").rows[2][2], "AKTIF");
  assert.equal(api.tables.get("User").rows[2][4], "AKTIF");
  assert.equal(api.post("lookupUser", { nomor_wa: "TEST_PHONE_2" }).user.role, "SALES");
});

test("team target is dynamic and the daily recap is claimed once", () => {
  const api = makeApi();
  api.post("setSalesStatus", { actor_phone: "TEST_PHONE_3", sales_id: "S2", active: true, message_id: "activate-2" });
  api.post("saveDeposit", {
    actor_phone: "TEST_PHONE_1", target_phone: "TEST_PHONE_1", date: api.today,
    amount: 500000, message_id: "team-save-1"
  });
  api.post("saveDeposit", {
    actor_phone: "TEST_PHONE_3", target_phone: "TEST_PHONE_2", date: api.today,
    amount: 400000, message_id: "team-save-2"
  });
  const result = api.post("getTeamSummary", { actor_phone: "TEST_PHONE_3", date: api.today });
  assert.equal(result.total, 900000);
  assert.equal(result.team_target, 1000000);
  assert.equal(result.achievement_percent, 90);
  assert.deepEqual(Array.from(result.sales, (row) => row.target_met), [true, false]);
  assert.ok(api.post("claimDailyReport", { date: api.today }).report);
  assert.equal(api.post("claimDailyReport", { date: api.today }).report, null);
});

test("daily recap excludes deposits from sales who are no longer active", () => {
  const api = makeApi();
  api.post("setSalesStatus", { actor_phone: "TEST_PHONE_3", sales_id: "S2", active: true, message_id: "activate-recap" });
  api.post("saveDeposit", {
    actor_phone: "TEST_PHONE_1", target_phone: "TEST_PHONE_1", date: api.today,
    amount: 500000, message_id: "recap-save-1"
  });
  api.post("saveDeposit", {
    actor_phone: "TEST_PHONE_3", target_phone: "TEST_PHONE_2", date: api.today,
    amount: 400000, message_id: "recap-save-2"
  });
  api.post("setSalesStatus", { actor_phone: "TEST_PHONE_3", sales_id: "S2", active: false, message_id: "deactivate-recap" });

  const report = api.post("claimDailyReport", { date: api.today }).report;
  assert.match(report.text, /\nTotal: Rp500\.000/);
  assert.match(report.text, /\nTarget tim: Rp500\.000/);
  assert.doesNotMatch(report.text, /TEST_SALES_B/);
});

test("reminders reserve only active sales without a deposit and do not repeat", () => {
  const api = makeApi();
  api.post("setSalesStatus", { actor_phone: "TEST_PHONE_3", sales_id: "S2", active: true, message_id: "activate-3" });
  api.post("saveDeposit", {
    actor_phone: "TEST_PHONE_1", target_phone: "TEST_PHONE_1", date: api.today,
    amount: 500000, message_id: "reminder-save-1"
  });
  const first = api.post("getReminderCandidates", { date: api.today, time: "18:00" });
  assert.deepEqual(Array.from(first.sales, (row) => row.sales_id), ["S2"]);
  assert.equal(api.post("getReminderCandidates", { date: api.today, time: "18:00" }).sales.length, 0);
  api.post("recordReminder", {
    date: api.today, time: "18:00", sales_ids: ["S2"], whatsapp_message_id: "wa-message-test"
  });
  const log = api.tables.get("Reminder_Log").rows[1];
  assert.equal(log[0], api.today);
  assert.equal(log[1], "18:00");
  assert.equal(log[4], "TERKIRIM");
});

test("a stale reminder lease is retried and a fresh lease remains reserved", () => {
  const api = makeApi();
  api.tables.set("Reminder_Log", makeSheet("Reminder_Log", [
    ["tanggal", "waktu", "sales_id", "sales_name", "status", "whatsapp_message_id", "updated_at"],
    [api.today, "18:00", "S1", "TEST_SALES_A", "PENDING", "", "2026-11-23T02:59:00Z"]
  ]));

  const fresh = api.post("getReminderCandidates", { date: api.today, time: "18:00" });
  assert.deepEqual(Array.from(fresh.sales), []);
  assert.equal(fresh.pending, true);

  api.tables.get("Reminder_Log").rows[1][6] = "2026-11-23T02:00:00Z";
  const stale = api.post("getReminderCandidates", { date: api.today, time: "18:00" });
  assert.deepEqual(Array.from(stale.sales, (person) => person.sales_id), ["S1"]);
  assert.equal(stale.pending, false);
  assert.equal(api.tables.get("Reminder_Log").rows[1][4], "PENDING");
});

test("a stale daily report claim can be recovered after a process restart", () => {
  const api = makeApi();
  api.post("saveDeposit", {
    actor_phone: "TEST_PHONE_1", target_phone: "TEST_PHONE_1", date: api.today,
    amount: 500000, message_id: "stale-report-save"
  });
  api.tables.set("Daily_Report_Log", makeSheet("Daily_Report_Log", [
    ["tanggal", "status", "whatsapp_message_id", "updated_at"],
    [api.today, "CLAIMED", "", "2026-11-23T02:00:00Z"]
  ]));

  const result = api.post("claimDailyReport", { date: api.today });
  assert.match(result.report.text, /Rekap setoran/);
  assert.equal(api.tables.get("Daily_Report_Log").rows[1][1], "CLAIMED");
});

test("edit retry resumes its pending audit row even when the deposit message id is already saved", () => {
  const api = makeApi();
  const date = api.today;
  api.tables.get("Setoran").rows.push([
    "deposit-retry", date, "P1", "S1", "TEST_SALES_A", 250000, "TEST_PHONE_1",
    new Date(), "AKTIF", "", "edit-retry-1"
  ]);
  api.tables.set("Log_Edit", makeSheet("Log_Edit", [
    ["timestamp", "deposit_id", "sales_id", "sales_name", "tanggal", "old_amount", "new_amount", "actor", "reason", "message_id", "status"],
    [new Date(), "deposit-retry", "S1", "TEST_SALES_A", date, 100000, 250000, "TEST_PHONE_1", "retry", "edit-retry-1", "PENDING"]
  ]));

  const result = api.post("editDeposit", {
    actor_phone: "TEST_PHONE_1", target_phone: "TEST_PHONE_1", date,
    amount: 250000, message_id: "edit-retry-1"
  });
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(api.tables.get("Log_Edit").rows[1][10], "TERKIRIM");
});

test("failed sales status synchronization rolls back the user status", () => {
  const api = makeApi();
  const sheet = api.tables.get("Sales");
  const originalGetRange = sheet.getRange;
  let failOnce = true;
  sheet.getRange = (row, column, height, width) => {
    const range = originalGetRange(row, column, height, width);
    const originalSetValue = range.setValue;
    range.setValue = (value) => {
      if (failOnce && row === 3 && column === 3) {
        failOnce = false;
        throw new Error("simulated sheet write failure");
      }
      return originalSetValue(value);
    };
    return range;
  };

  const result = api.post("setSalesStatus", {
    actor_phone: "TEST_PHONE_3", sales_id: "S2", active: true, message_id: "activate-rollback"
  });
  assert.equal(result.success, false);
  assert.equal(api.tables.get("Sales").rows[2][2], "NONAKTIF");
  assert.equal(api.tables.get("User").rows[2][4], "NONAKTIF");
});

test("supervisors can store, preview, and audit reminder configuration idempotently", () => {
  const api = makeApi();
  const defaults = { enabled: true, start: "18:00", end: "22:00", interval_minutes: 60 };
  const initial = api.post("getReminderConfig", { defaults });
  assert.equal(initial.reminder.source, "ENV");
  assert.equal(initial.reminder.start, "18:00");

  const config = { enabled: false, start: "17:30", end: "21:30", interval_minutes: 90 };
  const body = {
    actor_phone: "TEST_PHONE_3", config, defaults, message_id: "reminder-config-1"
  };
  const saved = api.post("setReminderConfig", body);
  assert.deepEqual({ ...saved.reminder }, config);
  assert.equal(api.post("getReminderConfig", { defaults }).reminder.source, "SPREADSHEET");
  assert.deepEqual(
    JSON.parse(api.post("getReminderConfig", { defaults }).reminder.source === "SPREADSHEET"
      ? api.tables.get("Pengaturan").rows[1][1] : "{}"),
    config
  );

  const replay = api.post("setReminderConfig", body);
  assert.equal(replay.replay, true);
  assert.equal(api.tables.get("Config_Log").rows.length, 2);
  assert.equal(api.tables.get("Config_Log").rows[1][6], "APPLIED");
  assert.equal(JSON.parse(api.tables.get("Config_Log").rows[1][3]).source, "ENV");
  assert.deepEqual(JSON.parse(api.tables.get("Config_Log").rows[1][4]), config);
  const history = api.post("getReminderConfigHistory", { actor_phone: "TEST_PHONE_3" });
  assert.equal(history.changes.length, 1);
  assert.equal(history.changes[0].actor, "3");
  assert.deepEqual({ ...history.changes[0].new_config }, config);
  assert.match(api.post("getReminderConfigHistory", { actor_phone: "TEST_PHONE_1" }).error, /hanya untuk supervisor/i);

  const status = api.post("getSystemCheck", { actor_phone: "TEST_PHONE_3", defaults });
  assert.ok(status.checks.every((check) => check.status === "OK"), JSON.stringify(status));
  assert.match(status.checks.find((check) => check.name === "Pengaturan reminder").detail, /nonaktif/);
});

test("reminder configuration validation rejects unsafe schedules without saving", () => {
  const api = makeApi();
  const result = api.post("setReminderConfig", {
    actor_phone: "TEST_PHONE_3",
    config: { enabled: true, start: "22:00", end: "18:00", interval_minutes: 0 },
    defaults: { enabled: true, start: "18:00", end: "22:00", interval_minutes: 60 },
    message_id: "reminder-config-invalid"
  });
  assert.match(result.error, /Pengaturan reminder tidak valid/);
  assert.equal(api.tables.has("Pengaturan"), false);
});

test("supervisors can repair a corrupt stored reminder config and audit the recovery", () => {
  const api = makeApi({ legacySetup: true });
  const settings = api.tables.get("Pengaturan");
  settings.rows.push(["REMINDER_CONFIG", "{broken-json", "Corrupt config"]);
  const result = api.post("setReminderConfig", {
    actor_phone: "TEST_PHONE_3",
    config: { enabled: true, start: "18:00", end: "22:00", interval_minutes: 60 },
    defaults: { enabled: true, start: "18:00", end: "22:00", interval_minutes: 60 },
    message_id: "reminder-config-repair"
  });
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(api.post("getReminderConfig", {}).reminder.source, "SPREADSHEET");
  const history = api.post("getReminderConfigHistory", { actor_phone: "TEST_PHONE_3" });
  assert.equal(history.changes[0].old_config, null);
  assert.equal(history.changes[0].new_config.start, "18:00");
});

test("system check warns when reminder settings still come from the server environment", () => {
  const api = makeApi();
  const result = api.post("getSystemCheck", {
    actor_phone: "TEST_PHONE_3",
    defaults: { enabled: true, start: "18:00", end: "22:00", interval_minutes: 60 }
  });
  const reminder = result.checks.find((check) => check.name === "Pengaturan reminder");
  assert.equal(reminder.status, "WARN");
  assert.match(reminder.detail, /fallback server/);
});

test("legacy reminder settings accept second precision and the old REMINDER_INTERVAL key", () => {
  const api = makeApi({ legacySetup: true });
  const settings = api.tables.get("Pengaturan");
  settings.rows.push(
    ["REMINDER_START", "18:00:00", "Mulai"],
    ["REMINDER_END", "22:00:00", "Selesai"],
    ["REMINDER_INTERVAL", 60, "Interval lama"]
  );

  const result = api.post("getReminderConfig", {
    defaults: { enabled: true, start: "19:00", end: "23:00", interval_minutes: 30 }
  });
  assert.deepEqual(
    { enabled: result.reminder.enabled, start: result.reminder.start, end: result.reminder.end, interval_minutes: result.reminder.interval_minutes },
    { enabled: true, start: "18:00", end: "22:00", interval_minutes: 60 }
  );
});
