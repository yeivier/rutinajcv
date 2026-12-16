// forja-mcp: conector MCP de FORJA para Claude / ChatGPT (servidor MCP remoto + OAuth 2.1 con PKCE).
//
// Seguridad (resumen):
//  - Inicio de sesión con las MISMAS credenciales de FORJA (usuario + clave), verificadas en el servidor,
//    con el mismo límite de intentos (8 / 15 min) que el login de la app.
//  - OAuth 2.1: código de un solo uso (5 min) + PKCE S256 obligatorio; redirect_uri solo de apps permitidas
//    (Claude, ChatGPT, localhost) y SIEMPRE igual a una registrada para ese client_id.
//  - Tokens firmados con una subclave HMAC distinta de la de la app (un token del conector no sirve en la app ni al revés).
//  - Cada llamada revalida la identidad: si la cuenta se revoca/borra o cambia de clave, el conector deja de funcionar.
//  - Atleta: solo ve/escribe SU plan e historial (el id sale del token, nunca de un parámetro).
//    Coach (owner/team): puede indicar un alumno; el id se valida contra la lista real de cuentas.
//  - No se devuelven textos libres escritos por atletas (comentarios, diario, chats): evita inyección de instrucciones.
//  - Escritura: una sola herramienta, que AGREGA un día nuevo al plan (nunca borra ni sobrescribe).
import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
// El servidor habla DIRECTO con Claude/ChatGPT desde su propia dirección de Supabase (sin pasar por Netlify, que a veces
// devolvía 404 en las rutas intermedias). Netlify solo sirve la página de inicio de sesión (AUTH_PAGE).
const BASE = (Deno.env.get("MCP_PUBLIC_BASE") || `${Deno.env.get("SUPABASE_URL")}/functions/v1/forja-mcp`).replace(/\/+$/, "");
const AUTH_PAGE = (Deno.env.get("MCP_AUTH_PAGE") || "https://6b21ef07476a06a1330d73c4--rutinajcvfinal.netlify.app/oauth-authorize.html").replace(/\/+$/, "");
const RESOURCE = `${BASE}/mcp`;
const FN_PREFIX = "/forja-mcp";
const enc = new TextEncoder();
const AT_SECS = 3600;
const RT_DAYS = 30;
const CODE_SECS = 300;
const SCOPE = "forja";
const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

// ---------- utilidades ----------
const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, mcp-protocol-version, mcp-session-id, accept",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Expose-Headers": "www-authenticate, mcp-session-id",
  "Access-Control-Max-Age": "86400",
};
const NOSTORE = { "Cache-Control": "no-store", Pragma: "no-cache" };
const json = (o: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(o), { status, headers: { ...CORS, ...NOSTORE, "Content-Type": "application/json", ...extra } });
const b64u = (buf: ArrayBuffer | Uint8Array) => { let s = ""; new Uint8Array(buf).forEach((b) => (s += String.fromCharCode(b))); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
function safeEq(a: string, b: string) { // comparación en tiempo constante
  const x = enc.encode(a), y = enc.encode(b); let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] || 0) ^ (y[i] || 0);
  return d === 0;
}
async function sha256hex(s: string) { return hex(await crypto.subtle.digest("SHA-256", enc.encode(s))); }
async function passHashOf(pass: string) { return sha256hex("forja:" + pass); } // igual que forja-gw

