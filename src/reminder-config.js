export function validateReminderConfig(config) {
  const normalizeClock = (clock) => {
    const text = String(clock || "").trim();
    const match = text.match(/^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/);
    return match ? String(Number(match[1])).padStart(2, "0") + ":" + match[2] : text;
  };
  const value = {
    enabled: config?.enabled,
    start: normalizeClock(config?.start),
    end: normalizeClock(config?.end),
    interval_minutes: Number(config?.interval_minutes)
  };
  const toMinutes = (clock) => {
    const match = clock.match(/^([01]\d|2[0-3]):([0-5]\d)$/);
    return match ? Number(match[1]) * 60 + Number(match[2]) : -1;
  };
  const start = toMinutes(value.start);
  const end = toMinutes(value.end);
  if (typeof value.enabled !== "boolean" || start < 0 || end < start ||
      !Number.isInteger(value.interval_minutes) || value.interval_minutes < 1 || value.interval_minutes > 1440) {
    throw new Error("Pengaturan reminder tidak valid. Gunakan ON/OFF, jam HH:MM berurutan, dan interval 1–1440 menit.");
  }
  return value;
}

export function reminderPreviewTimes(config) {
  const value = validateReminderConfig(config);
  const start = value.start.split(":").map(Number);
  const end = value.end.split(":").map(Number);
  const startMinute = start[0] * 60 + start[1];
  const endMinute = end[0] * 60 + end[1];
  const times = [];
  for (let minute = startMinute; minute <= endMinute; minute += value.interval_minutes) {
    times.push(String(Math.floor(minute / 60)).padStart(2, "0") + ":" + String(minute % 60).padStart(2, "0"));
  }
  return times;
}

export function reminderDefaults(env = process.env) {
  return validateReminderConfig({
    enabled: true,
    start: env.REMINDER_START || "18:00",
    end: env.REMINDER_END || "22:00",
    interval_minutes: Number(env.REMINDER_INTERVAL_MINUTES || 60)
  });
}
