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

function apiError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export async function callApi(action, extra = {}) {
  validateApiConfiguration();

  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...extra, action, secret }),
      signal: AbortSignal.timeout(10_000)
    });
  } catch (error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") {
      throw apiError("Layanan data tidak merespons tepat waktu.", "API_TIMEOUT");
    }
    throw apiError("Layanan data tidak dapat dihubungi.", "API_NETWORK");
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw apiError("Layanan data mengirim respons yang tidak valid.", "API_INVALID_RESPONSE");
  }
  if (!response.ok) {
    throw apiError(result.error || "Permintaan data gagal.", response.status >= 500 ? "API_SERVER" : "API_REJECTED");
  }
  if (result.success !== true) {
    throw apiError(result.error || "Permintaan data gagal.", "API_REJECTED");
  }
  return result;
}