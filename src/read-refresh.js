// Cool down background configuration reads after failures. This never retries writes.
export function createReadRefreshCooldown(now = Date.now) {
  const failures = new Map();
  return {
    allowed(name) { return !failures.has(name) || now() >= failures.get(name).nextAt; },
    failed(name) {
      const count = (failures.get(name)?.count || 0) + 1;
      const delay = Math.min(60_000 * 2 ** Math.min(count - 1, 4), 15 * 60_000);
      failures.set(name, { count, nextAt: now() + delay });
    },
    succeeded(name) { failures.delete(name); }
  };
}
