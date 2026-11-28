// Fruithandel Callens scraper — HTTP fetch + HTML-parsing (geen credits nodig)
// Site herbouwd ~nov 2026 als Vue-app; promo's staan server-side in .promo-item
// (.promo-item-name / .promo-item-price / .promo-item-period), gegroepeerd per
// .promo-group. Geen vision/LLM nodig — node-html-parser leest de velden direct.
import { parse as parseHtml } from "node-html-parser";
import { kvWrite } from "../lib/kvCache.js";

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

const STORE_LAT = 50.8282;
const STORE_LON = 3.2641;
const STORE_CITY = "Kortrijk";
const STORE_ADDRESS = "Walle 16, 8500 Kortrijk";

const _DAYS   = ["zo","ma","di","wo","do","vr","za"];
const _MONTHS = ["januari","februari","maart","april","mei","juni","juli","augustus","september","oktober","november","december"];

function dutchDate(daysFromNow = 7) {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  return `${_DAYS[d.getDay()]} ${d.getDate()} ${_MONTHS[d.getMonth()]}`;
}

function parseEndDate(text) {
  // Pakt de LAATSTE DD/MM in de tekst = einddatum. Werkt voor "Beschikbaar t/m
  // 02/12" (nieuw) én een oude range "23/04-29/04" (eind = laatste match).
  const dates = [...text.matchAll(/(\d{1,2})\/(\d{1,2})/g)];
  if (!dates.length) return dutchDate(7);
  const last = dates[dates.length - 1];
  const day = parseInt(last[1]);
  const month = parseInt(last[2]) - 1;
  const year = new Date().getFullYear();
  const d = new Date(year, month, day);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  if (d < today) d.setFullYear(year + 1);
  return `${_DAYS[d.getDay()]} ${day} ${_MONTHS[month]}`;
}

function slugify(str) {
  return str.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

async function supabaseWrite(data) {
  await kvWrite("callens", data); // Cloudflare KV (primaire leesbron); voor Supabase zodat KV ook bij Supabase-fout geschreven wordt
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) throw new Error("Missing Supabase env vars");
  const res = await fetch(`${SUPABASE_URL}/rest/v1/cache`, {
    method: "POST",
    headers: {
      apikey: SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates",
    },
    body: JSON.stringify({ key: "callens", data, updated_at: new Date().toISOString() }),
  });
  if (!res.ok) throw new Error(`Supabase write failed: ${res.status}`);
}

function extractPrice(txt) {
  const m = txt.match(/€\s?(\d+(?:[.,]\d{1,2})?)/);
  return m ? parseFloat(m[1].replace(",", ".")) : 0;
}

export async function scrapeCallens() {
  // 1. Fetch HTML via HTTP (SSL cert klopt niet voor dit domein)
  const res = await fetch("http://www.fruithandel-callens.be/kleinhandel/promoties", {
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
    redirect: "follow",
  });
  if (!res.ok) throw new Error(`Fetch failed: ${res.status}`);
  const html = await res.text();

  // 2. Parse de Vue-gehydrateerde HTML. Promo's staan server-side in .promo-item
  //    (gegroepeerd per .promo-group); de oude div.promo-this bestaat niet meer —
  //    site herbouwd ~nov 2026. Per item: .promo-item-name, .promo-item-price
  //    ("2 kilo voor € 4,00") en .promo-item-period ("Beschikbaar t/m 02/12").
  const root = parseHtml(html);
  const items = root.querySelectorAll(".promo-item");
  if (!items.length) throw new Error(".promo-item niet gevonden — paginastructuur mogelijk gewijzigd");

  const seen = new Set();
  const deals = [];
  for (const it of items) {
    const name = it.querySelector(".promo-item-name")?.text.replace(/\u00a0/g, " ").trim();
    const priceText = (it.querySelector(".promo-item-price")?.text || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    const periodText = it.querySelector(".promo-item-period")?.text || "";
    if (!name || !priceText) continue;

    const newPrice = extractPrice(priceText);
    const pct = priceText.match(/-s?(d+)s?%/);
    const savings = pct ? parseInt(pct[1]) : 0;
    if (newPrice === 0 && savings === 0 && !/gratis/i.test(priceText)) continue; // geen prijs/aanbod

    const id = `callens-${slugify(name)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    deals.push({
      id,
      store: "Callens",
      shopName: "Fruithandel Callens",
      storeColor: "#2e7d32",
      storeLogo: "FC",
      storeLat: STORE_LAT,
      storeLon: STORE_LON,
      storeCity: STORE_CITY,
      storeAddress: STORE_ADDRESS,
      item: name,
      deal: priceText.replace(/s*OP=OPs*/i, " ").trim(),
      category: "Groenten & Fruit",
      originalPrice: 0,
      newPrice,
      savings,
      validUntil: parseEndDate(periodText),
      hot: savings >= 30,
      emoji: "🥦",
    });
  }
  if (deals.length === 0) throw new Error("Geen Callens deals geparsed");
  await supabaseWrite(deals);
  console.log(`[Callens] ${deals.length} deals opgeslagen`);
  return { total: deals.length };
}
