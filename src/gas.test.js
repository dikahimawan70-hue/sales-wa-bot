import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { dutyMessage, handleDutyConfirmation } from "./loading-duty.js";
import { isKnownCommand } from "./commands.js";
import { canRunInChat, isCommandChat } from "./message-routing.js";

const source = (await readFile(new URL("../gas/Code.gs", import.meta.url), "utf8")) + "\n" +
  (await readFile(new URL("../gas/LoadingDuty.gs", import.meta.url), "utf8")) + "\n" +
  (await readFile(new URL("../gas/setupDatabase.gs", import.meta.url), "utf8"));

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

function makeApi({ legacySetup = false, webApp = false, spreadsheetId = "test-spreadsheet-id" } = {}) {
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
    getId: () => "test-spreadsheet-id",
    getSheetByName: (name) => tables.get(name) || null,
    insertSheet(name) {
      const sheet = makeSheet(name, []);
      tables.set(name, sheet);
      return sheet;
    }
  };
  let id = 0;
  const logs = [];
  const properties = new Map([["GOOGLE_APPS_SCRIPT_SECRET", "test-secret"], ["SPREADSHEET_ID", spreadsheetId]]);
  const context = {
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : ["2026-11-23T03:00:00Z"])); }
      static now() { return Date.parse("2026-11-23T03:00:00Z"); }
    },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (key) => properties.get(key) ?? null,
      setProperty: (key, value) => properties.set(key, value)
    }) },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => webApp ? null : spreadsheet,
      openById: (id) => {
        if (id !== spreadsheet.getId()) throw new Error("Spreadsheet unavailable");
        return spreadsheet;
      }
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    Logger: { log: (message) => logs.push(message) },
    Utilities: {
      getUuid: () => "test-id-" + (++id),
      formatDate: (date, zone, pattern) => pattern === "HH:mm"
        ? new Intl.DateTimeFormat("en-GB", {
          timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23"
        }).format(date) : new Intl.DateTimeFormat("en-CA", {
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
    properties,
    context,
    dispatch: context.dispatch,
    post(action, body = {}, secret = "test-secret") {
      const response = context.doPost({ postData: { contents: JSON.stringify({ action, secret, ...body }) } });
      return JSON.parse(response.content);
    }
  };
}

test("piket memakai tanggal Sheets, otorisasi, dan riwayat nyata dalam simulasi", () => {
  const api = makeApi();
  const names = ["Satria", "Masruri", "Marlinto", "Yayan"];
  api.tables.get("User").rows.splice(1, 10,
    ...names.map((name, i) => [String(1001 + i), name, "SALES", "S" + (i + 1), "AKTIF"]),
    ["1005", "Supervisor", "SUPERVISOR", "", "AKTIF"]);
  api.tables.get("Sales").rows.splice(0, 10, ["id", "nama", "status"],
    ...names.map((name, i) => ["S" + (i + 1), name, "AKTIF"]));
  assert.equal(api.post("listDuty", { actor_phone: "1001" }).success, false);
  const first = api.post("listDuty", { actor_phone: "1005" });
  assert.equal(first.success, true, JSON.stringify(first));
  assert.equal(first.days[0].name, "Satria");
  const settings = api.tables.get("Pengaturan").rows;
  const anchor = settings.find(row => row[0] === "LOADING_DUTY_ANCHOR");
  anchor[1] = new api.context.Date("2026-11-22T17:00:00Z");
  const again = api.post("listDuty", { actor_phone: "1005" });
  assert.equal(again.success, true, JSON.stringify(again));
  const change = { actor_phone: "1005", date: api.today, sales_id: "S2", message_id: "change-1" };
  assert.equal(api.post("changeDuty", change).success, true);
  assert.equal(api.post("changeDuty", change).success, true);
  assert.equal(api.post("confirmDuty", { actor_phone: "1001", message_id: "wrong" }).confirmed, false);
  assert.equal(api.post("confirmDuty", { actor_phone: "1002", message_id: "right" }).confirmed, true);
  assert.equal(api.post("confirmDuty", { actor_phone: "1002", message_id: "right" }).confirmed, false);
  assert.equal(api.post("stopDuty", { actor_phone: "1001", message_id: "stop-bad" }).success, false);
  assert.equal(api.post("stopDuty", { actor_phone: "1005", message_id: "stop-good" }).success, true);
  const [headers, row] = api.tables.get("Loading_Duty").rows;
  assert.equal(row[1], "S2");
  assert.equal(row[3], "CONFIRMED");
  assert.equal(JSON.parse(row[headers.indexOf("changes")]).length, 2);
});

function makeDutyApi() {
  const api = makeApi();
  const names = ["Satria", "Masruri", "Marlinto", "Yayan"];
  api.tables.get("User").rows.splice(1, 10,
    ...names.map((name, i) => [String(1001 + i), name, "SALES", "S" + (i + 1), "AKTIF"]),
    ["1005", "Supervisor", "SUPERVISOR", "", "AKTIF"]);
  api.tables.get("Sales").rows.splice(0, 10, ["id", "nama", "status"],
    ...names.map((name, i) => ["S" + (i + 1), name, "AKTIF"]));
  const format = api.context.Utilities.formatDate;
  api.context.Utilities.formatDate = (date, zone, pattern) =>
    pattern === "HH:mm" ? "14:15" : format(date, zone, pattern);
  return api;
}

test("web app reads and writes the configured spreadsheet without an active container", () => {
  const api = makeApi({ webApp: true });
  assert.equal(api.context.SpreadsheetApp.getActiveSpreadsheet(), null);
  const user = api.post("lookupUser", { nomor_wa: "TEST_PHONE_1" });
  assert.equal(user.success, true);
  assert.equal(user.user.sales_id, "S1");
  const registered = api.post("registerTransaction", {
    actor_phone: "TEST_PHONE_1", date: api.today, amount: 500000, message_id: "web-app-deposit"
  });
  assert.equal(registered.success, true, JSON.stringify(registered));
  assert.ok(api.tables.has("Transaction_Log"));
});

test("web app reports missing or inaccessible database configuration", () => {
  const missing = makeApi({ webApp: true, spreadsheetId: "" });
  assert.match(missing.post("lookupUser", { nomor_wa: "TEST_PHONE_1" }).error, /Database spreadsheet belum dikonfigurasi/);
  const inaccessible = makeApi({ webApp: true, spreadsheetId: "unavailable-test-id" });
  assert.match(inaccessible.post("lookupUser", { nomor_wa: "TEST_PHONE_1" }).error, /Database spreadsheet tidak dapat dibuka/);
});

test("bound editor configures the database without replacing another spreadsheet", () => {
  const api = makeApi({ spreadsheetId: "" });
  api.context.configureDatabaseSpreadsheet();
  assert.equal(api.properties.get("SPREADSHEET_ID"), "test-spreadsheet-id");
  api.properties.set("SPREADSHEET_ID", "other-test-id");
  assert.throws(() => api.context.configureDatabaseSpreadsheet(), /spreadsheet lain/);
  assert.equal(api.properties.get("SPREADSHEET_ID"), "other-test-id");
  assert.throws(() => makeApi({ webApp: true }).context.configureDatabaseSpreadsheet(), /editor spreadsheet/);
});

test("HADIR matches numeric sales IDs read from Sheets", () => {
  const api = makeDutyApi();
  api.tables.get("User").rows[1][3] = 1;
  api.tables.get("Sales").rows[1][0] = 1;
  const job = api.post("tickDuty", { outbound_message_id: "reminder-1" }).jobs[0];
  assert.equal(job.name, "Satria");
  const [headers, row] = api.tables.get("Loading_Duty").rows;
  row[headers.indexOf("sales_id")] = 1;
  const result = api.post("confirmDuty", { actor_phone: "1001", message_id: "hadir-1" });
  assert.equal(result.confirmed, true, JSON.stringify(result));
  assert.equal(row[headers.indexOf("status")], "CONFIRMED");
  assert.equal(api.post("confirmDuty", { actor_phone: "1001", message_id: "hadir-2" }).reason, "ALREADY_CONFIRMED");
  assert.equal(api.post("confirmDuty", { actor_phone: "1002", message_id: "hadir-3" }).reason, "NOT_ASSIGNED");
});

test("group reminder to HADIR completes through the bot and Apps Script", async () => {
  const api = makeDutyApi(), group = "test-group@g.us";
  const job = api.post("tickDuty", { outbound_message_id: "reminder-1" }).jobs[0];
  const outgoing = dutyMessage(job);
  assert.deepEqual(outgoing.mentions, ["1001@s.whatsapp.net"]);
  api.post("finishDuty", { date: api.today, slot: job.slot, message_id: "reminder-1", success: true });
  assert.equal(isCommandChat(group, group) && isKnownCommand("HADIR") && canRunInChat(group, group, "SALES"), true);
  const replies = [];
  await handleDutyConfirmation({
    message: { key: { id: "reply-1" }, message: { extendedTextMessage: { contextInfo: { stanzaId: "reminder-1" } } } },
    senderPhone: "1001", reply: async text => replies.push(text),
    callApi: async (action, body) => api.post(action, body)
  });
  assert.match(replies[0], /Terima kasih/);
  assert.equal(api.post("tickDuty", { outbound_message_id: "reminder-2" }).jobs.length, 0);
});

test("follow-up accepts a late acknowledgement without rewriting the final status", () => {
  const api = makeDutyApi();
  api.post("tickDuty", { outbound_message_id: "reminder-1" });
  api.context.Date = class extends Date {
    constructor(...args) { super(...(args.length ? args : ["2026-11-24T00:00:00Z"])); }
    static now() { return Date.parse("2026-11-24T00:00:00Z"); }
  };
  const format = api.context.Utilities.formatDate;
  api.context.Utilities.formatDate = (date, zone, pattern) => pattern === "HH:mm" ? "07:00" : format(date, zone, pattern);
  const followup = api.post("tickDuty", { outbound_message_id: "followup-1" }).jobs[0];
  assert.equal(followup.kind, "followup");
  api.post("finishDuty", { date: followup.date, slot: "followup", message_id: "followup-1", success: true });
  const result = api.post("confirmDuty", { actor_phone: "1001", message_id: "late-1", quoted_id: "followup-1" });
  assert.equal(result.confirmed, true, JSON.stringify(result));
  assert.equal(result.late, true);
  const [headers, row] = api.tables.get("Loading_Duty").rows;
  assert.equal(row[headers.indexOf("status")], "BELUM KONFIRMASI");
  assert.ok(JSON.parse(row[headers.indexOf("changes")]).some(x => x.type === "LATE_ACKNOWLEDGED"));
  assert.equal(api.post("confirmDuty", { actor_phone: "1001", message_id: "late-2", quoted_id: "followup-1" }).reason, "ALREADY_CONFIRMED_LATE");
});

test("TIDAK HADIR menukar antrean, menjaga riwayat dan menolak pengirim lain", () => {
  const api = makeDutyApi();
  const schedule = () => api.post("listDuty", { actor_phone: "1005" }).days;
  assert.deepEqual(schedule().slice(0, 4).map(d => d.name), ["Satria", "Masruri", "Marlinto", "Yayan"]);
  const reminder = api.post("tickDuty", { outbound_message_id: "reminder-a" }).jobs[0];
  api.post("finishDuty", { date: api.today, slot: reminder.slot, message_id: "reminder-a", success: true });
  const command = { actor_phone: "1005", message_id: "absent-1", quoted_id: "reminder-a", outbound_message_id: "reminder-b" };
  assert.equal(api.post("absentDuty", { ...command, actor_phone: "1001" }).success, false);
  assert.equal(api.post("absentDuty", { ...command, quoted_id: "wrong" }).success, false);
  const result = api.post("absentDuty", command);
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.job.name, "Masruri");
  assert.equal(result.job.message_id, "reminder-b");
  api.post("finishDuty", { date: api.today, slot: result.job.slot, message_id: "reminder-a", success: true });
  api.post("finishDuty", { date: api.today, slot: result.job.slot, message_id: "reminder-b", success: true });
  assert.equal(schedule()[0].status, "REMINDED");
  const format = api.context.Utilities.formatDate;
  api.context.Utilities.formatDate = (date, zone, pattern) => pattern === "HH:mm" ? "14:30" : format(date, zone, pattern);
  assert.equal(api.post("tickDuty", { outbound_message_id: "next" }).jobs[0].name, "Masruri");
  assert.equal(api.post("absentDuty", command).replay, true);
  assert.equal(api.post("absentDuty", { ...command, message_id: "absent-2" }).success, false);
  assert.deepEqual(schedule().slice(0, 4).map(d => d.name), ["Masruri", "Satria", "Marlinto", "Yayan"]);
  assert.equal(api.post("confirmDuty", { actor_phone: "1001", message_id: "hadir-a" }).confirmed, false);
  assert.equal(api.post("confirmDuty", { actor_phone: "1002", message_id: "hadir-b" }).confirmed, true);
  const [headers, row] = api.tables.get("Loading_Duty").rows;
  const event = JSON.parse(row[headers.indexOf("changes")]).find(c => c.type === "TIDAK_HADIR");
  assert.equal(event.status, "TIDAK HADIR");
  assert.equal(event.old_id, "S1");
  assert.equal(event.new_id, "S2");
  assert.equal(event.moved_to, "2026-11-24");
  assert.equal(api.post("tickDuty", { outbound_message_id: "again" }).jobs.length, 0);
});