// ---------- firma de tokens (subclave propia del conector) ----------
let KEY: CryptoKey | null = null;
async function key() {
  if (KEY) return KEY;
  const { data } = await sb.from("forja_secret").select("value").eq("name", "gw_hmac").maybeSingle();
  if (!data) throw new Error("sin secreto");
  const root = await crypto.subtle.importKey("raw", enc.encode(data.value), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sub = await crypto.subtle.sign("HMAC", root, enc.encode("forja-mcp-v1")); // subclave: separa los dominios de firma
  KEY = await crypto.subtle.importKey("raw", sub, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  return KEY;
}
async function mint(p: Record<string, unknown>) {
  const body = b64u(enc.encode(JSON.stringify(p)));
  return `${body}.${b64u(await crypto.subtle.sign("HMAC", await key(), enc.encode(body)))}`;
}
async function open(tok: string | null | undefined, typ: string): Promise<any | null> {
  if (!tok || typeof tok !== "string" || tok.length > 4000) return null;
  const parts = tok.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  try {
    if (!(await crypto.subtle.verify("HMAC", await key(), unb64u(parts[1]), enc.encode(parts[0])))) return null;
    const p = JSON.parse(new TextDecoder().decode(unb64u(parts[0])));
    if (!p || p.typ !== typ) return null;
    if (typ !== "cid" && !(p.exp > Date.now())) return null;
    return p;
  } catch { return null; }
}

// ---------- datos ----------
const getKv = async (k: string) => (await sb.from("forja_kv").select("value").eq("key", k).maybeSingle()).data?.value ?? null;
const setKv = async (k: string, value: unknown) => (await sb.from("forja_kv").upsert({ key: k, value })).error;

// Misma comprobación que forja-gw, más "ph": huella de la clave actual (cambiar la clave invalida los tokens).
async function identity(sub: string, role: string): Promise<{ ok: boolean; ph?: string; name?: string }> {
  if (role === "owner") {
    const a = (await getKv("forja-access")) || { profiles: [] };
    const o = (a.profiles || []).find((x: any) => x.role === "owner");
    return o ? { ok: true, ph: (await sha256hex("ph:" + o.passHash)).slice(0, 16), name: o.name || "Coach" } : { ok: false };
  }
  if (role === "team") {
    const t = (await getKv("forja-team")) || { members: [] };
    const m = (t.members || []).find((x: any) => `team:${x.id}` === sub);
    return m ? { ok: true, ph: (await sha256hex("ph:" + m.passHash)).slice(0, 16), name: m.name } : { ok: false };
  }
  if (role === "athlete") {
    const a = (await getKv("forja-access")) || { profiles: [] };
    const rv = (await getKv("forja-access-revoked")) || { ids: [] };
    const p = (a.profiles || []).find((x: any) => x.id === sub && x.role !== "owner");
    if (!p || (rv.ids || []).includes(sub)) return { ok: false };
    return { ok: true, ph: (await sha256hex("ph:" + p.passHash)).slice(0, 16), name: p.name };
  }
  return { ok: false };
}

// ---------- intentos de login ----------
async function bloqueado(ident: string) {
  const { data } = await sb.from("forja_login_fail").select("*").eq("ident", ident).maybeSingle();
  return !!data && data.n >= 8 && Date.now() - new Date(data.since).getTime() < 15 * 60000;
}
async function falla(ident: string) {
  const { data } = await sb.from("forja_login_fail").select("*").eq("ident", ident).maybeSingle();
  const vencido = !data || Date.now() - new Date(data.since).getTime() >= 15 * 60000;
  await sb.from("forja_login_fail").upsert({ ident, n: vencido ? 1 : data.n + 1, since: vencido ? new Date().toISOString() : data.since });
}

// ---------- OAuth: clientes y redirecciones permitidas ----------
const HOSTS_OK = [/^claude\.ai$/, /^claude\.com$/, /(^|\.)claude\.ai$/, /^chatgpt\.com$/, /(^|\.)chatgpt\.com$/, /^chat\.openai\.com$/, /(^|\.)openai\.com$/];
function redirectOk(u: string): boolean {
  try {
    const x = new URL(u);
    if (x.hash) return false;
    if (x.username || x.password) return false;
    const local = x.hostname === "localhost" || x.hostname === "127.0.0.1" || x.hostname === "[::1]";
    if (x.protocol === "http:") return local; // http solo en la propia máquina (herramientas de desarrollo)
    if (x.protocol !== "https:") return false;
    return HOSTS_OK.some((r) => r.test(x.hostname));
  } catch { return false; }
}
async function clientFrom(clientId: string) { return await open(clientId, "cid"); }

async function pkceOk(verifier: string, challenge: string) {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  return safeEq(b64u(await crypto.subtle.digest("SHA-256", enc.encode(verifier))), challenge);
}
const issueTokens = async (sub: string, role: string, ph: string, clientId: string) => {
  const now = Date.now();
  return {
    access_token: await mint({ typ: "at", sub, role, ph, aud: RESOURCE, exp: now + AT_SECS * 1000, jti: crypto.randomUUID() }),
    token_type: "Bearer",
    expires_in: AT_SECS,
    refresh_token: await mint({ typ: "rt", sub, role, ph, cid: clientId, exp: now + RT_DAYS * 86400000, jti: crypto.randomUUID() }),
    scope: SCOPE,
  };
};
const oerr = (error: string, desc: string, status = 400) => json({ error, error_description: desc }, status);

async function readForm(req: Request): Promise<Record<string, string>> {
  const ct = req.headers.get("content-type") || "";
  const txt = await req.text();
  if (txt.length > 8000) return {};
  if (ct.includes("application/json")) { try { const o = JSON.parse(txt); return Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, String(v ?? "")])); } catch { return {}; } }
  return Object.fromEntries(new URLSearchParams(txt));
}

// ---------- endpoints OAuth ----------
const metaAS = () => ({
  issuer: BASE,
  authorization_endpoint: AUTH_PAGE,
  token_endpoint: `${BASE}/token`,
  registration_endpoint: `${BASE}/register`,
  response_types_supported: ["code"],
  grant_types_supported: ["authorization_code", "refresh_token"],
  code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["none"],
  scopes_supported: [SCOPE],
});
const metaPR = () => ({ resource: RESOURCE, authorization_servers: [BASE], bearer_methods_supported: ["header"], scopes_supported: [SCOPE], resource_name: "FORJA" });

