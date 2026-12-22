// Track transport failures by operation. A successful different operation cannot clear a failure.
export function createApiHealthTracker(onTransition = () => {}) {
  const states = new Map();
  const validAction = action => typeof action === "string" && /^[a-zA-Z][a-zA-Z0-9]{0,63}$/.test(action);
  function observe({ action, ok, code }, timestamp = new Date().toISOString()) {
    if (!validAction(action)) return;
    const previous = states.get(action) || {};
    if (ok) {
      states.set(action, { lastSuccessAt: timestamp,
        recoveredAt: previous.failure ? timestamp : previous.recoveredAt });
      if (previous.failure) onTransition({ action, type: "RECOVERY", timestamp });
    } else {
      states.set(action, { ...previous, failure: code || "API_UNKNOWN", failedAt: timestamp });
      if (!previous.failure || previous.failure !== code)
        onTransition({ action, type: "ERROR", code: code || "API_UNKNOWN", timestamp, lastSuccessAt: previous.lastSuccessAt });
    }
  }
  function restore(entries) {
    for (const entry of entries) {
      const action = /^api:([a-zA-Z][a-zA-Z0-9]{0,63})$/.exec(entry.source || "")?.[1];
      if (!action || entry.category !== "GOOGLE_SHEETS") continue;
      const previous = states.get(action) || {};
      if (entry.type === "ERROR") {
        const code = /^(API_[A-Z_]+)/.exec(entry.message || "")?.[1] || "API_UNKNOWN";
        const lastSuccessAt = /lastSuccessAt=(\S+)/.exec(entry.message || "")?.[1] || previous.lastSuccessAt;
        states.set(action, { ...previous, failure: code, failedAt: entry.timestamp, lastSuccessAt });
      }
      if (entry.type === "RECOVERY") states.set(action, { lastSuccessAt: entry.timestamp, recoveredAt: entry.timestamp });
    }
  }
  function snapshot() {
    return [...states].map(([action, state]) => ({ action, ...state }));
  }
  return { observe, restore, snapshot };
}