test("penggantian melewati Minggu dan petugas nonaktif", () => {
  const api = makeDutyApi();
  const BaseDate = api.context.Date;
  api.context.Date = class extends BaseDate {
    constructor(...args) { super(...(args.length ? args : ["2026-11-28T07:15:00Z"])); }
  };
  const days = api.post("listDuty", { actor_phone: "1005" }).days;
  assert.equal(days[0].date, "2026-11-28");
  const next = days[1].name;
  api.tables.get("Sales").rows.find(r => r[1] === next)[2] = "NONAKTIF";
  const reminder = api.post("tickDuty", { outbound_message_id: "sat" }).jobs[0];
  const result = api.post("absentDuty", { actor_phone: "1005", message_id: "sat-absent", quoted_id: "sat", outbound_message_id: "sat-new" });
  assert.equal(result.success, true, JSON.stringify(result));
  assert.notEqual(result.job.name, next);
  const updated = api.post("listDuty", { actor_phone: "1005" }).days;
  assert.equal(updated[1].date, "2026-11-30");
  assert.equal(updated[1].name, days[0].name);
  assert.notEqual(updated[0].name, updated[1].name);
  assert.ok(reminder);
});

test("penggantian setelah 17:00 menunggu susulan dan riwayat bertahan setelah restart", () => {
  const api = makeDutyApi();
  let clock = "14:15";
  const format = api.context.Utilities.formatDate;
  api.context.Utilities.formatDate = (date, zone, pattern) => pattern === "HH:mm" ? clock : format(date, zone, pattern);
  api.post("listDuty", { actor_phone: "1005" });
  const job = api.post("tickDuty", { outbound_message_id: "first" }).jobs[0];
  api.post("finishDuty", { date: api.today, slot: job.slot, message_id: "first", success: true });
  clock = "17:01";
  assert.equal(api.post("tickDuty", { outbound_message_id: "late" }).jobs.length, 0);
  const result = api.post("absentDuty", { actor_phone: "1005", message_id: "absent", quoted_id: "first", outbound_message_id: "new" });
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.job, null);
  const fresh = { Date: api.context.Date, Utilities: api.context.Utilities, SpreadsheetApp: api.context.SpreadsheetApp,
    LockService: api.context.LockService, PropertiesService: api.context.PropertiesService };
  vm.runInNewContext(source, fresh);
  const days = fresh.dispatch({ action: "listDuty", actor_phone: "1005" }).days;
  assert.equal(days[0].name, "Masruri");
  assert.equal(days[0].status, "PENDING_CONFIRMATION");
  assert.equal(days[1].name, "Satria");
  assert.equal(fresh.dispatch({ action: "absentDuty", actor_phone: "1005", message_id: "absent", quoted_id: "first", outbound_message_id: "new" }).replay, true);
});

