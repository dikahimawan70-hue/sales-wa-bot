export function reconnectDelay(attempt, random = Math.random) {
  const base = Math.min(3000 * 2 ** Math.min(Math.max(0, attempt), 7), 300_000);
  return Math.min(300_000, Math.round(base * (1 + 0.2 * random())));
}

export function requiresPairing(statusCode, loggedOutCode) {
  return statusCode === loggedOutCode;
}
