// Di (parfumerie/drogist, AS Watson/Spartacus-SPA) scraper — via de Brightdata
// Scraping Browser (echte browser rendert de SPA; de goedkope HTML-route gaf maar
// de 5 limited-deals omdat de volledige promo-catalogus client-side laadt).
// Navigeert de promo-route, scrollt voor lazy-load, extraheert .product-item
// (.product-brand + .product-label + .price-value/.price-old-value).
import { chromium } from "playwright";
import { kvWrite } from "../lib/kvCache.js";

const CANDIDATE_URLS = [
  "https://www.di.be/nl/promotions",
  "https://www.di.be/nl/limited-deal.html",
  "https://www.di.be/nl/aanbiedingen",
];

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

// Draait in de browser: alle .product-item met merk/label/prijzen.
function _extract() {
  const out = [];
  for (const it of document.querySelectorAll(".product-item")) {
    const txt = it.textContent.replace(/\s+/g, " ").trim();
    const prices = [...txt.matchAll(/€\s?(\d+)[.,](\d{2})/g)].map(m => parseFloat(`${m[1]}.${m[2]}`));
    if (!prices.length) continue;
    const brand = (it.querySelector(".product-brand")?.textContent || "").replace(/\s+/g, " ").trim();
    const label = (it.querySelector(".product-label")?.textContent || "").replace(/\s+/g, " ").trim();
    const name = [brand, label].filter(Boolean).join(" ").trim();
    if (!name || name.length < 2) continue;
    const img = it.querySelector("img");
    out.push({ name, prices, image: img?.src || img?.getAttribute("data-src") || "", href: it.querySelector("a")?.href || "" });
  }
  return out;
}

export async function scrapeDi({ diagnose = false } = {}) {
  const sbUser = process.env.BRIGHTDATA_SB_USER, sbPass = process.env.BRIGHTDATA_SB_PASS;
  if (!sbUser || !sbPass) throw new Error("Missing BRIGHTDATA_SB_USER / BRIGHTDATA_SB_PASS");
  const endpointURL = `wss://${sbUser}:${sbPass}@brd.superproxy.io:9222`;

  let browser, ctx, page;
  const occSeen = [];
  try {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try { browser = await chromium.connectOverCDP(endpointURL, { timeout: 120_000 }); break; }
      catch (e) { console.error(`[di] CDP-connect poging ${attempt}/3: ${e.message}`); if (attempt === 3) throw e; await new Promise(r => setTimeout(r, 5000 * attempt)); }
    }
    ctx = await browser.newContext();
    page = await ctx.newPage();

    // occ product-responses intercepteren (de SPA haalt promo's via de occ-API die
    // de residential-proxy blokkeert, maar de echte browser wél bereikt).
    page.on("response", async (res) => {
      const u = res.url();
      if (!/\/products\/|\/search|promotion|occ|\/dib\//i.test(u)) return;
      try {
        const j = await res.json();
        const arr = j?.products || j?.results || j?.items;
        if (Array.isArray(arr) && arr.length) occSeen.push({ url: u.slice(0, 120), n: arr.length });
      } catch { /* geen json */ }
    });

    let best = { url: null, items: [] };
    for (const url of CANDIDATE_URLS) {
      try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90_000 });
        await page.waitForSelector(".product-item", { timeout: 20_000 }).catch(() => null);
        // lazy-load: een paar keer scrollen
        for (let i = 0; i < 6; i++) { await page.evaluate(() => window.scrollBy(0, document.body.scrollHeight)); await page.waitForTimeout(1200); }
        const items = await page.evaluate(_extract);
        console.log(`[di] ${url} -> ${items.length} product-items met prijs`);
        if (items.length > best.items.length) best = { url, items };
      } catch (e) { console.error(`[di] ${url} faalde: ${e.message}`); }
    }

    if (diagnose) {
      await browser?.close().catch(() => {});
      return { diagnose: true, best: best.url, itemCount: best.items.length, occResponses: occSeen.slice(0, 20), sample: best.items.slice(0, 3) };
    }

    const validUntil = dutchDate(7);
    const seen = new Set();
    const deals = [];
    for (const p of best.items) {
      const id = `di-${slugify(p.name)}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const newPrice = Math.min(...p.prices);
      const maxP = Math.max(...p.prices);
      const originalPrice = maxP > newPrice ? maxP : 0;
      const savings = originalPrice > 0 ? Math.round((originalPrice - newPrice) / originalPrice * 100) : 0;
      deals.push({
        id, store: "Di", storeColor: "#d6006e", storeLogo: "DI",
        item: p.name, deal: savings > 0 ? `-${savings}%` : "Promo",
        category: "Overig", originalPrice, newPrice, savings, validUntil,
        hot: savings >= 30, image: p.image || null,
      });
    }

    if (deals.length === 0) throw new Error(`Geen Di deals geparsed (occ-responses: ${JSON.stringify(occSeen.slice(0, 5))})`);
    await kvWrite("di", deals);
    console.log(`[Di] ${deals.length} deals opgeslagen (route ${best.url})`);
    return { total: deals.length };
  } finally {
    await page?.close().catch(() => {});
    await ctx?.close().catch(() => {});
    await browser?.close().catch(() => {});
  }
}
