import test from "node:test";
import assert from "node:assert/strict";
process.env.GOOGLE_APPS_SCRIPT_URL = "https://script.google.com/macros/s/test/exec";
process.env.GOOGLE_APPS_SCRIPT_SECRET = "test-secret";
const { apiDiagnostic, callApi, validateApiConfiguration } = await import("./api.js");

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

test("API distinguishes server errors, invalid responses and response-body timeouts", async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => { throw new Error("HTML"); } });
    await assert.rejects(callApi("lookupUser", { privateValue: "do-not-log" }), (error) => {
      assert.match(apiDiagnostic(error), /^API_SERVER action=lookupUser HTTP=503 ms=\d+$/);
      assert.doesNotMatch(apiDiagnostic(error), /do-not-log|test-secret/);
      return true;
    });
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => null });
    await assert.rejects(callApi("lookupUser"), (error) => error.code === "API_INVALID_RESPONSE");
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => {
      throw Object.assign(new Error("timeout"), { name: "TimeoutError" });
    } });
    await assert.rejects(callApi("lookupUser"), (error) => error.code === "API_TIMEOUT");
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(apiDiagnostic(new Error("private")), "");
  assert.match(apiDiagnostic({ code: "API_NETWORK", action: "private value" }), /action=unknown/);
});
