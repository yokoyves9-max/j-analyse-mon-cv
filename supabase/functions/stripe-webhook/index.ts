// J'analyse mon CV — réception des événements Stripe (signature vérifiée) : packs, abonnements, renouvellements.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const enc = new TextEncoder();

async function hmacHex(secret: string, msg: string) {
  const k = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const s = await crypto.subtle.sign("HMAC", k, enc.encode(msg));
  return [...new Uint8Array(s)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function same(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const id = (v: unknown) => (typeof v === "string" ? v : (v as { id?: string } | null)?.id ?? null);
const ok = () => new Response(JSON.stringify({ recu: true }), { headers: { "Content-Type": "application/json" } });
const retry = (m: string) => new Response(m, { status: 500 }); // Stripe renverra l'événement plus tard

Deno.serve(async (req) => {
  const secret = Deno.env.get("STRIPE_WEBHOOK_SECRET");
  if (!secret) return new Response("non configuré", { status: 503 });
  const raw = await req.text();
  const header = req.headers.get("stripe-signature") ?? "";
  const t = header.split(",").find((p) => p.startsWith("t="))?.slice(2) ?? "";
  const sigs = header.split(",").filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  if (!Number(t) || Math.abs(Date.now() / 1000 - Number(t)) > 300) return new Response("horodatage invalide", { status: 400 });
  const expected = await hmacHex(secret, `${t}.${raw}`);
  if (!sigs.some((s) => same(s, expected))) return new Response("signature invalide", { status: 400 });

  const event = JSON.parse(raw);
  const o = event.data?.object ?? {};

  if ((event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") && o.payment_status === "paid") {
    const token = o.metadata?.token_hash ?? o.client_reference_id;
    if (!token) return ok();
    if (o.mode === "payment") {
      const { error } = await sb.rpc("crediter_paiement", { p_session: o.id, p_token: token, p_montant: o.amount_total ?? 0, p_credits: Number(o.metadata?.credits ?? 5) });
      if (error) { console.error(error); return retry("erreur base"); }
    } else if (o.mode === "subscription") {
      // Lie le client Stripe au code d'accès ; le montant est compté à la réception de la facture (invoice.paid).
      const { error } = await sb.rpc("activer_abonnement", { p_token: token, p_customer: id(o.customer), p_subscription: id(o.subscription), p_ref: null, p_montant: 0, p_fin: null });
      if (error) { console.error(error); return retry("erreur base"); }
    }
    return ok();
  }

  if (event.type === "invoice.paid") {
    const sub = o.parent?.subscription_details ?? o.subscription_details ?? {};
    const token = sub.metadata?.token_hash ?? null;
    const line = (o.lines?.data ?? [])[0];
    if (!token && !id(sub.subscription ?? o.subscription)) return ok();
    const fin = line?.period?.end ? new Date(line.period.end * 1000).toISOString() : null;
    const { data, error } = await sb.rpc("activer_abonnement", {
      p_token: token, p_customer: id(o.customer), p_subscription: id(sub.subscription ?? o.subscription), p_ref: o.id, p_montant: o.amount_paid ?? 0, p_fin: fin,
    });
    if (error) { console.error(error); return retry("erreur base"); }
    if (data === false) return retry("client pas encore lié");
    return ok();
  }

  return ok();
});