test("antrean pengganti mempertahankan perubahan manual berikutnya", () => {
  const api = makeDutyApi();
  const days = api.post("listDuty", { actor_phone: "1005" }).days;
  assert.equal(api.post("changeDuty", { actor_phone: "1005", date: days[2].date, sales_id: "S4", message_id: "manual" }).success, true);
  api.post("tickDuty", { outbound_message_id: "original" });
  const result = api.post("absentDuty", { actor_phone: "1005", message_id: "absent", quoted_id: "original", outbound_message_id: "replacement" });
  assert.equal(result.success, true, JSON.stringify(result));
  const updated = api.post("listDuty", { actor_phone: "1005" }).days;
  assert.equal(updated[1].name, "Satria");
  assert.equal(updated[2].name, "Yayan");
  assert.equal(updated[3].name, "Marlinto");
});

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

test("daily recap updates after repeated edits and coalesces concurrent claims", () => {
  const api = makeApi();
  const deposits = api.tables.get("Setoran");
  deposits.rows.push(["deposit-today", api.today, "P1", "S1", "TEST_SALES_A", 100000, "1", new Date(), "AKTIF", "", "initial"]);

  const first = api.post("claimDailyReport", { date: api.today }).report;
  assert.ok(first);
  assert.equal(api.post("claimDailyReport", { date: api.today }).report, null);
  api.post("finishDailyReport", { date: api.today, signature: first.signature, success: true });

  const edit = (amount, messageId) => api.post("editDeposit", {
    actor_phone: "1", target_phone: "1", date: api.today, amount, message_id: messageId
  });
  edit(300000, "edit-a");
  const inFlight = api.post("claimDailyReport", { date: api.today }).report;
  assert.equal(inFlight.update, true);
  edit(750000, "edit-b");
  api.post("finishDailyReport", { date: api.today, signature: inFlight.signature, success: true });

  const latest = api.post("claimDailyReport", { date: api.today }).report;
  assert.ok(latest);
  assert.match(latest.text, /750\.000/);
  assert.equal(api.post("claimDailyReport", { date: api.today }).report, null);
  api.post("finishDailyReport", { date: api.today, signature: latest.signature, success: true });
  assert.equal(api.post("claimDailyReport", { date: api.today }).report, null);
  assert.equal(api.tables.get("Log_Edit").rows.length, 3);
});

