import test from "node:test";
import assert from "node:assert/strict";
process.env.GOOGLE_APPS_SCRIPT_URL = "https://script.google.com/macros/s/test/exec";
process.env.GOOGLE_APPS_SCRIPT_SECRET = "test-secret";
const { callApi, validateApiConfiguration } = await import("./api.js");

test("Apps Script API configuration requires a secret and secure Google endpoint", () => {
  assert.doesNotThrow(() => validateApiConfiguration({
    url: "https://script.google.com/macros/s/deployment-id/exec",
    secret: "configured-secret"
  }));
  assert.throws(() => validateApiConfiguration({ url: "", secret: "configured-secret" }), /belum dikonfigurasi/);
  assert.throws(() => validateApiConfiguration({ url: "http://script.google.com/macros/s/id/exec", secret: "x" }), /tidak valid/);
  assert.throws(() => validateApiConfiguration({ url: "https://example.com/api", secret: "x" }), /tidak valid/);
});

test("API classifies uncertain transport failures for transaction reconciliation", async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => { throw Object.assign(new Error("timeout"), { name: "TimeoutError" }); };
    await assert.rejects(callApi("saveDeposit"), (error) => error.code === "API_TIMEOUT");

    globalThis.fetch = async () => ({ ok: true, json: async () => ({ success: false, error: "business rejection" }) });
    await assert.rejects(callApi("saveDeposit"), (error) => error.code === "API_REJECTED");

    globalThis.fetch = async () => ({ ok: true, json: async () => { throw new Error("invalid"); } });
    await assert.rejects(callApi("saveDeposit"), (error) => error.code === "API_INVALID_RESPONSE");
  } finally {
    globalThis.fetch = originalFetch;
  }
});