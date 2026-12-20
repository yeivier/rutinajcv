// forja-acceso: registro de accesos (quién, desde qué dispositivo, dónde). Horas en Chile.
// Exige sesión (token de forja-gw): una cuenta solo puede reportar sus propios accesos.
// Avisos al dueño (push + bandeja): ÚNICAMENTE cuando la atleta Coni (acc_coni) entra desde su propio dispositivo.
// Las entradas del dueño, de cualquier otro atleta, o del dueño dentro de la cuenta de un atleta, se registran
// en la auditoría pero NO generan aviso.
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const VAPID_PUBLIC_KEY = Deno.env.get("VAPID_PUBLIC_KEY") || "BEdNwzEt9K-Fbec8ZktxkUuaDbAweYo3qrtxEVtjNXAZx-yLWs1EApSg1eDEQc9Kve4wrlpk4QFYdph6U4uVGEI";
const VAPID_PRIVATE_KEY = Deno.env.get("VAPID_PRIVATE_KEY")!;   // secreto: solo en la configuración de la función, nunca en el repo
webpush.setVapidDetails("mailto:soporte@forjabodybuilding.com", VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);

// Única cuenta que dispara aviso: CONI_EL_TERROR_DELCARRETE.
const CONI_ID = "acc_coni";
// Entre dos avisos de "Coni entró" pasa al menos este tiempo (un aviso por sesión de uso, no uno por cada apertura).
const AVISO_CADA_MS = 30 * 60000;

