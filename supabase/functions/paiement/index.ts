// J'analyse mon CV — paiements Stripe : pack d'analyses, abonnement annuel, espace de gestion de l'abonnement.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const ORIGIN = Deno.env.get("ORIGINE_AUTORISEE") ?? "*";
const SALT = Deno.env.get("SEL_IP") ?? "j-analyse-mon-cv";
const PACK_PRIX = Number(Deno.env.get("PRIX_CENTIMES") ?? 200);
const PACK_CREDITS = Number(Deno.env.get("CREDITS_PAR_ACHAT") ?? 5);
const ABO_PRIX = Number(Deno.env.get("ABONNEMENT_CENTIMES") ?? 3000);
const cors = { "Access-Control-Allow-Origin": ORIGIN, "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

async function hash(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(SALT + s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function stripe(key: string, path: string, f: URLSearchParams) {
  const r = await fetch("https://api.stripe.com/v1/" + path, {
    method: "POST",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/x-www-form-urlencoded" },
    body: f,
  });
  const j = await r.json();
  if (!r.ok) { console.error("stripe", path, r.status, JSON.stringify(j).slice(0, 500)); throw new Error("stripe"); }
  return j;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Méthode non autorisée." }, 405);
  const key = Deno.env.get("STRIPE_SECRET_KEY");
  if (!key) return json({ error: "Le paiement n'est pas encore activé." }, 503);
  const body = await req.json().catch(() => ({}));
  const token = String(body.token ?? "");
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return json({ error: "Jeton de visiteur manquant : rechargez la page." }, 400);
  let retour: URL;
  try { retour = new URL(String(body.retour ?? "")); } catch { return json({ error: "Adresse de retour invalide." }, 400); }
  if (retour.protocol !== "https:" || (ORIGIN !== "*" && retour.origin !== ORIGIN)) return json({ error: "Adresse de retour refusée." }, 400);
  const base = retour.origin + retour.pathname;
  const tokenHash = await hash("tok:" + token);
  const offre = String(body.offre ?? "pack");
  const { data: client } = await sb.from("clients").select("abonne_jusqu_au, stripe_customer").eq("token_hash", tokenHash).maybeSingle();
  const abonne = !!client?.abonne_jusqu_au && new Date(client.abonne_jusqu_au) > new Date();

  try {
    if (offre === "portail") {
      if (!client?.stripe_customer) return json({ error: "Aucun abonnement trouvé pour ce code d'accès." }, 404);
      const p = await stripe(key, "billing_portal/sessions", new URLSearchParams({ customer: client.stripe_customer, return_url: base, locale: "fr" }));
      return json({ url: p.url });
    }
    const f = new URLSearchParams({
      locale: "fr",
      "line_items[0][quantity]": "1",
      "line_items[0][price_data][currency]": "eur",
      client_reference_id: tokenHash,
      "metadata[token_hash]": tokenHash,
      success_url: base + "?paiement=ok",
      cancel_url: base + "?paiement=annule",
    });
    if (offre === "abonnement") {
      if (abonne) return json({ error: "Vous êtes déjà abonné." }, 409);
      f.set("mode", "subscription");
      f.set("line_items[0][price_data][unit_amount]", String(ABO_PRIX));
      f.set("line_items[0][price_data][recurring][interval]", "year");
      f.set("line_items[0][price_data][product_data][name]", "Abonnement annuel – J'analyse mon CV (analyses illimitées)");
      f.set("metadata[type]", "abonnement");
      f.set("subscription_data[metadata][token_hash]", tokenHash);
      if (client?.stripe_customer) f.set("customer", client.stripe_customer);
    } else {
      f.set("mode", "payment");
      f.set("line_items[0][price_data][unit_amount]", String(PACK_PRIX));
      f.set("line_items[0][price_data][product_data][name]", `Pack de ${PACK_CREDITS} analyses – J'analyse mon CV`);
      f.set("metadata[type]", "pack");
      f.set("metadata[credits]", String(PACK_CREDITS));
    }
    const s = await stripe(key, "checkout/sessions", f);
    return json({ url: s.url });
  } catch {
    return json({ error: "Le paiement est momentanément indisponible." }, 502);
  }
});
