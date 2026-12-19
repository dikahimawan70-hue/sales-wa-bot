export const roster = ["Satria", "Masruri", "Marlinto", "Yayan"];
export function dutyDate(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {timeZone:"Asia/Jakarta", year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", hourCycle:"h23"}).formatToParts(now).map(x=>[x.type,x.value]));
  return {date:p.year+"-"+p.month+"-"+p.day, time:p.hour+":"+p.minute};
}
export function dutySlot(time) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  const m=Number(time.slice(0,2))*60+Number(time.slice(3));
  if(m<855 || m>1020) return null;
  return 855+Math.floor((m-855)/15)*15;
}
