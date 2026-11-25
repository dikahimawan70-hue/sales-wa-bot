
import "dotenv/config";

const url = process.env.GOOGLE_APPS_SCRIPT_URL;
const secret = process.env.GOOGLE_APPS_SCRIPT_SECRET;

// Ganti dengan nomor yang terdaftar di sheet Sales
const phone = process.env.TEST_USER_PHONE;

async function testUser() {
  if (!url || !secret || !phone) {
    throw new Error("Atur GOOGLE_APPS_SCRIPT_URL, GOOGLE_APPS_SCRIPT_SECRET, dan TEST_USER_PHONE.");
  }

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        action: "lookupUser",
        nomor_wa: phone,
        secret
      }),
      signal: AbortSignal.timeout(10000)
    });

    const result = await response.json();
    if (!response.ok || result.success !== true) throw new Error("API tidak merespons dengan sukses.");

    console.log(result.user ? "API terhubung; user uji aktif." : "API terhubung; user uji tidak ditemukan.");

  } catch (error) {
    console.error("USER API ERROR:", error.message);
  }
}

testUser();