test("historical supervisor edits dirty only that date's previously sent recap", () => {
  const api = makeApi();
  const date = "2026-11-20";
  api.tables.get("Setoran").rows.push(["deposit-past", date, "P1", "S1", "TEST_SALES_A", 100000, "3", new Date(), "AKTIF", "", "initial"]);
  api.tables.set("Daily_Report_Log", makeSheet("Daily_Report_Log", [
    ["tanggal", "status", "whatsapp_message_id", "updated_at", "dirty", "claim_signature", "sent_signature"],
    [date, "TERKIRIM", "wa-report-1", new Date(), false, "old-claim", "old-signature"]
  ]));

  const edited = api.post("editDeposit", {
    actor_phone: "TEST_PHONE_3", target_phone: "TEST_PHONE_1", date,
    amount: 850000, message_id: "past-edit"
  });
  assert.equal(edited.success, true, JSON.stringify(edited));
  const recap = api.post("claimDirtyDailyReport").report;
  assert.equal(recap.date, date);
  assert.equal(recap.update, true);
  assert.match(recap.text, /850\.000/);
  assert.equal(api.post("claimDailyReport", { date: api.today }).report, null);
});

test("registered transactions reconcile an already saved deposit and claim one confirmation", () => {
  const api = makeApi();
  const transaction = {
    actor_phone: "TEST_PHONE_1", target_phone: "TEST_PHONE_1", date: api.today,
    amount: 500000, message_id: "wa-inbound-1"
  };
  assert.equal(api.post("registerTransaction", transaction).status, "PENDING");
  assert.equal(api.post("getTransactionStatus", transaction).status, "PENDING");

  assert.equal(api.post("saveDeposit", transaction).success, true);
  const found = api.post("getTransactionStatus", transaction);
  assert.equal(found.status, "SAVED");
  assert.equal(found.transaction.sales_id, "S1");
  assert.equal(found.transaction.amount, 500000);

  const first = api.post("claimTransactionConfirmation", {
    ...transaction, outbound_message_id: "wa-outbound-1"
  });
  assert.equal(first.transaction.outbound_message_id, "wa-outbound-1");
  assert.equal(api.post("claimTransactionConfirmation", {
    ...transaction, outbound_message_id: "wa-outbound-2"
  }).transaction, null);
  api.post("finishTransactionConfirmation", {
    message_id: transaction.message_id, outbound_message_id: "wa-outbound-1", success: true
  });
  assert.equal(api.post("claimNextTransactionConfirmation", {
    outbound_message_id: "wa-outbound-3"
  }).transaction, null);
  assert.equal(api.tables.get("Setoran").rows.length, 2);
});

