import { callApi } from "./api.js";

export async function findActiveUser(phone) {
  const result = await callApi("lookupUser", { nomor_wa: phone });
  return result.user;
}
