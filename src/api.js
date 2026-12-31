const url = process.env.GOOGLE_APPS_SCRIPT_URL;
const secret = process.env.GOOGLE_APPS_SCRIPT_SECRET;

// Only these dispatch actions are read-only. Claim, finish and mutation actions are excluded.
const readActions = new Set([
  "lookupUser", "getActiveSales", "getSalesDirectory", "getMyDeposit", "getPeriodSummary",
  "getTeamSummary", "getTargetInfo", "getPeriod", "getSystemCheck", "getReminderConfig",
  "getReminderConfigHistory", "getWeeklyRankingConfig"
]);
const transientCodes = new Set(["API_TIMEOUT", "API_NETWORK", "API_SERVER", "API_BUSY"]);
const networkCodes = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT",
  "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET", "CERT_HAS_EXPIRED",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE"]);
function networkCode(error) {
  const candidates = [error?.code, error?.cause?.code, ...(Array.isArray(error?.cause?.errors)
    ? error.cause.errors.map(item => item?.code) : [])];
  return candidates.find(code => networkCodes.has(code));
}
let healthObserver = () => {};
let failureObserver = () => {};

export function setApiFailureObserver(observer) {
  failureObserver = typeof observer === "function" ? observer : () => {};
}

export function setApiHealthObserver(observer) {
  healthObserver = typeof observer === "function" ? observer : () => {};
}

export function isReadAction(action) { return readActions.has(action); }

export function validateApiConfiguration(config = { url, secret }) {
  if (!config.url || !config.secret) throw new Error("API Google Sheets belum dikonfigurasi.");
  let endpoint;
  try {
    endpoint = new URL(config.url);
  } catch {
    throw new Error("URL API Google Sheets tidak valid.");
  }
  if (endpoint.protocol !== "https:" || endpoint.hostname !== "script.google.com") {
    throw new Error("URL API Google Sheets tidak valid.");
  }
}

function apiError(message, code, details = {}) {
  const error = new Error(message);
  error.code = code;
  Object.assign(error, details);
  return error;
}

async function requestApi(action, extra) {
  validateApiConfiguration();
  const startedAt = Date.now();
  const failure = (message, code, status) => apiError(message, code, {
    action, status, elapsedMs: Date.now() - startedAt
  });

  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...extra, action, secret }),
      signal: AbortSignal.timeout(30_000)
    });
  } catch (error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") {
      throw failure("Layanan data tidak merespons tepat waktu.", "API_TIMEOUT");
    }
    const failureError = failure("Layanan data tidak dapat dihubungi.", "API_NETWORK");
    failureError.networkCode = networkCode(error);
    throw failureError;
  }

  if (response.status >= 500 || response.status === 408 || response.status === 429) {
    throw failure("Layanan data tidak merespons tepat waktu.", "API_SERVER", response.status);
  }
  let result;
  try {
    result = await response.json();
  } catch (error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") {
      throw failure("Layanan data tidak merespons tepat waktu.", "API_TIMEOUT", response.status);
    }
    const failureError = failure("Layanan data mengirim respons yang tidak valid.", "API_INVALID_RESPONSE", response.status);
    failureError.networkCode = networkCode(error);
    throw failureError;
  }
  if (!response.ok) {
    throw failure(result?.error || "Permintaan data gagal.", "API_REJECTED", response.status);
  }
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw failure("Layanan data mengirim respons yang tidak valid.", "API_INVALID_RESPONSE", response.status);
  }
  if (result.success !== true) {
    const permissionDenied = /tidak memiliki izin untuk mengakses dokumen|do not have permission to access (?:the |the requested )?document|permission denied/i.test(String(result.error || ""));
    if (permissionDenied) throw failure("Akses dokumen Google ditolak. Periksa izin akun Apps Script.", "API_PERMISSION", response.status);
    const busy = result.code === "LOCK_BUSY" || result.error === "Layanan sedang sibuk. Coba kembali.";
    throw failure(result.error || "Permintaan data gagal.", busy ? "API_BUSY" : "API_REJECTED", response.status);
  }
  return result;
}

export async function callApi(action, extra = {}) {
  // A write is sent once even when its outcome is uncertain. Existing transaction
  // reconciliation and claim/finish logic remains responsible for those outcomes.
  const attempts = isReadAction(action) ? 2 : 1;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const result = await requestApi(action, extra);
      if (isReadAction(action)) healthObserver({ action, ok: true });
      return result;
    } catch (error) {
      if (attempt + 1 < attempts && transientCodes.has(error.code)) {
        await new Promise(resolve => setTimeout(resolve, 750));
        continue;
      }
      if (isReadAction(action) && (transientCodes.has(error.code) || error.code === "API_INVALID_RESPONSE" || error.code === "API_PERMISSION"))
        healthObserver({ action, ok: false, code: error.code });
      const diagnostic = apiDiagnostic(error);
      if (diagnostic && error.code !== "API_REJECTED") failureObserver({ action, diagnostic });
      throw error;
    }
  }
}

// Include operational metadata only. Responses and request payloads may contain private data.
export function apiDiagnostic(error) {
  if (!["API_TIMEOUT", "API_NETWORK", "API_INVALID_RESPONSE", "API_SERVER", "API_BUSY", "API_PERMISSION", "API_REJECTED"].includes(error?.code)) return "";
  const action = typeof error.action === "string" && /^[a-zA-Z][a-zA-Z0-9]{0,63}$/.test(error.action) ? error.action : "unknown";
  const status = Number.isInteger(error.status) && error.status >= 100 && error.status <= 599 ? " HTTP=" + error.status : "";
  const elapsed = Number.isFinite(error.elapsedMs) && error.elapsedMs >= 0 ? " ms=" + Math.round(error.elapsedMs) : "";
  const network = networkCodes.has(error.networkCode) ? " network=" + error.networkCode : "";
  return error.code + " action=" + action + status + elapsed + network;
}
