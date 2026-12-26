// athletedata: puente entre FORJA y athletedata (Garmin, Apple Health, etc.) por su servidor MCP.
// Conexión por inicio de sesión (OAuth 2.1 + PKCE, cliente público, SOLO lectura: mcp:read).
// Acciones de la app: start / callback / status / sync / disconnect (exigen sesión de forja-gw,
// salvo callback que se valida con el `state` de un solo uso). `cron` (cada minuto, pg_cron) exige
// la cabecera x-cron-secret = forja_secret.athletedata_cron.
// Deja lo traído en forja_kv `forja-athletedata:<id>` y la app lo mezcla en el historial.
import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const sb = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

const ISSUER = "https://www.athletedata.health";
const AUTH_URL = `${ISSUER}/oauth/authorize`;
const TOKEN_URL = `${ISSUER}/api/oauth/token`;
const REG_URL = `${ISSUER}/api/oauth/register`;
const REVOKE_URL = `${ISSUER}/api/oauth/revoke`;
const MCP_URL = "https://mcp.athletedata.health/mcp";
const SCOPE = "mcp:read";
const DIA = 86400000;
const MAX_DIAS = 120;
const ORIGENES = new Set([
  "https://rutinajcv.javiercorralv.workers.dev",
  "https://www.forjabodybuilding.com",
  "https://forjabodybuilding.com",
  "https://rutinajcvfinal.netlify.app",
]);

// ---- verificación del token de FORJA (mismo secreto que forja-gw) ----
const _enc = new TextEncoder();
let _HK: CryptoKey | null = null;
async function _hk() {
  if (_HK) return _HK;
  const { data } = await sb.from("forja_secret").select("value").eq("name", "gw_hmac").maybeSingle();
  if (!data) throw new Error("sin secreto");
  _HK = await crypto.subtle.importKey("raw", _enc.encode(data.value), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return _HK;
}
const _unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
async function forjaAuth(req: Request): Promise<{ sub: string; role: string } | null> {
  const tok = req.headers.get("x-forja-token");
  if (!tok) return null;
  const [body, sig] = tok.split(".");
  if (!body || !sig) return null;
  try {
    if (!(await crypto.subtle.verify("HMAC", await _hk(), _unb64u(sig), _enc.encode(body)))) return null;
    const p = JSON.parse(new TextDecoder().decode(_unb64u(body)));
    if (!p || !(p.exp > Date.now())) return null;
    return { sub: p.sub, role: p.role };
  } catch { return null; }
}
async function cronOk(req: Request) {
  const h = req.headers.get("x-cron-secret") || "";
  if (!h) return false;
  const { data } = await sb.from("forja_secret").select("value").eq("name", "athletedata_cron").maybeSingle();
  return !!data && data.value === h;
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-forja-token, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...CORS } });

type Cuenta = {
  student_id: string; client_id: string; redirect_uri: string; access_token: string; refresh_token: string | null;
  expires_at: string; last_sync_at: string | null;
};

// ---------- PKCE ----------
const b64u = (u8: Uint8Array) => btoa(String.fromCharCode(...u8)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const aleatorio = (n: number) => b64u(crypto.getRandomValues(new Uint8Array(n)));
async function desafio(verifier: string) {
  return b64u(new Uint8Array(await crypto.subtle.digest("SHA-256", _enc.encode(verifier))));
}

// ---------- tokens ----------
async function pedirToken(params: Record<string, string>) {
  const res = await fetch(TOKEN_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: new URLSearchParams(params) });
  const txt = await res.text();
  if (!res.ok) throw new Error(`token ${res.status}: ${txt.slice(0, 200)}`);
  return JSON.parse(txt) as { access_token: string; refresh_token?: string; expires_in?: number };
}
async function vigente(acc: Cuenta): Promise<Cuenta> {
  if (new Date(acc.expires_at).getTime() - Date.now() > 120000) return acc;
  if (!acc.refresh_token) throw new Error("La sesión venció: vuelve a conectar athletedata.");
  const t = await pedirToken({ grant_type: "refresh_token", refresh_token: acc.refresh_token, client_id: acc.client_id });
  const nuevo = {
    access_token: t.access_token,
    refresh_token: t.refresh_token || acc.refresh_token,
    expires_at: new Date(Date.now() + (t.expires_in || 3600) * 1000).toISOString(),
    updated_at: new Date().toISOString(),
  };
  const { error } = await sb.from("forja_athletedata_accounts").update(nuevo).eq("student_id", acc.student_id);
  if (error) throw error;
  return { ...acc, ...nuevo };
}

