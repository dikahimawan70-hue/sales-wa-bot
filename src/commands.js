const amountPattern = /^(?:rp\s*)?(\d+(?:[.,]\d+)*)(?:\s*(juta|jt|ribu|rb))?$/i;

export function parseAmount(value) {
  const match = String(value || "").trim().match(amountPattern);
  if (!match) return null;

  const [, rawNumber, rawUnit] = match;
  const unit = rawUnit?.toLowerCase();
  let number;

  if (unit) {
    if ((rawNumber.match(/[.,]/g) || []).length > 1 || /[.,]\d{4,}$/.test(rawNumber)) return null;
    number = Number(rawNumber.replace(",", "."));
  } else if (rawNumber.includes(".") && rawNumber.includes(",")) {
    return null;
  } else if (/^\d+(?:[.,]\d{3})+$/.test(rawNumber)) {
    number = Number(rawNumber.replace(/[.,]/g, ""));
  } else if (/^\d+$/.test(rawNumber)) {
    number = Number(rawNumber);
  } else {
    return null;
  }

  const multiplier = unit === "juta" || unit === "jt" ? 1_000_000 :
    unit === "ribu" || unit === "rb" ? 1_000 : 1;
  const amount = number * multiplier;
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

export function splitTrailingAmount(value) {
  const match = String(value || "").trim().match(/^(?:(.*?)\s+)?((?:rp\s*)?\d+(?:[.,]\d+)*(?:\s*(?:juta|jt|ribu|rb))?)$/i);
  if (!match || parseAmount(match[2]) === null) return null;
  return { label: (match[1] || "").trim(), amount: parseAmount(match[2]) };
}

export function parseDateInput(value) {
  const match = String(value || "").match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (!match) return null;
  const [, day, month, year] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (date.getUTCFullYear() !== Number(year) || date.getUTCMonth() !== Number(month) - 1 || date.getUTCDate() !== Number(day)) return null;
  return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

export function isKnownCommand(text) {
  return /^(?:jadwal\s+piket\b|ubah\s+giliran\s+piket\b|stop\s+pengingat\b|tidak\s+hadir\b|hadir\b|pilih\s+piket\b|konfirmasi\s+piket\b|\/?help|cek\s+sistem\b|ranking\s+mingguan\b|preview\s+reminder\b|riwayat\s+reminder\b|reminder\b|setoran\b|edit\s+setoran\b|total\s+setoran\b|rekap\b|target\b|setting\b|periode\b|aktifkan\s+sales\b|nonaktifkan\s+sales\b)/i.test(String(text || "").trim());
}

export function todayJakarta(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function formatRupiah(amount) {
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    maximumFractionDigits: 0
  }).format(Number(amount || 0));
}
