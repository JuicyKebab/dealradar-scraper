// Scrape-status naar Cloudflare KV (key per bron: "scrape_status:<source>").
// De dagmail (app/api/report/daily) leest deze keys. GEEN Supabase meer.

import { kvRead, kvWrite } from "./kvCache.js";

const RESEND_API_KEY = process.env.RESEND_API_KEY;
const ALERT_EMAIL = process.env.ALERT_EMAIL || "hallo@dealoco.be";

export const MIN_DEALS = {
  colruyt: 20,
  Lidl: 20,
  Aldi: 30,
  Delhaize: 50,
  Jumbo: 20,
  bakkersonline: 50,
  slagersonline: 20,
  farmaline: 30,
  drinxit: 3,
  prikentik: 3,
  renmans: 10,
  alvo: 30,
  tanger: 5,
  amazingoriental: 5,
  aula: 3,
  "Albert Heijn": 50,
  action: 10,
  Carrefour: 30,
  OKay: 20,
  "Bio-Planet": 5,
  Callens: 5,
  Vercammen: 5,
  Versleverancier: 5,
  Rechtvantveld: 2,
  Dillen: 5,
  Groentebroer: 5,
  Hubo: 50,
  "Intermarché": 50,
  Bonap: 5,
  Aveve: 10,
  brico: 5,
  coolblue: 200,
  euroshop: 100,
  delitraiteur: 3,
  tomco: 10,
  artencraft: 50,
  spar: 3,
  kruidvat: 20,
  di: 3,
};

function computeStatus(source, dealCount, emptyOk) {
  const min = MIN_DEALS[source] ?? 5;
  if (min === 0) return "ok";
  // Bron meldt expliciet dat er geen promoties zijn (bijv. Drinxit "geen promoties")
  // → geen scraperfout, dus geen 'failed'/alert.
  if (dealCount === 0 && emptyOk) return "ok";
  if (dealCount === 0) return "failed";
  if (dealCount < min) return "warning";
  return "ok";
}

export async function logScrape({ source, dealCount, errors = [], durationMs, emptyOk = false }) {
  const status = computeStatus(source, dealCount, emptyOk);
  const key = `scrape_status:${source}`;
  const now = new Date().toISOString();

  // Vorige entry (voor alert-dedup) ophalen, dan de nieuwe status wegschrijven.
  const prev = await kvRead(key); // { data, updated_at } | null
  await kvWrite(key, {
    source,
    deal_count: dealCount,
    error_count: errors.length,
    duration_ms: durationMs,
    status,
    errors,
    scraped_at: now,
  });

  // Alert bij failure, max 1 per 24u per bron: enkel op een NIEUWE failure
  // (vorige run was niet-failed, of faalde >24u geleden).
  if (status === "failed" && RESEND_API_KEY) {
    const p = prev?.data;
    const alreadyFailing =
      p?.status === "failed" &&
      p.scraped_at &&
      Date.now() - new Date(p.scraped_at).getTime() <= 24 * 3600 * 1000;
    if (!alreadyFailing) {
      try {
        await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${RESEND_API_KEY}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            from: "DealRadar <noreply@dealoco.be>",
            to: [ALERT_EMAIL],
            subject: `🚨 Scraper gefaald: ${source}`,
            html: `<p><strong>${source}</strong> heeft gefaald (0 deals gevonden).</p>
                 <p>Tijdstip: ${now}</p>
                 <p>Duur: ${durationMs}ms</p>
                 ${errors.length > 0 ? `<p>Foutmelding: <code>${errors.join(", ")}</code></p>` : ""}`,
          }),
        });
      } catch (err) {
        console.error(`[logScrape] Failed to send alert email for ${source}:`, err.message);
      }
    }
  }

  return status;
}
