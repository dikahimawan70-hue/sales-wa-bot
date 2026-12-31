import test from "node:test";
import assert from "node:assert/strict";
process.env.GOOGLE_APPS_SCRIPT_URL = "https://script.google.com/macros/s/test/exec";
process.env.GOOGLE_APPS_SCRIPT_SECRET = "test-secret";
const { apiDiagnostic, callApi, isReadAction, setApiFailureObserver, setApiHealthObserver, validateApiConfiguration } = await import("./api.js");

test("network diagnostics expose only safe codes and action metadata", async () => {
  const originalFetch = globalThis.fetch;
  const events = [];
  setApiFailureObserver(event => events.push(event));
  try {
    globalThis.fetch = async () => { throw Object.assign(new Error("private URL"), {
      cause: { code: "ECONNRESET" }
    }); };
    await assert.rejects(callApi("saveDeposit", { privateValue: "sensitive" }), error => {
      assert.match(apiDiagnostic(error), /^API_NETWORK action=saveDeposit ms=\d+ network=ECONNRESET$/);
      assert.doesNotMatch(apiDiagnostic(error), /private|sensitive|test-secret/);
      return true;
    });
    assert.equal(events.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
    setApiFailureObserver(null);
  }
});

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

test("only safe reads retry transient failures; financial and claim actions run once", async () => {
  const originalFetch = globalThis.fetch;
  const events = [];
  setApiHealthObserver(event => events.push(event));
  try {
    let calls = 0;
    globalThis.fetch = async () => {
      if (++calls === 1) throw Object.assign(new Error("timeout"), { name: "TimeoutError" });
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    };
    await callApi("getPeriodSummary");
    assert.equal(calls, 2);
    assert.deepEqual(events, [{ action: "getPeriodSummary", ok: true }]);
    for (const action of ["saveDeposit", "registerTransaction", "editDeposit", "getTransactionStatus",
      "claimDailyReport", "claimNextTransactionConfirmation", "finishDailyReport", "tickDuty", "setDailyTarget"]) {
      assert.equal(isReadAction(action), false, action);
      calls = 0;
      await assert.rejects(callApi(action), error => error.code === "API_TIMEOUT");
      assert.equal(calls, 1, action);
    }
    assert.equal(events.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
    setApiHealthObserver(null);
  }
});

test("permanent business rejection is never retried", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = async () => { calls++; return { ok: true, status: 200,
      json: async () => ({ success: false, error: "Akses tidak diizinkan" }) }; };
    await assert.rejects(callApi("getTeamSummary"), error => error.code === "API_REJECTED");
    assert.equal(calls, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test("Google document permission failures are identifiable without retrying or exposing details", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = async () => { calls++; return { ok: true, status: 200,
      json: async () => ({ success: false, error: "Anda tidak memiliki izin untuk mengakses dokumen yang diminta." }) }; };
    await assert.rejects(callApi("getReminderCandidates"), error => {
      assert.equal(error.code, "API_PERMISSION");
      assert.match(apiDiagnostic(error), /^API_PERMISSION action=getReminderCandidates HTTP=200 ms=\d+$/);
      return true;
    });
    assert.equal(calls, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test("lock contention is temporary but does not retry claims or writes", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = async () => {
      calls++;
      return { ok: true, status: 200, json: async () => ({
        success: false, code: "LOCK_BUSY", error: "Layanan sedang sibuk. Coba kembali."
      }) };
    };
    await assert.rejects(callApi("claimDailyReport"), error => {
      assert.equal(error.code, "API_BUSY");
      assert.match(apiDiagnostic(error), /^API_BUSY action=claimDailyReport HTTP=200 ms=\d+$/);
      return true;
    });
    assert.equal(calls, 1);
  } finally { globalThis.fetch = originalFetch; }
});
