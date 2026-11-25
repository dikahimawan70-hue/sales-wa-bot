
import "dotenv/config";

async function testApi() {
  const url = process.env.GOOGLE_APPS_SCRIPT_URL;
  const secret = process.env.GOOGLE_APPS_SCRIPT_SECRET;

  if (!url || !secret) {
    throw new Error("URL atau API Secret belum diatur di .env");
  }

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "getPeriod", secret }),
      signal: AbortSignal.timeout(10000)
    });
    const result = await response.json();
    if (!response.ok || result.success !== true) {
      console.error("API ERROR:", result.error || "HTTP " + response.status);
      return;
    }
    console.log("API Apps Script terhubung.");
  } catch (error) {
    console.error(
      "API ERROR:",
      error.message
    );
  }
}

testApi();
