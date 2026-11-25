import test from "node:test";
import assert from "node:assert/strict";
import { validateApiConfiguration } from "./api.js";

test("Apps Script API configuration requires a secret and secure Google endpoint", () => {
  assert.doesNotThrow(() => validateApiConfiguration({
    url: "https://script.google.com/macros/s/deployment-id/exec",
    secret: "configured-secret"
  }));
  assert.throws(() => validateApiConfiguration({ url: "", secret: "configured-secret" }), /belum dikonfigurasi/);
  assert.throws(() => validateApiConfiguration({ url: "http://script.google.com/macros/s/id/exec", secret: "x" }), /tidak valid/);
  assert.throws(() => validateApiConfiguration({ url: "https://example.com/api", secret: "x" }), /tidak valid/);
});