test("uncertain transaction is never auto-saved and message IDs cannot change payload", () => {
  const api = makeApi();
  const transaction = {
    actor_phone: "TEST_PHONE_1", target_phone: "TEST_PHONE_1", date: api.today,
    amount: 500000, message_id: "wa-pending-1"
  };
  api.post("registerTransaction", transaction);
  assert.equal(api.post("getTransactionStatus", transaction).status, "PENDING");
  assert.equal(api.post("claimNextTransactionConfirmation", {
    outbound_message_id: "wa-outbound-pending"
  }).transaction, null);

  assert.match(api.post("registerTransaction", { ...transaction, amount: 700000 }).error, /ID transaksi sudah dipakai/i);
  assert.equal(api.tables.get("Setoran").rows.length, 1);
  assert.equal(api.post("markTransactionUncertain", transaction).status, "UNCERTAIN");
  assert.equal(api.post("getTransactionStatus", transaction).status, "UNCERTAIN");
  assert.equal(api.tables.get("Setoran").rows.length, 1);
});

test("a late save after uncertainty becomes confirmable after a restart", () => {
  const api = makeApi();
  const transaction = {
    actor_phone: "TEST_PHONE_1", target_phone: "TEST_PHONE_1", date: api.today,
    amount: 650000, message_id: "wa-late-save"
  };
  api.post("registerTransaction", transaction);
  api.post("markTransactionUncertain", transaction);
  api.post("saveDeposit", transaction);

  const claim = api.post("claimNextTransactionConfirmation", {
    outbound_message_id: "wa-stable-outbound"
  });
  assert.equal(claim.transaction.message_id, transaction.message_id);
  assert.equal(claim.transaction.amount, transaction.amount);
  assert.equal(api.post("getTransactionStatus", transaction).status, "SAVED");
});

