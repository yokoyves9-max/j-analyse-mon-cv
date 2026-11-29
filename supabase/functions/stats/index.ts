// J'analyse mon CV — compteur de visites anonyme et lecture des statistiques par le propriétaire.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const ORIGIN = Deno.env.get("ORIGINE_AUTORISEE") ?? "*";
const SALT = Deno.env.get("SEL_IP") ?? "j-analyse-mon-cv";
const cors = { "Access-Control-Allow-Origin": ORIGIN, "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

async function hash(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(SALT + s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function same(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Méthode non autorisée." }, 405);
  const body = await req.json().catch(() => ({}));
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "inconnue";
  const jour = new Date().toISOString().slice(0, 10);

  if (body.action === "visite") {
    // Empreinte du jour : impossible de suivre un visiteur d'un jour à l'autre ni de retrouver son IP.
    const visiteur = await hash(jour + "|" + ip + "|" + (req.headers.get("user-agent") ?? ""));
    const source = String(body.source ?? "").replace(/^www\./, "").slice(0, 80) || null;
    await sb.from("visites").upsert({ jour, visiteur, source }, { onConflict: "jour,visiteur", ignoreDuplicates: true });
    return json({ ok: true });
  }

  if (body.action === "lire") {
    const admin = Deno.env.get("ADMIN_CODE");
    if (!admin) return json({ error: "Code administrateur non configuré." }, 503);
    const ipHash = await hash(ip);
    const since = new Date(Date.now() - 86400000).toISOString();
    const { count } = await sb.from("usage_events").select("id", { count: "exact", head: true }).eq("ip_hash", ipHash).eq("action", "admin_echec").gte("created_at", since);
    if ((count ?? 0) >= 10) return json({ error: "Trop d'essais. Réessayez demain." }, 429);
    if (!same(String(body.code ?? ""), admin)) {
      await sb.from("usage_events").insert({ ip_hash: ipHash, action: "admin_echec" });
      return json({ error: "Code incorrect." }, 401);
    }
    const { data, error } = await sb.rpc("stats_admin");
    if (error) return json({ error: "Statistiques indisponibles." }, 503);
    return json(data);
  }
  return json({ error: "Action inconnue." }, 400);
});
