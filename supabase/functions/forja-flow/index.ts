// forja-flow: suscripciones con tarjeta vía Flow (flow.cl). Las claves viven SOLO acá (secretos de la función).
// Secretos: FLOW_API_KEY, FLOW_SECRET_KEY, FLOW_ENV ("sandbox" | "production", por defecto sandbox).
// Flujo: el atleta toca "Suscribirme" → op "subscribe" crea el cliente en Flow y devuelve la URL segura de Flow
// para registrar la tarjeta → Flow vuelve a esta función (?ret=ID) → se confirma la tarjeta y se crea la
// suscripción → redirige a la app. Los cobros siguientes los hace Flow solo; el callback (?cb=1) anota cada pago.
import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-forja-token, x-client-info",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const enc = new TextEncoder();
const API_KEY = Deno.env.get("FLOW_API_KEY") || "";
const SECRET = Deno.env.get("FLOW_SECRET_KEY") || "";
const BASE = (Deno.env.get("FLOW_ENV") || "sandbox") === "production" ? "https://www.flow.cl/api" : "https://sandbox.flow.cl/api";
const SELF = `${Deno.env.get("SUPABASE_URL")}/functions/v1/forja-flow`;
const APP = "https://rutinajcvfinal.netlify.app";

// ---- token de la app (mismo que forja-gw) ----
let HKEY: CryptoKey | null = null;
async function hkey() {
  if (HKEY) return HKEY;
  const { data } = await sb.from("forja_secret").select("value").eq("name", "gw_hmac").maybeSingle();
  if (!data) throw new Error("sin secreto");
  HKEY = await crypto.subtle.importKey("raw", enc.encode(data.value), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  return HKEY;
}
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
async function verify(tok: string | null) {
  if (!tok) return null;
  const [body, sig] = tok.split(".");
  if (!body || !sig) return null;
  try {
    if (!(await crypto.subtle.verify("HMAC", await hkey(), unb64u(sig), enc.encode(body)))) return null;
    const p = JSON.parse(new TextDecoder().decode(unb64u(body)));
    return p && p.exp > Date.now() ? p : null;
  } catch { return null; }
}
const getKv = async (key: string) => (await sb.from("forja_kv").select("value").eq("key", key).maybeSingle()).data?.value ?? null;
const setKv = (key: string, value: unknown) => sb.from("forja_kv").upsert({ key, value });

// ---- Flow ----
async function firma(params: Record<string, string>) {
  const keys = Object.keys(params).sort();
  const txt = keys.map((k) => k + params[k]).join("");
  const k = await crypto.subtle.importKey("raw", enc.encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, enc.encode(txt));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function flow(path: string, params: Record<string, string | number | undefined>, method: "POST" | "GET" = "POST") {
  if (!API_KEY || !SECRET) throw new Error("Faltan las claves de Flow en los secretos de la función.");
  const p: Record<string, string> = { apiKey: API_KEY };
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") p[k] = String(v);
  p.s = await firma(p);
  const qs = new URLSearchParams(p).toString();
  const r = await fetch(method === "GET" ? `${BASE}${path}?${qs}` : `${BASE}${path}`, method === "GET" ? {} : { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: qs });
  const t = await r.text();
  let j: any; try { j = JSON.parse(t); } catch { j = { raw: t }; }
  if (!r.ok) throw new Error(`Flow: ${j.message || j.raw || r.status}`);
  return j;
}

async function plan() {
  return (await getKv("forja-flow-config")) as null | { planId: string; name: string; amount: number; currency: string; interval: number };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const url = new URL(req.url);
  try {
    // Flow vuelve acá tras registrar la tarjeta: confirma y crea la suscripción.
    if (url.searchParams.get("ret")) {
      const sid = url.searchParams.get("ret")!;
      let token = url.searchParams.get("token") || "";
      if (!token && req.method === "POST") token = String((await req.formData()).get("token") || "");
      let estado = "error";
      try {
        const reg = await flow("/customer/getRegisterStatus", { token }, "GET");
        const rec = (await getKv(`forja-flow:${sid}`)) || {};
        const cfg = await plan();
        if (String(reg.status) === "1" && rec.customerId && cfg) {
          const sub = await flow("/subscription/create", { planId: cfg.planId, customerId: rec.customerId });
          await setKv(`forja-flow:${sid}`, { ...rec, subscriptionId: sub.subscriptionId, estado: "activa", desde: new Date().toISOString() });
          estado = "ok";
        } else estado = "tarjeta";
      } catch (e) { console.error(e); }
      return new Response(null, { status: 302, headers: { Location: `${APP}/?flow=${estado}` } });
    }

    // Callback de pagos de Flow (cada cobro de la suscripción): anota el pago en el historial del atleta.
    if (url.searchParams.get("cb")) {
      const f = await req.formData().catch(() => null);
      const token = String(f?.get("token") || "");
      if (!token) return json({ ok: true });
      const pay = await flow("/payment/getStatus", { token }, "GET");   // se re-consulta a Flow: no se confía en el cuerpo recibido
      if (Number(pay.status) === 2) {
        const { data } = await sb.from("forja_kv").select("key,value").like("key", "forja-flow:%");
        const hit = (data || []).find((r: any) => r.value && r.value.email && String(r.value.email).toLowerCase() === String(pay.payer || "").toLowerCase());
        if (hit) {
          const sid = hit.key.split(":")[1];
          const cur = (await getKv(`forja-payments:${sid}`)) || {};
          const fecha = new Date().toISOString().slice(0, 10);
          const ya = (cur.payments || []).some((x: any) => x.flowOrder === pay.flowOrder);
          if (!ya) await setKv(`forja-payments:${sid}`, { ...cur, payments: [{ id: crypto.randomUUID().slice(0, 8), date: fecha, amount: Number(pay.amount) || 0, note: "Flow (automático)", flowOrder: pay.flowOrder }, ...(cur.payments || [])] });
        }
      }
      return json({ ok: true });
    }

    if (req.method !== "POST") return json({ error: "método" }, 405);
    const b = await req.json().catch(() => ({}));
    const p = await verify(req.headers.get("x-forja-token"));
    if (!p) return json({ error: "sesión" }, 401);
    const op = String(b.op || "");

    // Dueño: crea/actualiza el plan de cobro (monto y periodicidad).
    if (op === "config") {
      if (p.role !== "owner") return json({ error: "denegado" }, 403);
      if (b.get) return json({ ok: true, config: await plan() });
      const amount = Math.round(Number(b.amount));
      if (!(amount >= 350)) return json({ error: "Monto inválido." }, 400);
      const interval = [1, 2, 3, 4].includes(Number(b.interval)) ? Number(b.interval) : 3;   // 3 = mensual
      const planId = `forja-${amount}-${interval}-${Date.now().toString(36)}`;
      const cfg = { planId, name: String(b.name || "BWY services").slice(0, 60), amount, currency: "CLP", interval };
      await flow("/plans/create", { planId, name: cfg.name, currency: "CLP", amount, interval, interval_count: 1, urlCallback: `${SELF}?cb=1` });
      await setKv("forja-flow-config", cfg);
      return json({ ok: true, config: cfg });
    }

    // Atleta (o dueño por él): inicia la suscripción → URL segura de Flow para registrar la tarjeta.
    if (op === "subscribe") {
      const sid = p.role === "athlete" ? p.sub : String(b.studentId || p.sub || "");
      if (!sid) return json({ error: "alumno" }, 400);
      const cfg = await plan();
      if (!cfg) return json({ error: "Tu coach aún no activó los cobros." }, 400);
      const email = String(b.email || "").trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "Escribe un correo válido." }, 400);
      let rec = (await getKv(`forja-flow:${sid}`)) || {};
      if (rec.estado === "activa") return json({ error: "Ya tienes una suscripción activa." }, 409);
      if (!rec.customerId || rec.email !== email) {
        const c = await flow("/customer/create", { name: String(b.name || sid).slice(0, 60), email, externalId: sid });
        rec = { ...rec, customerId: c.customerId, email };
        await setKv(`forja-flow:${sid}`, rec);
      }
      const reg = await flow("/customer/register", { customerId: rec.customerId, url_return: `${SELF}?ret=${encodeURIComponent(sid)}` });
      return json({ ok: true, url: `${reg.url}?token=${reg.token}` });
    }

    if (op === "status") {
      const sid = p.role === "athlete" ? p.sub : String(b.studentId || p.sub || "");
      const rec = await getKv(`forja-flow:${sid}`);
      return json({ ok: true, estado: rec?.estado || "ninguna", desde: rec?.desde || null, config: await plan() });
    }

    if (op === "cancel") {
      const sid = p.role === "athlete" ? p.sub : String(b.studentId || p.sub || "");
      const rec = await getKv(`forja-flow:${sid}`);
      if (!rec?.subscriptionId) return json({ error: "No hay suscripción." }, 404);
      await flow("/subscription/cancel", { subscriptionId: rec.subscriptionId, at_period_end: 1 });
      await setKv(`forja-flow:${sid}`, { ...rec, estado: "cancelada" });
      return json({ ok: true });
    }
    return json({ error: "operación desconocida" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: String((e as Error)?.message || e).slice(0, 300) }, 500);
  }
});
