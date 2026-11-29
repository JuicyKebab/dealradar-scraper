// Di (parfumerie/drogist, AS Watson) scraper — /nl/limited-deal.html via de
// Brightdata proxy (Cloudflare/bot-wall). Promo's = .product-item met echte
// was/nu-prijs (.product-brand + .product-label + .price-value + .price-old-value).
import { parse as parseHtml } from "node-html-parser";
import { ProxyAgent, fetch as undiciFetch } from "undici";
import { kvWrite } from "../lib/kvCache.js";

const PROMO_URL = "https://www.di.be/nl/limited-deal.html";

const BD_HOST = process.env.BRIGHTDATA_HOST, BD_USER = process.env.BRIGHTDATA_USER, BD_PASS = process.env.BRIGHTDATA_PASS;
const proxyUrl = (BD_HOST && BD_USER && BD_PASS)
  ? `http://${BD_USER}:${BD_PASS}@${BD_HOST.includes(":") ? BD_HOST : BD_HOST + ":22225"}`
  : null;
const proxyDispatcher = proxyUrl ? new ProxyAgent({ uri: proxyUrl, requestTls: { rejectUnauthorized: false }, proxyTls: { rejectUnauthorized: false } }) : null;

const _DAYS = ["zo", "ma", "di", "wo", "do", "vr", "za"];
const _MONTHS = ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"];
function dutchDate(daysFromNow = 7) {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  return `${_DAYS[d.getDay()]} ${d.getDate()} ${_MONTHS[d.getMonth()]}`;
}
function slugify(str) {
  return str.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

export async function scrapeDi() {
  if (!proxyDispatcher) throw new Error("Di vereist de Brightdata proxy (BRIGHTDATA_* ontbreekt)");
  const r = await undiciFetch(PROMO_URL, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
      "Accept-Language": "nl-BE,nl;q=0.9",
    },
    dispatcher: proxyDispatcher,
    redirect: "follow",
    signal: AbortSignal.timeout(40_000),
  });
  if (!r.ok) throw new Error(`Fetch failed: ${r.status}`);
  const root = parseHtml(await r.text());

  const items = root.querySelectorAll(".product-item");
  if (!items.length) throw new Error(".product-item niet gevonden — paginastructuur mogelijk gewijzigd");

  const validUntil = dutchDate(7);
  const seen = new Set();
  const deals = [];
  for (const it of items) {
    // Enkel items met een prijs (de rest zijn nav/aanbevolen tegels).
    const prices = [...it.text.matchAll(/€\s?(\d+)[.,](\d{2})/g)].map(m => parseFloat(`${m[1]}.${m[2]}`));
    if (!prices.length) continue;
    const brand = (it.querySelector(".product-brand")?.text || "").replace(/\s+/g, " ").trim();
    const label = (it.querySelector(".product-label")?.text || "").replace(/\s+/g, " ").trim();
    const item = [brand, label].filter(Boolean).join(" ").trim();
    if (!item || item.length < 2) continue;

    const newPrice = Math.min(...prices);
    const maxP = Math.max(...prices);
    const originalPrice = maxP > newPrice ? maxP : 0;
    const savings = originalPrice > 0 ? Math.round((originalPrice - newPrice) / originalPrice * 100) : 0;

    const id = `di-${slugify(item)}`;
    if (seen.has(id)) continue;
    seen.add(id);

    const imgRaw = it.querySelector("img")?.getAttribute("src") || it.querySelector("img")?.getAttribute("data-src") || "";
    const image = imgRaw ? (imgRaw.startsWith("http") ? imgRaw : `https://www.di.be${imgRaw.startsWith("/") ? "" : "/"}${imgRaw}`) : null;

    deals.push({
      id,
      store: "Di",
      storeColor: "#d6006e",
      storeLogo: "DI",
      item,
      deal: savings > 0 ? `-${savings}%` : "Promo",
      category: "Overig", // app re-categoriseert op itemnaam (-> Verzorging)
      originalPrice,
      newPrice,
      savings,
      validUntil,
      hot: savings >= 30,
      image,
    });
  }

  if (deals.length === 0) throw new Error("Geen Di deals geparsed");
  await kvWrite("di", deals);
  console.log(`[Di] ${deals.length} deals opgeslagen (uit ${items.length} items)`);
  return { total: deals.length };
}
