// Controls eligibility of existing scheduled polls only. Does not issue or retry API calls.
export function createScheduledPollDelay({ now = Date.now, transition = () => {} } = {}) {
  const states = new Map();
  const temporary = new Set(['API_TIMEOUT', 'API_NETWORK', 'API_SERVER', 'API_INVALID_RESPONSE', 'API_BUSY', 'API_PERMISSION']);
  function allowed(name) { return (states.get(name)?.nextAt || 0) <= now(); }
  function success(name) {
    const old = states.get(name);
    const lastSuccessAt = now();
    states.set(name, { lastSuccessAt, recoveredAt: old?.failure ? lastSuccessAt : old?.recoveredAt });
    if (old?.failure) transition({ name, type: 'RECOVERY', lastSuccessAt });
  }
  function failure(name, error) {
    if (!temporary.has(error?.code)) return;
    const old = states.get(name) || {};
    const count = (old.count || 0) + 1;
    const delay = error.code === 'API_PERMISSION'
      ? Math.min(900_000 * 2 ** Math.min(count - 1, 2), 3_600_000)
      : Math.min(60_000 * 2 ** Math.min(count - 1, 4), 900_000);
    states.set(name, { ...old, count, failure: error.code, failedAt: now(), nextAt: now() + delay });
    if (!old.failure) transition({ name, type: 'ERROR', code: error.code, lastSuccessAt: old.lastSuccessAt });
  }
  function snapshot() { return [...states].map(([action, state]) => ({ action, ...state })); }
  function restore(entries) {
    for (const entry of entries) {
      const name = /^poll:([a-zA-Z][a-zA-Z0-9]{0,63})$/.exec(entry.source || '')?.[1];
      const at = Date.parse(entry.timestamp);
      if (!name || entry.category !== 'GOOGLE_SHEETS' || !Number.isFinite(at)) continue;
      if (entry.type === 'ERROR') {
        const code = /^(API_[A-Z_]+)/.exec(entry.message || '')?.[1];
        if (!temporary.has(code)) continue;
        const last = Date.parse(/lastSuccessAt=(\S+)/.exec(entry.message || '')?.[1]);
        states.set(name, { failure: code, failedAt: at, nextAt: at + (code === 'API_PERMISSION' ? 900_000 : 60_000), count: 1,
          lastSuccessAt: Number.isFinite(last) ? last : undefined });
      } else if (entry.type === 'RECOVERY') {
        states.set(name, { lastSuccessAt: at, recoveredAt: at });
      }
    }
  }
  return { allowed, success, failure, snapshot, restore };
}