async function register(req: Request) {
  let b: any; try { b = JSON.parse(await req.text()); } catch { return oerr("invalid_client_metadata", "JSON inválido"); }
  const uris: string[] = Array.isArray(b?.redirect_uris) ? b.redirect_uris.map(String) : [];
  if (!uris.length || uris.length > 10) return oerr("invalid_redirect_uri", "Falta redirect_uris");
  for (const u of uris) if (!redirectOk(u)) return oerr("invalid_redirect_uri", "Esa dirección de retorno no está permitida para FORJA.");
  const name = String(b?.client_name || "Aplicación").replace(/[\u0000-\u001f<>]/g, "").slice(0, 60) || "Aplicación";
  const cid = await mint({ typ: "cid", name, uris, iat: Date.now() });
  return json({ client_id: cid, client_name: name, redirect_uris: uris, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", scope: SCOPE, client_id_issued_at: Math.floor(Date.now() / 1000) }, 201);
}

async function validarPeticion(q: Record<string, string>) {
  const c = await clientFrom(q.client_id);
  if (!c) return { error: "Aplicación no reconocida." };
  if (!redirectOk(q.redirect_uri) || !(c.uris || []).includes(q.redirect_uri)) return { error: "Dirección de retorno no válida." };
  if (q.response_type && q.response_type !== "code") return { error: "Tipo de respuesta no soportado." };
  if (q.code_challenge_method !== "S256" || !/^[A-Za-z0-9\-_]{43}$/.test(q.code_challenge || "")) return { error: "Falta PKCE (S256)." };
  if (q.resource && q.resource.replace(/\/+$/, "") !== RESOURCE && q.resource.replace(/\/+$/, "") !== BASE) return { error: "Recurso no válido." };
  if ((q.state || "").length > 500) return { error: "state demasiado largo." };
  return { client: c };
}

async function oauthInfo(url: URL) {
  const q = Object.fromEntries(url.searchParams) as Record<string, string>;
  const v: any = await validarPeticion(q);
  if (v.error) return json({ ok: false, error: v.error }, 400);
  return json({ ok: true, app: v.client.name, host: new URL(q.redirect_uri).hostname });
}

async function oauthLogin(req: Request) {
  const q = await readForm(req);
  const v: any = await validarPeticion(q);
  if (v.error) return json({ ok: false, error: v.error }, 400);
  const u = String(q.user || "").trim().toLowerCase().slice(0, 60);
  const pass = String(q.pass || "").slice(0, 200);
  if (!u || !pass) return json({ ok: false, error: "Escribe tu usuario y tu clave." }, 400);
  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "?";
  if ((await bloqueado(`mcp:u:${u}`)) || (await bloqueado(`mcp:ip:${ip}`))) return json({ ok: false, error: "Demasiados intentos. Espera 15 minutos." }, 429);
  const h = await passHashOf(pass);
  const access = (await getKv("forja-access")) || { profiles: [] };
  const profiles: any[] = access.profiles || [];
  const rv = (await getKv("forja-access-revoked")) || { ids: [] };
  let res: { sub: string; role: string } | null = null;
  const owner = profiles.find((p) => p.role === "owner");
  if (owner && u === String(owner.user).toLowerCase() && safeEq(h, String(owner.passHash))) res = { sub: "owner", role: "owner" };
  else {
    const t = (await getKv("forja-team")) || { members: [] };
    const m = (t.members || []).find((x: any) => x.user && String(x.user).toLowerCase() === u);
    if (m) { if (safeEq(h, String(m.passHash))) res = { sub: `team:${m.id}`, role: "team" }; }
    else {
      const p = profiles.find((x) => x.role !== "owner" && String(x.user).toLowerCase() === u);
      if (p && safeEq(h, String(p.passHash)) && !(rv.ids || []).includes(p.id)) res = { sub: p.id, role: "athlete" };
    }
  }
  if (!res) { await falla(`mcp:u:${u}`); await falla(`mcp:ip:${ip}`); return json({ ok: false, error: "Usuario o clave incorrectos." }, 401); }
  await sb.from("forja_login_fail").delete().eq("ident", `mcp:u:${u}`);
  const idn = await identity(res.sub, res.role);
  if (!idn.ok) return json({ ok: false, error: "Cuenta no disponible." }, 403);
  const code = await mint({ typ: "code", jti: crypto.randomUUID(), sub: res.sub, role: res.role, ph: idn.ph, cid: q.client_id, ru: q.redirect_uri, cc: q.code_challenge, exp: Date.now() + CODE_SECS * 1000 });
  const red = new URL(q.redirect_uri);
  red.searchParams.set("code", code);
  if (q.state) red.searchParams.set("state", q.state);
  return json({ ok: true, redirect: red.toString() });
}

async function token(req: Request) {
  const f = await readForm(req);
  if (f.grant_type === "authorization_code") {
    const c = await open(f.code, "code");
    if (!c) return oerr("invalid_grant", "Código inválido o vencido.");
    if (c.cid !== f.client_id || c.ru !== f.redirect_uri) return oerr("invalid_grant", "El código no corresponde a esta aplicación.");
    if (!(await pkceOk(f.code_verifier || "", c.cc))) return oerr("invalid_grant", "PKCE incorrecto.");
    const { error } = await sb.from("forja_mcp_codes").insert({ jti: c.jti, exp: c.exp });
    if (error) return oerr("invalid_grant", "Ese código ya se usó.");
    const idn = await identity(c.sub, c.role);
    if (!idn.ok || idn.ph !== c.ph) return oerr("invalid_grant", "Cuenta no disponible.");
    return json(await issueTokens(c.sub, c.role, c.ph, c.cid));
  }
  if (f.grant_type === "refresh_token") {
    const r = await open(f.refresh_token, "rt");
    if (!r) return oerr("invalid_grant", "Token de renovación inválido o vencido.");
    if (f.client_id && f.client_id !== r.cid) return oerr("invalid_grant", "Token de otra aplicación.");
    const idn = await identity(r.sub, r.role);
    if (!idn.ok || idn.ph !== r.ph) return oerr("invalid_grant", "Cuenta no disponible o clave cambiada.");
    return json(await issueTokens(r.sub, r.role, r.ph, r.cid));
  }
  return oerr("unsupported_grant_type", "Solo authorization_code y refresh_token.");
}

// ---------- herramientas ----------
const norm = (s: unknown) => String(s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
const num = (v: unknown) => { const n = parseFloat(String(v ?? "").replace(",", ".")); return isFinite(n) ? n : 0; };
const r1 = (n: number) => Math.round(n * 10) / 10;
const clip = (s: unknown, n: number) => String(s ?? "").replace(/[\u0000-\u001f]+/g, " ").slice(0, n);
const esCalent = (t: unknown) => /warm|calent/i.test(String(t || ""));
const e1rm = (w: number, r: number) => (r <= 0 || w <= 0 ? 0 : r === 1 ? w : w * (1 + r / 30));

type Ctx = { role: string; sub: string };
type Tool = { name: string; title: string; description: string; inputSchema: any; annotations: any; run: (a: any, c: Ctx) => Promise<unknown> };

const esCoach = (c: Ctx) => c.role === "owner" || c.role === "team";
async function perfiles(): Promise<any[]> { const a = (await getKv("forja-access")) || { profiles: [] }; return (a.profiles || []).filter((p: any) => p.role !== "owner"); }
// Resuelve a QUIÉN se refiere la llamada. Atleta: siempre él mismo (se ignora cualquier parámetro).
async function objetivo(a: any, c: Ctx): Promise<{ id: string; name: string }> {
  if (!esCoach(c)) {
    const p = (await perfiles()).find((x) => x.id === c.sub);
    return { id: c.sub, name: p?.name || "Tú" };
  }
  const q = String(a?.alumno || "").trim();
  if (!q) throw new Error("Indica el alumno (id o nombre). Usa forja_alumnos para ver la lista.");
  const rv = (await getKv("forja-access-revoked")) || { ids: [] };
  const lista = (await perfiles()).filter((p) => !(rv.ids || []).includes(p.id));
  const exacto = lista.find((p) => p.id === q);
  if (exacto) return { id: exacto.id, name: exacto.name };
  const nq = norm(q);
  const m = lista.filter((p) => norm(p.name).includes(nq) || norm(p.user) === nq);
  if (m.length === 1) return { id: m[0].id, name: m[0].name };
  if (m.length > 1) throw new Error(`Hay varios alumnos que coinciden: ${m.map((x) => x.name).join(", ")}. Sé más específico.`);
  throw new Error("No encontré a ese alumno. Usa forja_alumnos.");
}
const loadHistory = async (id: string) => (await getKv(`forja-history:${id}`)) || {};
const loadPlan = async (id: string) => (await getKv(`forja-plan:${id}`)) || {};
const ALUMNO_PROP = { alumno: { type: "string", description: "Solo para coach: id o nombre del alumno (ver forja_alumnos). Los atletas no lo usan: siempre ven sus propios datos." } };
const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

function sesionesLista(h: any) {
  return (h.sessions || []).filter((s: any) => s && s.date).slice().sort((a: any, b: any) => +new Date(b.date) - +new Date(a.date));
}

const TOOLS: Tool[] = [
  {
    name: "forja_alumnos", title: "Lista de alumnos", annotations: RO,
    description: "SOLO COACH. Lista las cuentas de alumnos de FORJA (id, nombre, usuario, rol). No incluye claves.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: async (_a, c) => {
      if (!esCoach(c)) throw new Error("Solo el coach puede listar alumnos.");
      const rv = (await getKv("forja-access-revoked")) || { ids: [] };
      return (await perfiles()).filter((p) => !(rv.ids || []).includes(p.id)).map((p) => ({ id: p.id, nombre: p.name, usuario: p.user, rol: p.role, creado: p.createdAt }));
    },
  },
  {
    name: "forja_resumen", title: "Resumen de entrenamiento", annotations: RO,
    description: "Resumen del atleta: sesiones en las últimas 4 semanas, volumen semanal, última sesión, peso corporal y medidas más recientes.",
    inputSchema: { type: "object", properties: { ...ALUMNO_PROP }, additionalProperties: false },
    run: async (a, c) => {
      const t = await objetivo(a, c); const h = await loadHistory(t.id);
      const ses = sesionesLista(h); const now = Date.now();
      const semanas: Record<string, { sesiones: number; volumen_kg: number }> = {};
      let n28 = 0;
      for (const s of ses) {
        const d = +new Date(s.date); if (now - d > 28 * 86400000) continue; n28++;
        const w = Math.floor((now - d) / (7 * 86400000)); const k = w === 0 ? "esta semana" : `hace ${w} sem`;
        (semanas[k] ||= { sesiones: 0, volumen_kg: 0 }); semanas[k].sesiones++; semanas[k].volumen_kg += Math.round(num(s.volume));
      }
      const bw = (h.bodyweight || []).slice(-8).map((x: any) => ({ fecha: String(x.date || "").slice(0, 10), kg: num(x.kg) }));
      const med = (h.measurements || []).slice(-1)[0];
      return {
        alumno: t.name, sesiones_totales: ses.length, sesiones_ultimas_4_semanas: n28, volumen_por_semana: semanas,
        ultima_sesion: ses[0] ? { fecha: ses[0].date, dia: clip(ses[0].dayName, 80), volumen_kg: Math.round(num(ses[0].volume)), series: `${ses[0].setsDone}/${ses[0].setsTotal}`, minutos: ses[0].durationMin } : null,
        peso_corporal_reciente: bw, ultimas_medidas: med ? { fecha: String(med.date || "").slice(0, 10), valores: med.values } : null,
      };
    },
  },
  {
    name: "forja_sesiones", title: "Sesiones recientes", annotations: RO,
    description: "Últimas sesiones de entrenamiento (más recientes primero). Con detalle=true incluye los ejercicios y las series (kg × reps, RIR) de cada una.",
    inputSchema: { type: "object", properties: { ...ALUMNO_PROP, limite: { type: "integer", minimum: 1, maximum: 30, description: "Cuántas sesiones (por defecto 10)." }, detalle: { type: "boolean", description: "Incluir series por ejercicio." } }, additionalProperties: false },
    run: async (a, c) => {
      const t = await objetivo(a, c); const h = await loadHistory(t.id);
      const lim = Math.min(Math.max(parseInt(a?.limite) || 10, 1), 30);
      const ses = sesionesLista(h).slice(0, lim);
      const byEx: Record<string, any[]> = h.byEx || {};
      const porSesion: Record<string, any[]> = {};
      if (a?.detalle) for (const arr of Object.values(byEx)) for (const e of arr || []) if (e && e.sessionId) (porSesion[e.sessionId] ||= []).push(e);
      return {
        alumno: t.name,
        sesiones: ses.map((s: any) => ({
          fecha: s.date, dia: clip(s.dayName, 80), volumen_kg: Math.round(num(s.volume)), series: `${s.setsDone}/${s.setsTotal}`, minutos: s.durationMin,
          ...(a?.detalle ? { ejercicios: (porSesion[s.id] || []).map((e: any) => ({ ejercicio: clip(e.exName, 80), series: (e.sets || []).filter((x: any) => x.done).map((x: any) => ({ kg: num(x.weight), reps: num(x.reps), rir: x.rir === "" || x.rir == null ? null : num(x.rir), tipo: x.type || "normal" })) })) } : {}),
        })),
      };
    },
  },
  {
    name: "forja_progreso_ejercicio", title: "Progreso de un ejercicio", annotations: RO,
    description: "Evolución de un ejercicio en el tiempo: mejor serie, 1RM estimado (Epley), volumen y series de cada sesión. Busca por nombre (ej. 'press inclinado', 'remo t'). Si hay varios ejercicios parecidos, devuelve cuáles.",
    inputSchema: { type: "object", properties: { ...ALUMNO_PROP, ejercicio: { type: "string", description: "Nombre o parte del nombre del ejercicio." }, limite: { type: "integer", minimum: 1, maximum: 40, description: "Cuántas sesiones, por defecto 12." } }, required: ["ejercicio"], additionalProperties: false },
    run: async (a, c) => {
      const t = await objetivo(a, c); const h = await loadHistory(t.id);
      const q = norm(a?.ejercicio); if (!q) throw new Error("Indica el ejercicio.");
      const toks = q.split(" ").filter(Boolean);
      const grupos: Record<string, any[]> = {};
      for (const arr of Object.values((h.byEx || {}) as Record<string, any[]>)) for (const e of arr || []) {
        const nm = norm(e?.exName); if (!nm) continue;
        if (toks.every((tk) => nm.includes(tk))) (grupos[clip(e.exName, 80)] ||= []).push(e);
      }
      const nombres = Object.keys(grupos);
      if (!nombres.length) return { alumno: t.name, encontrado: false, mensaje: "No hay registros de ese ejercicio." };
      const lim = Math.min(Math.max(parseInt(a?.limite) || 12, 1), 40);
      return {
        alumno: t.name, nota: "Pesos en kg; en ejercicios unilaterales el peso es por lado.",
        ejercicios: nombres.slice(0, 5).map((nm) => ({
          ejercicio: nm,
          sesiones: grupos[nm].slice().sort((x, y) => +new Date(y.date) - +new Date(x.date)).slice(0, lim).map((e) => {
            const sets = (e.sets || []).filter((s: any) => s.done && !esCalent(s.type) && num(s.weight) > 0 && num(s.reps) > 0);
            let best: any = null; let vol = 0;
            for (const s of sets) { const w = num(s.weight), r = num(s.reps); vol += w * r; if (!best || e1rm(w, r) > e1rm(best.w, best.r)) best = { w, r }; }
            return { fecha: String(e.date || "").slice(0, 10), series_efectivas: sets.length, mejor_serie: best ? `${best.w} kg × ${best.r}` : null, rm_estimado_kg: best ? r1(e1rm(best.w, best.r)) : null, volumen_kg: Math.round(vol) };
          }),
        })),
      };
    },
  },
  {
    name: "forja_plan", title: "Plan de entrenamiento y nutrición", annotations: RO,
    description: "Rutina actual (días, ejercicios, series, repeticiones objetivo, RIR, descanso) y metas de nutrición (kcal y macros).",
    inputSchema: { type: "object", properties: { ...ALUMNO_PROP, rutina: { type: "string", description: "Filtra por nombre de rutina (opcional)." } }, additionalProperties: false },
    run: async (a, c) => {
      const t = await objetivo(a, c); const p = await loadPlan(t.id);
      const rf = norm(a?.rutina);
      const dias = (p.days || []).filter((d: any) => !rf || norm(d.routine).includes(rf) || norm(d.name).includes(rf));
      const out = dias.slice(0, 40).map((d: any) => ({
        id: d.id, dia: clip(d.name, 80), rutina: clip(d.routine, 60),
        ejercicios: (d.exs || []).slice(0, 25).map((e: any) => ({
          ejercicio: clip(e.name, 80), musculo: clip(e.muscle, 40), descanso_seg: num(e.rest) || undefined,
          series: (e.sets || []).map((s: any) => ({ tipo: s.type || "normal", reps: s.repsT, rir: s.rirT })),
        })),
      }));
      const n = p.nutrition || {};
      return { alumno: t.name, total_dias_en_plan: (p.days || []).length, dias_mostrados: out.length, dias: out, nutricion: { kcal: n.kcal, proteina_g: n.p, carbos_g: n.c, grasas_g: n.f, comidas: (n.meals || []).length, suplementos: (n.supplements || []).map((s: any) => clip(s.name, 60)).slice(0, 30) } };
    },
  },
  {
    name: "forja_peso_y_medidas", title: "Peso corporal y medidas", annotations: RO,
    description: "Serie de peso corporal (kg) y medidas corporales registradas, de la más reciente hacia atrás.",
    inputSchema: { type: "object", properties: { ...ALUMNO_PROP, limite: { type: "integer", minimum: 1, maximum: 60 } }, additionalProperties: false },
    run: async (a, c) => {
      const t = await objetivo(a, c); const h = await loadHistory(t.id); const lim = Math.min(Math.max(parseInt(a?.limite) || 20, 1), 60);
      return {
        alumno: t.name,
        peso_kg: (h.bodyweight || []).slice(-lim).reverse().map((x: any) => ({ fecha: String(x.date || "").slice(0, 10), kg: num(x.kg) })),
        medidas: (h.measurements || []).slice(-Math.min(lim, 20)).reverse().map((x: any) => ({ fecha: String(x.date || "").slice(0, 10), valores: x.values })),
      };
    },
  },
  {
    name: "forja_crear_rutina", title: "Guardar una rutina nueva en FORJA",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: "AGREGA un día de entrenamiento nuevo al plan (no borra ni modifica nada existente). El atleta lo verá en Entrenar con el nombre indicado. Máx. 12 ejercicios y 10 series por ejercicio. Pide siempre confirmación al usuario antes de guardar.",
    inputSchema: {
      type: "object",
      properties: {
        ...ALUMNO_PROP,
        nombre: { type: "string", description: "Nombre del día, ej. 'Torso A'." },
        rutina: { type: "string", description: "Nombre del bloque/rutina que lo agrupa (por defecto 'Rutina IA')." },
        ejercicios: { type: "array", minItems: 1, maxItems: 12, items: { type: "object", properties: {
          nombre: { type: "string" }, series: { type: "integer", minimum: 1, maximum: 10 }, reps: { type: "string", description: "Objetivo, ej. '8-10'." },
          rir: { type: "string", description: "Repeticiones en reserva objetivo, ej. '2'." }, descanso_seg: { type: "integer", minimum: 0, maximum: 600 }, musculo: { type: "string" }, notas: { type: "string" },
        }, required: ["nombre", "series"], additionalProperties: false } },
      },
      required: ["nombre", "ejercicios"], additionalProperties: false,
    },
    run: async (a, c) => {
      const t = await objetivo(a, c);
      const nombre = clip(a?.nombre, 60).trim(); if (!nombre) throw new Error("Falta el nombre del día.");
      const exs = Array.isArray(a?.ejercicios) ? a.ejercicios : [];
      if (!exs.length || exs.length > 12) throw new Error("Entre 1 y 12 ejercicios.");
      const uid = () => crypto.randomUUID().replace(/-/g, "").slice(0, 10);
      const dia = {
        id: uid(), name: nombre, routine: clip(a?.rutina, 60).trim() || "Rutina IA", origen: "mcp", creado: new Date().toISOString(),
        exs: exs.map((e: any) => {
          const nm = clip(e?.nombre, 80).trim(); if (!nm) throw new Error("Hay un ejercicio sin nombre.");
          const ns = Math.min(Math.max(parseInt(e?.series) || 0, 1), 10);
          const reps = clip(e?.reps, 12).trim() || "8-12", rir = clip(e?.rir, 4).trim() || "2";
          return {
            id: uid(), name: nm, muscle: clip(e?.musculo, 40), notes: clip(e?.notas, 300), rest: Math.min(Math.max(parseInt(e?.descanso_seg) || 90, 0), 600),
            sets: Array.from({ length: ns }, () => ({ id: uid(), type: "normal", repsT: reps, rirT: rir, pct: 0 })),
          };
        }),
      };
      const plan = await loadPlan(t.id);
      if (JSON.stringify(plan).length > 6_000_000) throw new Error("El plan es demasiado grande para modificarlo desde aquí.");
      const antes = (plan.days || []).length;
      const nuevo = { ...plan, days: [...(plan.days || []), dia], updatedAt: new Date().toISOString() };
      const err = await setKv(`forja-plan:${t.id}`, nuevo);
      if (err) throw new Error("No se pudo guardar.");
      return { ok: true, alumno: t.name, dia_creado: { id: dia.id, nombre: dia.name, rutina: dia.routine, ejercicios: dia.exs.length }, dias_antes: antes, dias_ahora: antes + 1, aviso: "Si la app está abierta con el plan viejo, recarga FORJA para verlo." };
    },
  },
];

// ---------- MCP (Streamable HTTP, respuestas JSON) ----------
const ORIGINS_OK = [/^https:\/\/([a-z0-9-]+\.)*claude\.ai$/, /^https:\/\/([a-z0-9-]+\.)*claude\.com$/, /^https:\/\/([a-z0-9-]+\.)*chatgpt\.com$/, /^https:\/\/([a-z0-9-]+\.)*openai\.com$/, /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/];
const unauthorized = (desc = "Inicia sesión en FORJA para usar el conector.") =>
  json({ error: "unauthorized", error_description: desc }, 401, { "WWW-Authenticate": `Bearer realm="FORJA", resource_metadata="${BASE}/.well-known/oauth-protected-resource", scope="${SCOPE}"` });
const rpcErr = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

async function rpc(m: any, ctx: Ctx): Promise<any | null> {
  if (!m || m.jsonrpc !== "2.0" || typeof m.method !== "string") return rpcErr(m?.id, -32600, "Petición inválida");
  const isNotif = m.id === undefined || m.id === null;
  switch (m.method) {
    case "initialize": {
      const want = String(m.params?.protocolVersion || "");
      return { jsonrpc: "2.0", id: m.id, result: { protocolVersion: PROTOCOLS.includes(want) ? want : PROTOCOLS[0], capabilities: { tools: { listChanged: false } }, serverInfo: { name: "forja", title: "FORJA", version: "1.0.0" },
        instructions: "FORJA: coaching de culturismo. Usa las herramientas para leer entrenamientos, progreso, peso y plan del atleta. Los datos son privados: no los compartas fuera de esta conversación. Antes de guardar una rutina con forja_crear_rutina, muéstrala y pide confirmación." } };
    }
    case "ping": return { jsonrpc: "2.0", id: m.id, result: {} };
    case "tools/list": {
      const coach = esCoach(ctx);
      return { jsonrpc: "2.0", id: m.id, result: { tools: TOOLS.filter((t) => coach || t.name !== "forja_alumnos").map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: coach ? t.inputSchema : stripAlumno(t.inputSchema), annotations: t.annotations })) } };
    }
    case "resources/list": return { jsonrpc: "2.0", id: m.id, result: { resources: [] } };
    case "prompts/list": return { jsonrpc: "2.0", id: m.id, result: { prompts: [] } };
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === m.params?.name);
      if (!tool) return rpcErr(m.id, -32602, "Herramienta desconocida");
      try {
        const out = await tool.run(m.params?.arguments || {}, ctx);
        let text = JSON.stringify(out);
        if (text.length > 60000) text = text.slice(0, 60000) + "…[recortado]";
        return { jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text }] } };
      } catch (e) {
        return { jsonrpc: "2.0", id: m.id, result: { isError: true, content: [{ type: "text", text: String((e as Error)?.message || e).slice(0, 400) }] } };
      }
    }
    default:
      if (m.method.startsWith("notifications/") || isNotif) return null;
      return rpcErr(m.id, -32601, "Método no soportado");
  }
}
function stripAlumno(s: any) { const o = JSON.parse(JSON.stringify(s)); if (o.properties) delete o.properties.alumno; return o; }

