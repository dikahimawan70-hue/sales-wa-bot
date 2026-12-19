import test from "node:test";
import assert from "node:assert/strict";
import { isKnownCommand, parseAmount, parseDateInput, splitTrailingAmount } from "./commands.js";

test("parses supported rupiah formats and rejects ambiguous values", () => {
  for (const [input, expected] of [
    ["500000", 500000], ["500.000", 500000], ["Rp500.000", 500000],
    ["500rb", 500000], ["1 juta", 1000000], ["1,5 juta", 1500000]
  ]) assert.equal(parseAmount(input), expected, input);
  for (const input of ["-500", "1,5", "5abc", "1.23.456", "1.234,567", "0", "1,2345 juta"]) {
    assert.equal(parseAmount(input), null, input);
  }
});

test("splits supervisor names from spaced amounts", () => {
  assert.deepEqual(splitTrailingAmount("TEST SALES A 1 juta"), { label: "TEST SALES A", amount: 1000000 });
  assert.deepEqual(splitTrailingAmount("500 rb"), { label: "", amount: 500000 });
  assert.equal(splitTrailingAmount("Budi 1,5"), null);
});

test("accepts only real supervisor calendar dates", () => {
  assert.equal(parseDateInput("15-11-2026"), "2026-11-15");
  assert.equal(parseDateInput("31-02-2026"), null);
  assert.equal(parseDateInput("1-13-2026"), null);
});

test("only known command families trigger a user lookup", () => {
  assert.equal(isKnownCommand("Setoran 500rb"), true);
  assert.equal(isKnownCommand("Cek sistem"), true);
  assert.equal(isKnownCommand("Preview reminder"), true);
  assert.equal(isKnownCommand("Riwayat reminder"), true);
  assert.equal(isKnownCommand("Setting reminder ON 18:00 22:00 60"), true);
  assert.equal(isKnownCommand("halo semua"), false);
});

test("supervisor command families reach the handler", () => {
  for (const command of ["Jadwal piket", "Ubah giliran piket", "Stop pengingat",
    "Pilih piket 1", "Konfirmasi piket", "Ranking mingguan", "Cek sistem",
    "Rekap tim", "Periode", "Total setoran hari ini", "Setting target 500000",
    "Aktifkan sales TEST", "Nonaktifkan sales TEST"]) {
    assert.equal(isKnownCommand(command), true, command);
  }
});
