import test from "node:test";
import assert from "node:assert/strict";
import { canRunInChat, isCommandChat, isPrivateWhatsAppChat } from "./message-routing.js";

const group = "120363000000000000@g.us";
const supervisor = "6281234567890@s.whatsapp.net";

test("only the configured group and direct WhatsApp chats are command sources", () => {
  assert.equal(isCommandChat(group, group), true);
  assert.equal(isCommandChat(supervisor, group), true);
  assert.equal(isCommandChat("status@broadcast", group), false);
  assert.equal(isCommandChat("120363999999999999@g.us", group), false);
  assert.equal(isPrivateWhatsAppChat("12345@lid"), true);
});

test("direct chats are restricted to supervisors while the configured group remains unchanged", () => {
  assert.equal(canRunInChat(supervisor, group, "SUPERVISOR"), true);
  assert.equal(canRunInChat(supervisor, group, "SALES"), false);
  assert.equal(canRunInChat(supervisor, group, null), false);
  assert.equal(canRunInChat(group, group, "SALES"), true);
});
