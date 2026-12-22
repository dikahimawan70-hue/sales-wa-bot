import test from "node:test";
import assert from "node:assert/strict";
import { formatCommandError } from "./errors.js";

test("command failures explain duplicate deposits and the correction command", () => {
  const reply = formatCommandError(new Error("Setoran hari ini sudah ada. Gunakan Edit setoran."));
  assert.match(reply, /sudah tercatat/i);
  assert.match(reply, /Edit setoran/);
});

test("period configuration failures tell supervisors where to check", () => {
  const reply = formatCommandError(new Error("Tanggal 2026-11-24 cocok dengan beberapa baris Periode: 2, 3."));
  assert.match(reply, /tumpang tindih/i);
  assert.match(reply, /tab Periode/i);
});

test("temporary service failures advise a safe retry", () => {
  const reply = formatCommandError(new Error("Layanan data tidak merespons tepat waktu."));
  assert.match(reply, /tidak terhubung/i);
  assert.match(reply, /cek setoran terlebih dahulu/i);
});

test("database configuration failures direct the operator to the spreadsheet setup", () => {
  const reply = formatCommandError(new Error("Database spreadsheet belum dikonfigurasi. Jalankan configureDatabaseSpreadsheet dari editor spreadsheet."));
  assert.match(reply, /konfigurasi spreadsheet/i);
  assert.doesNotMatch(reply, /layanan data sedang lambat/i);
});

test("technical internals and secret-like text never appear in the reply", () => {
  const reply = formatCommandError(new Error("fetch failed with secret=do-not-show at Code.gs:999"));
  assert.doesNotMatch(reply, /do-not-show|Code\.gs|fetch failed/);
  assert.match(reply, /hubungi supervisor/i);
});

test("invalid reminder settings reply with the accepted range and format", () => {
  const reply = formatCommandError(new Error("Pengaturan reminder tidak valid. Interval 1–1440 menit."));
  assert.match(reply, /HH:MM/);
  assert.match(reply, /1–1440/);
});