test("pending reconciliation survives a restart and never re-saves automatically", () => {
  const api = makeApi();
  const transaction = {
    actor_phone: "TEST_PHONE_1", target_phone: "TEST_PHONE_1", date: api.today,
    amount: 400000, message_id: "wa-restart-pending"
  };
  api.post("registerTransaction", transaction);
  const log = api.tables.get("Transaction_Log");
  const row = log.rows[1];
  row[log.rows[0].indexOf("reconcile_updated_at")] = new Date("2026-11-23T02:00:00Z");

  const recovery = api.post("claimNextPendingTransaction");
  assert.equal(recovery.transaction.status, "PENDING");
  assert.equal(recovery.transaction.reconcile_attempts, 1);
  assert.equal(api.tables.get("Setoran").rows.length, 1);

  api.post("saveDeposit", transaction);
  const recovered = api.post("claimNextTransactionConfirmation", {
    outbound_message_id: "wa-restart-outbound"
  });
  assert.equal(recovered.transaction.status, "SAVED");
  assert.equal(api.tables.get("Setoran").rows.length, 2);
});

test("weekly ranking uses active sales, capped effective days, holidays, and claims once", () => {
  const api = makeApi();
  const period = api.tables.get("Periode");
  period.rows[1][period.rows[0].indexOf("start_date")] = "2026-11-16";
  period.rows[1][period.rows[0].indexOf("end_date")] = "2026-11-30";
  period.rows[1][period.rows[0].indexOf("effective_days")] = 3;
  const settings = makeSheet("Pengaturan", [
    ["Parameter", "Nilai", "Keterangan"],
    ["HOLIDAY_DATES", "2026-11-17", ""]
  ]);
  api.tables.set("Pengaturan", settings);
  api.tables.get("User").rows.push(["TEST_PHONE_4", "TEST_SALES_C", "SALES", "S3", "AKTIF"]);
  api.tables.get("Sales").rows.push(["S3", "TEST_SALES_C", "AKTIF"]);
  const deposits = api.tables.get("Setoran");
  const add = (date, salesId, name, amount) => deposits.rows.push([
    "d-" + deposits.rows.length, date, "P1", salesId, name, amount, "TEST_PHONE_1",
    new Date("2026-11-23T03:00:00Z"), "AKTIF", new Date("2026-11-23T03:00:00Z"), "m-" + deposits.rows.length
  ]);
  add("2026-11-16", "S1", "TEST_SALES_A", 1000000);
  add("2026-11-18", "S1", "TEST_SALES_A", 500000);
  add("2026-11-17", "S1", "TEST_SALES_A", 100000);
  add("2026-11-16", "S3", "TEST_SALES_C", 1500000);
  add("2026-11-19", "S3", "TEST_SALES_C", 500000);
  add("2026-11-16", "S2", "TEST_SALES_B", 9000000);

  const result = api.post("claimWeeklyRanking", {
    date: "2026-11-21", outbound_message_id: "weekly-outbound-id"
  }).report;
  assert.equal(result.effective_days, 3);
  assert.equal(result.outbound_message_id, "weekly-outbound-id");
  assert.equal(result.ranking.length, 2);
  assert.equal(result.ranking[0].sales_id, "S3");
  assert.equal(result.ranking[0].total, 2000000);
  assert.equal(result.ranking[0].achieved_days, 2);
  assert.equal(result.team_target, 3000000);
  assert.equal(result.team_total, 3600000);
  const rankingLog = api.tables.get("Ranking_Log");
  const rankingRow = rankingLog.rows[1];
  rankingRow[rankingLog.rows[0].indexOf("status")] = "GAGAL";
  rankingRow[rankingLog.rows[0].indexOf("updated_at")] = new Date("2026-11-20T00:00:00Z");
  const retry = api.post("claimWeeklyRanking", {
    date: "2026-11-21", outbound_message_id: "different-retry-id"
  }).report;
  assert.equal(retry.outbound_message_id, "weekly-outbound-id");
  api.post("finishRanking", { report_key: result.report_key, success: true });
  assert.equal(api.post("claimWeeklyRanking", { date: "2026-11-21" }).report, null);
});

