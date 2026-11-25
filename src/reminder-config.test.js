import test from "node:test";
import assert from "node:assert/strict";
import { reminderDefaults, reminderPreviewTimes, validateReminderConfig } from "./reminder-config.js";

test("reminder defaults keep the existing environment schedule", () => {
  assert.deepEqual(reminderDefaults({ REMINDER_START: "18:00", REMINDER_END: "22:00", REMINDER_INTERVAL_MINUTES: "60" }), {
    enabled: true, start: "18:00", end: "22:00", interval_minutes: 60
  });
});

test("reminder preview includes only scheduled times in the configured window", () => {
  assert.deepEqual(reminderPreviewTimes({ enabled: true, start: "17:30", end: "20:00", interval_minutes: 60 }), [
    "17:30", "18:30", "19:30"
  ]);
});

test("reminder config rejects invalid time ranges and intervals", () => {
  assert.throws(() => validateReminderConfig({ enabled: true, start: "22:00", end: "18:00", interval_minutes: 60 }), /tidak valid/);
  assert.throws(() => validateReminderConfig({ enabled: true, start: "18:00", end: "22:00", interval_minutes: 0 }), /tidak valid/);
  assert.throws(() => validateReminderConfig({ enabled: "ON", start: "18:00", end: "22:00", interval_minutes: 60 }), /tidak valid/);
});

test("reminder config normalizes common spreadsheet time formats", () => {
  assert.deepEqual(validateReminderConfig({
    enabled: true, start: "8:00:00", end: "9:30:00", interval_minutes: 30
  }), { enabled: true, start: "08:00", end: "09:30", interval_minutes: 30 });
});