// ---- verificación del token de FORJA (mismo secreto que forja-gw) ----
const _enc = new TextEncoder();
let _HK: CryptoKey | null = null;
async function _hk(sbx: any) {
  if (_HK) return _HK;
  const { data } = await sbx.from("forja_secret").select("value").eq("name", "gw_hmac").maybeSingle();
  if (!data) throw new Error("sin secreto");
  _HK = await crypto.subtle.importKey("raw", _enc.encode(data.value), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return _HK;
}
const _unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
async function forjaAuth(req: Request, sbx: any): Promise<{ sub: string; role: string } | null> {
  const tok = req.headers.get("x-forja-token");
  if (!tok) return null;
  const [body, sig] = tok.split(".");
  if (!body || !sig) return null;
  try {
    if (!(await crypto.subtle.verify("HMAC", await _hk(sbx), _unb64u(sig), _enc.encode(body)))) return null;
    const p = JSON.parse(new TextDecoder().decode(_unb64u(body)));
    if (!p || !(p.exp > Date.now())) return null;
    return { sub: p.sub, role: p.role };
  } catch { return null; }
}

const TZ = "America/Santiago";
const CORSH = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-forja-token", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const cors = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORSH, "Content-Type": "application/json" } });
const get = async (key: string) => (await sb.from("forja_kv").select("value").eq("key", key).maybeSingle()).data?.value ?? null;
const put = (key: string, value: unknown) => sb.from("forja_kv").upsert({ key, value });
const dia = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(ms));
const hora = (ms: number) => {
  const p = new Intl.DateTimeFormat("es-CL", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms));
  const g = (t: string) => p.find((x) => x.type === t)?.value || "";
  return `${g("hour")}:${g("minute")} ${+g("hour") >= 12 ? "PM" : "AM"}`;
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORSH });
  const who = await forjaAuth(req, sb);
  if (!who) return cors({ error: "sesión" }, 401);
  let b: any;
  try { b = await req.json(); } catch { return cors({ error: "bad json" }, 400); }
  const identity = String(b?.identity || "").slice(0, 60);
  const deviceId = String(b?.deviceId || "").slice(0, 60);
  if (!identity || !deviceId) return cors({ error: "faltan datos" }, 400);
  // Solo el dueño puede reportar por otra cuenta (cuando abre el espacio de un atleta).
  if (who.role !== "owner" && identity !== who.sub) return cors({ error: "denegado" }, 403);
  if (identity === "owner" && who.role !== "owner") return cors({ error: "denegado" }, 403);
  const name = String(b?.name || identity).slice(0, 60);
  const label = String(b?.label || "Dispositivo").slice(0, 80);
  const actor = b?.actor === "dueno" && who.role === "owner" ? "dueno" : "atleta";
  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || (req.headers.get("cf-connecting-ip") || "");
  const now = Date.now();

  let geo: any = {};
  try {
    if (ip) {
      const c = new AbortController(); const t = setTimeout(() => c.abort(), 3500);
      const r = await fetch(`https://ipwho.is/${encodeURIComponent(ip)}?fields=success,city,region,country,country_code,connection`, { signal: c.signal });
      clearTimeout(t);
      const j = await r.json(); if (j && j.success !== false) geo = j;
    }
  } catch { /* sin geolocalización: se registra igual */ }
  const lugar = [geo.city, geo.country_code || geo.country].filter(Boolean).join(", ") || "ubicación desconocida";
  const red = geo.connection?.isp || geo.connection?.org || "";

  const ownerReg = (await get("forja-devices:owner")) || { devices: [] };
  const esMio = (ownerReg.devices || []).some((d: any) => d.id === deviceId && d.trusted && !d.revoked);

  let nuevo = false, sospechoso = false, quien = "";
  if (actor === "dueno" && identity !== "owner") {
    quien = esMio ? "🛡 TÚ (dueño) entraste a su cuenta desde tu dispositivo" : "🛡 Entraron como dueño a su cuenta desde un dispositivo que no es tuyo";
    if (!esMio) sospechoso = true;
  } else {
    const dkey = `forja-devices:${identity}`;
    const reg = (await get(dkey)) || { devices: [] };
    const devices: any[] = Array.isArray(reg.devices) ? reg.devices : [];
    let dev = devices.find((d) => d.id === deviceId);
    if (!dev) {
      const confiable = identity !== "owner" && devices.length === 0;
      dev = { id: deviceId, label, first: now, last: now, count: 0, trusted: confiable, revoked: false, ip, lugar, red };
      devices.push(dev);
      nuevo = true; sospechoso = !confiable;
    } else if (dev.revoked) sospechoso = true;
    dev.last = now; dev.count = (dev.count || 0) + 1; dev.ip = ip; dev.lugar = lugar; dev.red = red; dev.label = label;
    await put(dkey, { devices: devices.slice(-40) });
    if (identity === "owner") quien = sospechoso ? "⚠ Entraron a TU cuenta desde un dispositivo nuevo" : "TÚ entraste a tu cuenta";
    else if (esMio) quien = "🛡 Con sus credenciales, pero desde TU dispositivo (fuiste tú)";
    else if (sospechoso) quien = dev.revoked ? "⚠ Dispositivo revocado intentó entrar" : "⚠ Otro dispositivo (no es el habitual del atleta ni tuyo)";
    else quien = "El atleta, desde su dispositivo habitual";
  }

  const w = actor === "dueno" ? "dueno" : esMio ? "mio" : sospechoso ? "otro" : "atleta";
  const akey = `forja-audit:${identity}:${dia(now)}`;
  const aud = (await get(akey)) || { ev: [] };
  const detalle = `${quien} · ${label} · ${lugar}${ip ? ` · IP ${ip}` : ""}`;
  aud.ev = [...(aud.ev || []), { t: now, k: "acceso", d: detalle, w }].slice(-3000);
  await put(akey, aud);

  const mkey = `forja-access-log:${dia(now).slice(0, 7)}`;
  const mlog = (await get(mkey)) || { items: [] };
  mlog.items = [...(mlog.items || []), { t: now, id: identity, n: name, dv: deviceId, lb: label, lg: lugar, ip, rd: red, w, q: quien, s: sospechoso }].slice(-6000);
  await put(mkey, mlog);

  // ¿Avisar? Solo si entra Coni, con su propia sesión (no el dueño dentro de su cuenta) y fuera de un dispositivo del dueño.
  const avisar = identity === CONI_ID && who.role !== "owner" && actor === "atleta" && !esMio;
  let alertado = false;
  if (avisar) {
    // Un aviso por sesión de uso: los nuevos dispositivos (sospechosos) avisan siempre.
    const lkey = `forja-aviso-coni:${CONI_ID}`;
    const ult = (await get(lkey)) || { t: 0 };
    const toca = sospechoso || now - (ult.t || 0) >= AVISO_CADA_MS;
    if (toca) {
      await put(lkey, { t: now });
      if (sospechoso) {
        const al = (await get("forja-security-alerts")) || { items: [] };
        al.items = [...(al.items || []), { id: crypto.randomUUID(), ts: now, identity, name, deviceId, label, ip, lugar, red, revocado: false, leida: false, actor }].slice(-200);
        await put("forja-security-alerts", al);
      }
      const titulo = sospechoso ? "⚠️ Coni entró desde un dispositivo nuevo" : "Coni entró a la app";
      const { data: subs } = await sb.from("forja_push_subs").select("*").eq("student_id", "owner");
      for (const s of subs || []) {
        try {
          await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
            JSON.stringify({ title: titulo, body: `${label} · ${lugar} · ${hora(now)}`, tag: "forja-coni" }));
          alertado = true;
        } catch (e) {
          const st = (e as any)?.statusCode; if (st === 404 || st === 410) await sb.from("forja_push_subs").delete().eq("id", s.id);
        }
      }
    }
  }
  return cors({ ok: true, nuevo, sospechoso, alertado, lugar, quien });
});
