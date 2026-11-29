// Kruidvat BE scraper — aanbiedingen-pagina (SAP Commerce SSR HTML). Kruidvat zit
// achter een bot-wall (403 direct); de Brightdata residential proxy komt er wél
// door (zelfde zone als intermarche/spar — geen Scraping Browser nodig).
// De promo's staan als .promo-tile; de deal zit in de link-slug ("-1+1-gratis",
// "-50-korting", "-2-voor-20-00"). Alleen tiles met een parseerbare deal worden
// meegenomen (de rest zijn categorie-/merkbanners zonder concrete actie).
import { parse as parseHtml } from "node-html-parser";
import { ProxyAgent, fetch as undiciFetch } from "undici";
import { kvWrite } from "../lib/kvCache.js";

const ORIGIN = "https://www.kruidvat.be";
const PROMO_URL = `${ORIGIN}/nl/aanbiedingen`;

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

// Deal + besparing uit de link-slug halen. Geeft null als er geen concrete actie in zit.
function parseDealFromSlug(slug) {
  const s = (slug || "").toLowerCase();
  let m;
  if ((m = s.match(/(\d)(\d)-gratis/))) { const buy = +m[1], free = +m[2]; return { deal: `${buy}+${free} gratis`, savings: Math.round(free / (buy + free) * 100) }; }
  if ((m = s.match(/(\d+)-korting/))) { return { deal: `${m[1]}% korting`, savings: Math.min(99, parseInt(m[1])) }; }
  if ((m = s.match(/(\d+)-voor-(\d+)-(\d+)/))) { return { deal: `${m[1]} voor €${m[2]},${m[3]}`, savings: 0 }; }
  if ((m = s.match(/voor-(\d+)-(\d+)/))) { return { deal: `Voor €${m[1]},${m[2]}`, savings: 0 }; }
  if (/halve-prijs|\de-halve|tweede-halve/.test(s)) { return { deal: "2e halve prijs", savings: 25 }; }
  if (/\bgratis\b/.test(s)) { return { deal: "Gratis bij aankoop", savings: 0 }; }
  return null;
}

async function fetchPromoHtml() {
  if (!proxyDispatcher) throw new Error("Kruidvat vereist de Brightdata proxy (BRIGHTDATA_* ontbreekt)");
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
  const html = await r.text();
  if (!html.includes("promo-tile")) throw new Error("promo-tile niet gevonden — paginastructuur of block");
  return html;
}

export async function scrapeKruidvat() {
  const root = parseHtml(await fetchPromoHtml());
  const tiles = root.querySelectorAll(".promo-tile");
  if (!tiles.length) throw new Error("Geen .promo-tile gevonden");

  const validUntil = dutchDate(7); // de pagina toont geen per-tile einddatum; weekactie-buffer
  const seen = new Set();
  const deals = [];
  for (const t of tiles) {
    const item = (t.querySelector(".promo-tile__heading")?.text || "").replace(/\s+/g, " ").trim();
    const link = t.querySelector("a")?.getAttribute("href") || "";
    if (!item || item.length < 2) continue;
    const slug = link.split("/").pop() || "";
    const parsed = parseDealFromSlug(slug);
    if (!parsed) continue; // geen concrete actie -> categorie/merk-banner, overslaan

    const id = `kruidvat-${slugify(item)}`;
    if (seen.has(id)) continue;
    seen.add(id);

    const imgRaw = t.querySelector("img")?.getAttribute("src") || t.querySelector("img")?.getAttribute("data-src") || "";
    const image = imgRaw ? (imgRaw.startsWith("http") ? imgRaw : `${ORIGIN}/${imgRaw.replace(/^\//, "")}`) : null;

    deals.push({
      id,
      store: "Kruidvat",
      storeColor: "#e6007e",
      storeLogo: "KV",
      item,
      deal: parsed.deal,
      category: "Overig", // app re-categoriseert op itemnaam (Nivea/Gillette -> Verzorging)
      originalPrice: 0,
      newPrice: 0,
      savings: parsed.savings,
      validUntil,
      hot: parsed.savings >= 30,
      image,
    });
  }

  if (deals.length === 0) throw new Error("Geen Kruidvat deals geparsed");
  await kvWrite("kruidvat", deals);
  console.log(`[Kruidvat] ${deals.length} deals opgeslagen (uit ${tiles.length} tiles)`);
  return { total: deals.length };
}
