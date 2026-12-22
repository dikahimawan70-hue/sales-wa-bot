const url = process.env.GOOGLE_APPS_SCRIPT_URL;
const secret = process.env.GOOGLE_APPS_SCRIPT_SECRET;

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

export async function callApi(action, extra = {}) {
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
    throw failure("Layanan data tidak dapat dihubungi.", "API_NETWORK");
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
    throw failure("Layanan data mengirim respons yang tidak valid.", "API_INVALID_RESPONSE", response.status);
  }
  if (!response.ok) {
    throw failure(result?.error || "Permintaan data gagal.", "API_REJECTED", response.status);
  }
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw failure("Layanan data mengirim respons yang tidak valid.", "API_INVALID_RESPONSE", response.status);
  }
  if (result.success !== true) {
    throw failure(result.error || "Permintaan data gagal.", "API_REJECTED", response.status);
  }
  return result;
}

// Include operational metadata only. Responses and request payloads may contain private data.
export function apiDiagnostic(error) {
  if (!["API_TIMEOUT", "API_NETWORK", "API_INVALID_RESPONSE", "API_SERVER", "API_REJECTED"].includes(error?.code)) return "";
  const action = typeof error.action === "string" && /^[a-zA-Z][a-zA-Z0-9]{0,63}$/.test(error.action) ? error.action : "unknown";
  const status = Number.isInteger(error.status) && error.status >= 100 && error.status <= 599 ? " HTTP=" + error.status : "";
  const elapsed = Number.isFinite(error.elapsedMs) && error.elapsedMs >= 0 ? " ms=" + Math.round(error.elapsedMs) : "";
  return error.code + " action=" + action + status + elapsed;
}