test("weekly ranking defaults to Saturday 20:00 and schedule is configurable by supervisors", () => {
  const api = makeApi();
  assert.deepEqual(api.post("getWeeklyRankingConfig").config, { enabled: true, weekday: 6, time: "20:00" });
  const changed = api.post("setWeeklyRankingConfig", {
    actor_phone: "TEST_PHONE_3", message_id: "ranking-config-1",
    config: { enabled: false, weekday: 5, time: "19:30" }
  });
  assert.deepEqual(changed.config, { enabled: false, weekday: 5, time: "19:30" });
  assert.deepEqual(api.post("getWeeklyRankingConfig").config, changed.config);
  assert.match(api.post("setWeeklyRankingConfig", {
    actor_phone: "TEST_PHONE_3", message_id: "ranking-config-2",
    config: { enabled: true, weekday: 7, time: "25:00" }
  }).error, /Format ranking/);
});

test("period-end ranking catches up once and includes inactive sales with period deposits", () => {
  const api = makeApi();
  const period = api.tables.get("Periode");
  period.rows[1][period.rows[0].indexOf("start_date")] = "2026-11-16";
  period.rows[1][period.rows[0].indexOf("end_date")] = "2026-11-20";
  period.rows[1][period.rows[0].indexOf("effective_days")] = 3;
  api.tables.set("Pengaturan", makeSheet("Pengaturan", [
    ["Parameter", "Nilai", "Keterangan"], ["HOLIDAY_DATES", "2026-11-17", ""]
  ]));
  const deposits = api.tables.get("Setoran");
  const add = (date, salesId, name, amount) => deposits.rows.push([
    "p-" + deposits.rows.length, date, "P1", salesId, name, amount, "TEST_PHONE_1",
    new Date("2026-11-23T03:00:00Z"), "AKTIF", new Date("2026-11-23T03:00:00Z"), "pm-" + deposits.rows.length
  ]);
  add("2026-11-16", "S1", "TEST_SALES_A", 500000);
  add("2026-11-17", "S1", "TEST_SALES_A", 500000);
  add("2026-11-16", "S2", "TEST_SALES_B", 2000000);
  add("2026-11-17", "S2", "TEST_SALES_B", 100000);

  const result = api.post("claimNextPeriodRanking", { outbound_message_id: "period-outbound-id" }).report;
  assert.equal(result.start_date, "2026-11-16");
  assert.equal(result.end_date, "2026-11-20");
  assert.equal(result.effective_days, 3);
  assert.equal(result.outbound_message_id, "period-outbound-id");
  assert.equal(result.active_sales, 1);
  assert.equal(result.ranked_sales, 2);
  assert.equal(result.ranking[0].sales_id, "S2");
  assert.equal(result.ranking[0].target, 1500000);
  assert.equal(result.ranking[0].achieved_days, 1);
  assert.equal(result.ranking[0].missed_days, 2);
  assert.equal(result.team_target, 3000000);
  assert.equal(result.team_total, 3100000);
  assert.equal(api.post("claimNextPeriodRanking").report, null);
  api.post("finishRanking", { report_key: result.report_key, success: true });
  assert.equal(api.post("claimNextPeriodRanking").report, null);
});

test("idle report and transaction polls do not acquire the script lock", () => {
  const api = makeApi();
  let locks = 0;
  api.context.LockService.getScriptLock = () => {
    locks++;
    return { tryLock: () => false, releaseLock: () => {} };
  };
  api.tables.set("Daily_Report_Log", makeSheet("Daily_Report_Log", [
    ["tanggal", "status", "whatsapp_message_id", "updated_at", "dirty", "claim_signature", "sent_signature"],
    [api.today, "TERKIRIM", "test-message", new Date(), false, "signature", "signature"]
  ]));
  assert.equal(api.post("claimDailyReport", { date: api.today }).report, null);
  assert.equal(api.post("claimNextPendingTransaction").transaction, null);
  assert.equal(locks, 0);
  const busy = api.post("registerTransaction", {
    actor_phone: "TEST_PHONE_1", target_phone: "TEST_PHONE_1",
    date: api.today, amount: 500000, message_id: "test-lock"
  });
  assert.equal(busy.code, "LOCK_BUSY");
  assert.equal(locks, 1);
});