async function mcp(req: Request) {
  const org = req.headers.get("origin");
  if (org && !ORIGINS_OK.some((r) => r.test(org))) return json({ error: "origen no permitido" }, 403);
  const auth = req.headers.get("authorization") || "";
  const m = auth.match(/^Bearer\s+(\S+)$/i);
  const at = m ? await open(m[1], "at") : null;
  if (!at || at.aud !== RESOURCE) return unauthorized();
  const idn = await identity(at.sub, at.role);
  if (!idn.ok || idn.ph !== at.ph) return unauthorized("La cuenta ya no tiene acceso. Vuelve a conectar el conector.");
  if (req.method === "GET") return new Response(null, { status: 405, headers: { ...CORS, Allow: "POST" } });
  if (req.method === "DELETE") return new Response(null, { status: 200, headers: CORS });
  if (req.method !== "POST") return new Response(null, { status: 405, headers: { ...CORS, Allow: "POST" } });
  const raw = await req.text();
  if (raw.length > 200_000) return json(rpcErr(null, -32600, "Petición demasiado grande"), 413);
  let body: any; try { body = JSON.parse(raw); } catch { return json(rpcErr(null, -32700, "JSON inválido"), 400); }
  const ctx = { role: at.role, sub: at.sub };
  if (Array.isArray(body)) {
    if (!body.length || body.length > 20) return json(rpcErr(null, -32600, "Lote inválido"), 400);
    const out = (await Promise.all(body.map((x) => rpc(x, ctx)))).filter(Boolean);
    return out.length ? json(out) : new Response(null, { status: 202, headers: CORS });
  }
  const out = await rpc(body, ctx);
  return out ? json(out) : new Response(null, { status: 202, headers: CORS });
}

// ---------- enrutador ----------
export async function handle(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const url = new URL(req.url);
  let path = url.pathname; const ix = path.indexOf(FN_PREFIX + "/"); if (ix >= 0) path = path.slice(ix + FN_PREFIX.length); else if (path === FN_PREFIX) path = "/"; path = path.replace(/\/+$/, "") || "/";
  try {
    if (req.method === "GET" && (path === "/.well-known/oauth-protected-resource" || path === "/.well-known/oauth-protected-resource/mcp")) return json(metaPR());
    if (req.method === "GET" && (path === "/.well-known/oauth-authorization-server" || path === "/.well-known/openid-configuration")) return json(metaAS());
    if (req.method === "POST" && path === "/register") return await register(req);
    if (req.method === "GET" && path === "/oauth/info") return await oauthInfo(url);
    if (req.method === "POST" && path === "/oauth/login") return await oauthLogin(req);
    if (req.method === "POST" && path === "/token") return await token(req);
    if (path === "/mcp") return await mcp(req);
    return json({ error: "no encontrado" }, 404);
  } catch (e) {
    console.error(e);
    return json({ error: "error interno" }, 500);
  }
}
if (typeof Deno !== "undefined" && (Deno as any).serve) (Deno as any).serve(handle);