// ---------- cliente MCP (streamable HTTP, JSON-RPC) ----------
function leerRespuesta(txt: string, tipo: string, id: number) {
  if (tipo.includes("text/event-stream")) {
    let ultimo: any = null;
    for (const linea of txt.split(/\r?\n/)) {
      if (!linea.startsWith("data:")) continue;
      try { const j = JSON.parse(linea.slice(5).trim()); if (j && (j.id === id || ultimo === null)) ultimo = j; } catch { /* sigue */ }
    }
    return ultimo;
  }
  try { return JSON.parse(txt); } catch { return null; }
}
class Mcp {
  sid = ""; n = 0;
  constructor(public token: string) {}
  async rpc(method: string, params: unknown, notificacion = false) {
    const id = notificacion ? undefined : ++this.n;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`, "Content-Type": "application/json",
      Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18",
    };
    if (this.sid) headers["Mcp-Session-Id"] = this.sid;
    const res = await fetch(MCP_URL, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", ...(id ? { id } : {}), method, params }) });
    const s = res.headers.get("mcp-session-id"); if (s) this.sid = s;
    const txt = await res.text();
    if (!res.ok) throw new Error(`mcp ${method} ${res.status}: ${txt.slice(0, 200)}`);
    if (notificacion) return null;
    const j = leerRespuesta(txt, res.headers.get("content-type") || "", id!);
    if (!j) throw new Error(`mcp ${method}: respuesta ilegible`);
    if (j.error) throw new Error(`mcp ${method}: ${JSON.stringify(j.error).slice(0, 200)}`);
    return j.result;
  }
  async iniciar() {
    await this.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "FORJA", version: "1" } });
    try { await this.rpc("notifications/initialized", {}, true); } catch { /* servidores sin estado */ }
  }
  async herramienta(nombre: string, args: Record<string, unknown>) {
    const r = await this.rpc("tools/call", { name: nombre, arguments: args });
    const txt = (r?.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
    if (r?.isError) throw new Error(`${nombre}: ${txt.slice(0, 200)}`);
    try { return JSON.parse(txt); } catch { throw new Error(`${nombre}: respuesta no JSON`); }
  }
}

// ---------- mapeo a los registros de FORJA ----------
const r2 = (x: number) => Math.round(x * 100) / 100;
const num = (x: unknown): number | null => (typeof x === "number" && isFinite(x) ? x : null);
const fechaDia = (dia: string) => `${dia}T12:00:00.000Z`;
const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);

async function traerDiarias(m: Mcp, desde: string, hasta: string) {
  const filas: any[] = [];
  let cursor = "";
  for (let i = 0; i < 8; i++) {
    const j = await m.herramienta("get_daily_metrics", { start: desde, end: hasta, ...(cursor ? { cursor } : {}) });
    filas.push(...(j.rows || []));
    cursor = j.next_cursor || "";
    if (!cursor) break;
  }
  return filas;
}
function mapear(filas: any[], noches: any[]) {
  const physio: any[] = [], steps: any[] = [], bodyweight: any[] = [], sleep: any[] = [];
  for (const f of filas) {
    if (!f?.date) continue;
    const dia = String(f.date).slice(0, 10);
    const p: any = { date: fechaDia(dia), source: "athletedata" };
    const rhr = num(f.restingHr), hrv = num(f.hrv), rec = num(f.readinessScore) ?? num(f.recoveryScore);
    if (rhr != null) p.restingHr = Math.round(rhr);
    if (hrv != null) p.hrv = r2(hrv);
    if (rec != null) p.recovery = Math.round(rec);
    if (Object.keys(p).length > 2) physio.push(p);
    const st = num(f.steps);
    if (st != null && st > 0) steps.push({ date: fechaDia(dia), count: Math.round(st), source: "athletedata" });
    const w = num(f.weight);
    if (w != null && w > 20) bodyweight.push({ date: fechaDia(dia), kg: r2(w), source: "athletedata" });
  }
  for (const n of noches) {
    if (!n?.date) continue;
    const asleep = num(n.asleep_min);
    if (!asleep) continue;
    const dia = String(n.date).slice(0, 10);
    const s: any = { date: fechaDia(dia), source: "athletedata", hours: r2(asleep / 60) };
    const campos: [string, string][] = [["deep_min", "deepMin"], ["light_min", "lightMin"], ["rem_min", "remMin"], ["awake_min", "awakeMin"],
      ["in_bed_min", "inBedMin"], ["sleep_debt_min", "debtMin"], ["efficiency_pct", "efficiencyPct"]];
    for (const [a, b] of campos) { const v = num(n[a]); if (v != null) s[b] = Math.round(v); }
    const rr = num(n.respiratory_rate); if (rr != null) s.respRate = r2(rr);
    sleep.push(s);
  }
  return { physio, steps, bodyweight, sleep };
}
const unir = (prev: any[], nuevo: any[]) => {
  const m = new Map<string, any>();
  (prev || []).forEach((x) => m.set(String(x.date).slice(0, 10), x));
  nuevo.forEach((x) => { const k = String(x.date).slice(0, 10); m.set(k, { ...(m.get(k) || {}), ...x }); });
  const corte = new Date(Date.now() - MAX_DIAS * DIA).toISOString();
  return [...m.values()].filter((x) => x.date >= corte).sort((a, b) => (a.date < b.date ? -1 : 1));
};

async function sincronizar(acc0: Cuenta, dias: number) {
  try {
    const acc = await vigente(acc0);
    const m = new Mcp(acc.access_token);
    await m.iniciar();
    const hasta = ymd(Date.now() + DIA), desde = ymd(Date.now() - (dias + 1) * DIA);
    const filas = await traerDiarias(m, desde, ymd(Date.now()));
    let noches: any[] = [];
    try { noches = (await m.herramienta("get_sleep", { start: desde, end: ymd(Date.now()) })).nights || []; } catch (e) { console.error("sueño", e); }
    const nuevo = mapear(filas, noches);
    const key = `forja-athletedata:${acc.student_id}`;
    const { data: fila } = await sb.from("forja_kv").select("value").eq("key", key).maybeSingle();
    const prev = fila?.value || {};
    const valor = {
      v: 1, u: Date.now(),
      physio: unir(prev.physio, nuevo.physio), sleep: unir(prev.sleep, nuevo.sleep),
      steps: unir(prev.steps, nuevo.steps), bodyweight: unir(prev.bodyweight, nuevo.bodyweight),
    };
    await sb.from("forja_kv").upsert({ key, value: valor });
    await sb.from("forja_athletedata_accounts").update({ last_sync_at: new Date().toISOString(), last_error: null }).eq("student_id", acc.student_id);
    void hasta;
    return { physio: nuevo.physio.length, sleep: nuevo.sleep.length, steps: nuevo.steps.length, bodyweight: nuevo.bodyweight.length };
  } catch (e) {
    const msg = String((e as Error)?.message || e).slice(0, 500);
    await sb.from("forja_athletedata_accounts").update({ last_error: msg }).eq("student_id", acc0.student_id);
    throw e;
  }
}

async function cuentaDe(studentId: string): Promise<Cuenta | null> {
  const { data } = await sb.from("forja_athletedata_accounts").select("*").eq("student_id", studentId).maybeSingle();
  return (data as Cuenta) || null;
}
async function existeAlumno(studentId: string) {
  const { data } = await sb.from("forja_kv").select("value").eq("key", "forja-roster").maybeSingle();
  const alumnos = (data?.value?.students || []) as { id: string }[];
  return alumnos.some((a) => a.id === studentId);
}

// ---------- entrada ----------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return json({ error: "método" }, 405);
  let b: any; try { b = await req.json(); } catch { return json({ error: "json" }, 400); }
  const studentId = String(b?.studentId || "");

  try {
    if (b.action === "cron") {
      if (!(await cronOk(req))) return json({ error: "denegado" }, 403);
      const { data } = await sb.from("forja_athletedata_accounts").select("*");
      const out: Record<string, unknown> = {};
      await Promise.all((data || []).map(async (a: any) => {
        try { out[a.student_id] = await sincronizar(a as Cuenta, 2); } catch (e) { out[a.student_id] = String((e as Error)?.message || e).slice(0, 120); }
      }));
      return json({ ok: true, out });
    }

    if (b.action === "callback") {
      const state = String(b?.state || ""), code = String(b?.code || "");
      if (!state || !code) return json({ error: "faltan code/state" }, 400);
      const { data: st } = await sb.from("forja_athletedata_states").delete().eq("state", state).select("*").maybeSingle();
      if (!st || new Date(st.expires_at).getTime() < Date.now()) return json({ error: "El enlace venció. Vuelve a conectar desde Dispositivos." }, 400);
      const t = await pedirToken({ grant_type: "authorization_code", code, redirect_uri: st.redirect_uri, client_id: st.client_id, code_verifier: st.verifier });
      const fila = {
        student_id: st.student_id, client_id: st.client_id, redirect_uri: st.redirect_uri,
        access_token: t.access_token, refresh_token: t.refresh_token || null,
        expires_at: new Date(Date.now() + (t.expires_in || 3600) * 1000).toISOString(),
        connected_at: new Date().toISOString(), updated_at: new Date().toISOString(), last_error: null,
      };
      const { error } = await sb.from("forja_athletedata_accounts").upsert(fila, { onConflict: "student_id" });
      if (error) throw error;
      let resumen = null, aviso = null;
      try { resumen = await sincronizar(fila as unknown as Cuenta, 60); } catch (e) { aviso = String((e as Error)?.message || e).slice(0, 300); console.error("sync inicial", e); }
      return json({ ok: true, studentId: st.student_id, resumen, aviso });
    }

    const who = await forjaAuth(req);
    if (!who) return json({ error: "sesión" }, 401);
    if (who.role === "athlete" && studentId !== who.sub) return json({ error: "denegado" }, 403);

    if (b.action === "start") {
      if (!studentId || !(await existeAlumno(studentId))) return json({ error: "alumno desconocido" }, 404);
      const origen = String(b?.origin || "");
      if (!ORIGENES.has(origen)) return json({ error: "origen no permitido" }, 400);
      const redirect = `${origen}/athletedata`;
      const reg = await fetch(REG_URL, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ client_name: "FORJA", redirect_uris: [redirect], grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"], token_endpoint_auth_method: "none", scope: SCOPE }) });
      const rt = await reg.text();
      if (!reg.ok) return json({ error: `registro ${reg.status}: ${rt.slice(0, 200)}` }, 502);
      const clientId = JSON.parse(rt).client_id as string;
      if (!clientId) return json({ error: "athletedata no devolvió client_id" }, 502);
      const state = aleatorio(24), verifier = aleatorio(48);
      await sb.from("forja_athletedata_states").delete().lt("expires_at", new Date().toISOString());
      await sb.from("forja_athletedata_states").insert({ state, student_id: studentId, client_id: clientId, redirect_uri: redirect, verifier,
        expires_at: new Date(Date.now() + 15 * 60000).toISOString() });
      const q = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirect, scope: SCOPE, state,
        code_challenge: await desafio(verifier), code_challenge_method: "S256", resource: MCP_URL });
      return json({ url: `${AUTH_URL}?${q}` });
    }

    if (!studentId) return json({ error: "falta studentId" }, 400);

    if (b.action === "status") {
      const a = await cuentaDe(studentId);
      const { data } = await sb.from("forja_athletedata_accounts").select("last_error").eq("student_id", studentId).maybeSingle();
      return json({ connected: !!a, lastSyncAt: a?.last_sync_at || null, lastError: data?.last_error || null });
    }
    if (b.action === "sync") {
      const a = await cuentaDe(studentId);
      if (!a) return json({ connected: false });
      return json({ connected: true, ...(await sincronizar(a, Math.min(Math.max(Number(b.days) || 7, 1), 90))) });
    }
    if (b.action === "disconnect") {
      const a = await cuentaDe(studentId);
      if (a) {
        try { await fetch(REVOKE_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: a.refresh_token || a.access_token, client_id: a.client_id }) }); } catch { /* ya revocado */ }
        await sb.from("forja_athletedata_accounts").delete().eq("student_id", studentId);
      }
      return json({ ok: true });
    }
    return json({ error: "acción desconocida" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: String((e as Error)?.message || e).slice(0, 1200) }, 500);
  }
});
