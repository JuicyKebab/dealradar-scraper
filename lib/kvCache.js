// Cloudflare KV-schrijver voor de Railway-scrapers (Supabase->Cloudflare-cutover).
// Railway draait los van Cloudflare Workers en kan dus niet aan de KV-binding -
// schrijft in plaats daarvan via Cloudflare's REST API met een scoped API-token.
//
// Vereist env var CF_API_TOKEN (Workers KV Storage: Edit scope). Account- en
// namespace-id zijn niet geheim (zie wrangler.jsonc van de app) en staan hieronder vast.
//
// Best-effort: een mislukte KV-write gooit nooit, zodat de scrape niet faalt op een
// KV-hapering. De site leest KV-primair, dus deze write is wat de deals live zet.

const CF_ACCOUNT_ID = "043fdc7bd6f831b95ef3663293e3c868";
const CF_KV_NAMESPACE_ID = "2ccfce20ab3747fba9ff2333a041addf";
const CF_API_TOKEN = process.env.CF_API_TOKEN;

let _warnedNoToken = false;

export async function kvRead(key) {
  if (!CF_API_TOKEN) return null;
  try {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/storage/kv/namespaces/${CF_KV_NAMESPACE_ID}/values/${encodeURIComponent(key)}`,
      { headers: { Authorization: `Bearer ${CF_API_TOKEN}` } }
    );
    if (!res.ok) return null; // 404 = key bestaat niet
    const txt = await res.text();
    try { return JSON.parse(txt); } catch { return null; } // { data, updated_at }
  } catch (err) {
    console.error(`[kvCache] read(${key}) error:`, err);
    return null;
  }
}

export async function kvWrite(key, data) {
  if (!CF_API_TOKEN) {
    // Luid (1x per proces): zonder token rot KV stil weg -> stale KV. Dit
    // gebeurde ~5 nov 2026 ongemerkt: alle Railway-keys bevroren weken.
    if (!_warnedNoToken) { console.error("[kvCache] CF_API_TOKEN ontbreekt -> KV-writes worden overgeslagen; KV raakt stale"); _warnedNoToken = true; }
    return false;
  }
  try {
    const body = JSON.stringify({ data, updated_at: new Date().toISOString() });
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/storage/kv/namespaces/${CF_KV_NAMESPACE_ID}/values/${encodeURIComponent(key)}`,
      {
        method: "PUT",
        headers: { Authorization: `Bearer ${CF_API_TOKEN}`, "Content-Type": "text/plain" },
        body,
      }
    );
    if (!res.ok) {
      console.error(`[kvCache] write(${key}) failed: ${res.status} ${await res.text()}`);
      return false;
    }
    return true;
  } catch (err) {
    console.error(`[kvCache] write(${key}) error:`, err);
    return false;
  }
}
