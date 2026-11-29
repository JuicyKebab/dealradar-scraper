// Spar BE scraper — Drupal-site, promo's server-rendered als .node--type-promo op
// /promoties (redirect naar /promoties/overzicht/<datumrange>). GEEN prijzen in de
// HTML — die zitten enkel in de promo-afbeelding. Dus names-only: productnaam +
// geldigheidsdatum + beeld. (Prijs/korting zou vision/OCR vereisen; bewust niet.)
import { parse as parseHtml } from "node-html-parser";
import { ProxyAgent, fetch as undiciFetch } from "undici";
import { kvWrite } from "../lib/kvCache.js";

const ORIGIN = "https://www.spar.be";
const PROMO_URL = `${ORIGIN}/promoties`;

// Spar zit achter Cloudflare dat undici's TLS-fingerprint blokkeert (403 direct);
// de Brightdata residential proxy (residential IP) komt er wél door — zelfde zone
// als intermarche.
const BD_HOST = process.env.BRIGHTDATA_HOST, BD_USER = process.env.BRIGHTDATA_USER, BD_PASS = process.env.BRIGHTDATA_PASS;
const proxyUrl = (BD_HOST && BD_USER && BD_PASS)
  ? `http://${BD_USER}:${BD_PASS}@${BD_HOST.includes(":") ? BD_HOST : BD_HOST + ":22225"}`
  : null;
const proxyDispatcher = proxyUrl ? new ProxyAgent({ uri: proxyUrl, requestTls: { rejectUnauthorized: false }, proxyTls: { rejectUnauthorized: false } }) : null;

async function fetchPromoHtml() {
  const headers = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
    "Accept-Language": "nl-BE,nl;q=0.9",
  };
  // Proxy-first (direct wordt door CF geblokkeerd); direct enkel als fallback.
  const attempts = proxyDispatcher ? [true, false] : [false];
  for (const useProxy of attempts) {
    try {
      const r = await (useProxy ? undiciFetch : fetch)(PROMO_URL, {
        headers, redirect: "follow", signal: AbortSignal.timeout(30_000),
        ...(useProxy ? { dispatcher: proxyDispatcher } : {}),
      });
      if (!r.ok) continue;
      const html = await r.text();
      if (html.includes("node--type-promo")) return html;
    } catch { /* volgende transport */ }
  }
  throw new Error("Spar: promo-HTML niet opgehaald (CF-block of lege pagina)");
}

const _DAYS = ["zo", "ma", "di", "wo", "do", "vr", "za"];
const _MONTHS = ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"];

function dutchDate(daysFromNow = 7) {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  return `${_DAYS[d.getDay()]} ${d.getDate()} ${_MONTHS[d.getMonth()]}`;
}

// Pakt de LAATSTE DD/MM(/YYYY) in de tekst = einddatum ("Geldig van 26/11/2026 - 02/12/2026").
function parseEndDate(text) {
  const dates = [...(text || "").matchAll(/(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?/g)];
  if (!dates.length) return dutchDate(7);
  const last = dates[dates.length - 1];
  const day = parseInt(last[1]);
  const month = parseInt(last[2]) - 1;
  const year = last[3] ? parseInt(last[3]) : new Date().getFullYear();
  const d = new Date(year, month, day);
  if (isNaN(d)) return dutchDate(7);
  return `${_DAYS[d.getDay()]} ${day} ${_MONTHS[month]}`;
}

function slugify(str) {
  return str.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

export async function scrapeSpar() {
  const root = parseHtml(await fetchPromoHtml());

  const nodes = root.querySelectorAll(".node--type-promo");
  if (!nodes.length) throw new Error(".node--type-promo niet gevonden — paginastructuur mogelijk gewijzigd");

  const seen = new Set();
  const deals = [];
  for (const n of nodes) {
    const item = (n.querySelector("h2, h3, .field--name-title, a")?.text || "").replace(/ /g, " ").replace(/\s+/g, " ").trim();
    if (!item || item.length < 2) continue;
    const id = `spar-${slugify(item)}`;
    if (seen.has(id)) continue;
    seen.add(id);

    const nodeText = n.text.replace(/\s+/g, " ");
    const imgRaw = n.querySelector("img")?.getAttribute("src") || n.querySelector("img")?.getAttribute("data-src") || "";
    const image = imgRaw ? (imgRaw.startsWith("http") ? imgRaw : `${ORIGIN}/${imgRaw.replace(/^\//, "")}`) : null;

    deals.push({
      id,
      store: "Spar",
      storeColor: "#009639",
      storeLogo: "SP",
      item,
      deal: "Promo",
      category: "Overig", // app re-categoriseert op itemnaam (categorizeByItemName)
      originalPrice: 0,
      newPrice: 0,
      savings: 0,
      validUntil: parseEndDate(nodeText),
      hot: false,
      image,
    });
  }

  if (deals.length === 0) throw new Error("Geen Spar promo's geparsed");
  await kvWrite("spar", deals);
  console.log(`[Spar] ${deals.length} promo's opgeslagen`);
  return { total: deals.length };
}
