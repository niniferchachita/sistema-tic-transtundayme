// API del Sistema TIC TRANSTUNDAYME (Cloudflare Worker + D1 "sistema_tic_db")
// SEGURIDAD: todo pide iniciar sesión, menos lo marcado como (público).
// Rutas:
//   POST /api/login                  -> { usuario, contrasena } devuelve la llave de sesión (público)
//   POST /api/logout                 -> cierra la sesión
//   GET  /api/publico/equipo?codigo= -> solo el nombre del equipo, para el formulario del QR (público)
//   GET  /api/estado                 -> toda la base del sistema
//   PUT  /api/estado                 -> guarda toda la base (protegido contra borrados)
//   GET  /api/solicitudes?estado=X   -> solicitudes de mantenimiento
//   POST /api/solicitudes            -> nueva solicitud, formulario del QR (público)
//   PATCH /api/solicitudes/:id       -> cambia el estado de una solicitud
//   GET  /api/cctv-img               -> imágenes de Cámaras CCTV (planos/croquis y fotos de vista)
//   PUT  /api/cctv-img/:id           -> guarda una imagen { nombre, data }
//   DELETE /api/cctv-img/:id         -> borra una imagen
//   Personal de la empresa (nombre oficial único) y solicitudes de hardware/software con QR (REG-B-TIC-001):
//   GET  /api/hs/qr/:token           -> datos de la persona dueña del QR y sus últimas solicitudes (público)
//   POST /api/hs/qr/:token           -> nueva solicitud de esa persona (público)
//   GET  /api/hs/todo                -> personas y solicitudes (requiere usuario del sistema)
//   POST /api/hs/personas            -> agrega personas y les crea su QR
//   PATCH/DELETE /api/hs/personas/:id
//   GET/PATCH /api/hs/solicitud/:id
//   POST /api/hs/restaurar           -> restaura desde un respaldo

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, PUT, POST, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Forzar, Authorization",
};
const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json", ...CORS } });

// Las fotos de cada equipo se guardan aparte (tabla fotos_equipo) para no reenviarlas en cada guardado
async function asegurarTablas(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS fotos_equipo (id TEXT PRIMARY KEY, fotos TEXT NOT NULL)").run();
  // Planos (croquis) y fotos de las cámaras: aparte, para no reenviarlos en cada guardado
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS imagenes_cctv (id TEXT PRIMARY KEY, nombre TEXT, data TEXT NOT NULL, actualizado_en TEXT)").run();
}

// ==================== SESIONES ====================
const DIAS_SESION = 7;
const MAX_FALLOS = 10, MINUTOS_FALLOS = 15;   // intentos de contraseña equivocada por conexión
const sha256 = async t => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)))].map(b => b.toString(16).padStart(2, "0")).join("");
async function tablasSesion(env) {
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS sesiones (id TEXT PRIMARY KEY, usuario TEXT NOT NULL, clave TEXT NOT NULL, exp INTEGER NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS login_fallos (ip TEXT NOT NULL, t INTEGER NOT NULL)"),
  ]);
}
// null = la base está recién creada y todavía no tiene usuarios
async function leerUsuarios(env) {
  const fila = await env.DB.prepare("SELECT data FROM estado WHERE clave = 'usuarios'").first();
  if (!fila) return null;
  try { const l = JSON.parse(fila.data); return Array.isArray(l) ? l.filter(x => x && x.usuario && x.contrasena) : []; } catch { return []; }
}
// Huella de usuario y contraseña: si la contraseña cambia, las sesiones viejas dejan de servir
const huella = u => sha256("tic|" + u.usuario + "|" + u.contrasena);

async function iniciarSesion(req, env) {
  const b = await req.json().catch(() => ({})), ahora = Date.now(), ip = req.headers.get("CF-Connecting-IP") || "local";
  const usuarios = await leerUsuarios(env);
  if (usuarios === null) return json({ vacia: true });
  await env.DB.prepare("DELETE FROM login_fallos WHERE t < ?1").bind(ahora - MINUTOS_FALLOS * 60000).run();
  const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM login_fallos WHERE ip = ?1").bind(ip).first();
  if (n >= MAX_FALLOS) return json({ error: `Demasiados intentos fallidos. Espere ${MINUTOS_FALLOS} minutos.` }, 429);
  const u = usuarios.find(x => x.usuario === String(b.usuario ?? "") && x.contrasena === String(b.contrasena ?? ""));
  if (!u) {
    await env.DB.prepare("INSERT INTO login_fallos (ip, t) VALUES (?1, ?2)").bind(ip, ahora).run();
    return json({ error: "Usuario o contraseña incorrectos." }, 403);
  }
  const token = [...crypto.getRandomValues(new Uint8Array(32))].map(x => x.toString(16).padStart(2, "0")).join("");
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sesiones WHERE exp < ?1").bind(ahora),
    env.DB.prepare("DELETE FROM login_fallos WHERE ip = ?1").bind(ip),
    env.DB.prepare("INSERT INTO sesiones (id, usuario, clave, exp) VALUES (?1, ?2, ?3, ?4)").bind(await sha256(token), u.usuario, await huella(u), ahora + DIAS_SESION * 86400000),
  ]);
  return json({ ok: true, token, usuario: u.usuario });
}
// Devuelve { id, usuario } si la sesión es válida; si no, null
async function sesionDe(req, env) {
  const m = (req.headers.get("Authorization") || "").match(/^Bearer ([0-9a-f]{64})$/);
  if (!m) return (await leerUsuarios(env)) === null ? { id: null, usuario: "" } : null;   // base nueva: permite la primera carga
  const id = await sha256(m[1]), ahora = Date.now();
  const s = await env.DB.prepare("SELECT * FROM sesiones WHERE id = ?1 AND exp > ?2").bind(id, ahora).first();
  if (!s) return null;
  const usuarios = await leerUsuarios(env), u = usuarios && usuarios.find(x => x.usuario === s.usuario);
  if (!u || (await huella(u)) !== s.clave) return null;
  // Mientras se use, la sesión se renueva (una vez al día)
  if (s.exp - ahora < (DIAS_SESION - 1) * 86400000) await env.DB.prepare("UPDATE sesiones SET exp = ?1 WHERE id = ?2").bind(ahora + DIAS_SESION * 86400000, id).run();
  return { id, usuario: s.usuario };
}
// Quien cambia su propia contraseña sigue con la sesión abierta; las demás sesiones de ese usuario se cierran
async function conservarSesion(env, ses) {
  if (!ses.id) return;
  const u = ((await leerUsuarios(env)) || []).find(x => x.usuario === ses.usuario);
  if (u) await env.DB.prepare("UPDATE sesiones SET clave = ?1 WHERE id = ?2").bind(await huella(u), ses.id).run();
}

async function leerEstado(env) {
  const { results: filas } = await env.DB.prepare("SELECT clave, data, actualizado_en FROM estado").all();
  const { results: eqs } = await env.DB.prepare(
    "SELECT e.id, e.data, f.fotos FROM equipos e LEFT JOIN fotos_equipo f ON f.id = e.id ORDER BY e.orden ASC"
  ).all();
  if (!filas.length && !eqs.length) return { data: null, actualizado_en: null };
  const data = {};
  let act = null;
  for (const f of filas) {
    try { data[f.clave] = JSON.parse(f.data); } catch { /* fila dañada: se ignora */ }
    if (!act || (f.actualizado_en || "") > act) act = f.actualizado_en;
  }
  data.equipos = eqs.map(e => {
    try {
      const eq = JSON.parse(e.data);
      const fotos = e.fotos ? JSON.parse(e.fotos) : [];
      eq.fotos = fotos; eq.foto = fotos[0] || "";
      return eq;
    } catch { return null; }
  }).filter(Boolean);
  return { data, actualizado_en: act };
}

// Arma INSERTs de varias filas (máx. 100 parámetros por consulta en D1)
function insertsPorLotes(env, sqlInicio, sqlFin, filas, columnas) {
  const porLote = Math.floor(100 / columnas), stmts = [];
  for (let i = 0; i < filas.length; i += porLote) {
    const lote = filas.slice(i, i + porLote);
    const marcas = lote.map(() => "(" + Array(columnas).fill("?").join(",") + ")").join(",");
    stmts.push(env.DB.prepare(`${sqlInicio} VALUES ${marcas} ${sqlFin}`).bind(...lote.flat()));
  }
  return stmts;
}

async function guardarEstado(env, body, forzar) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Datos inválidos" }, 400);
  const fotosNuevas = (body._fotos && typeof body._fotos === "object") ? body._fotos : {};
  const nuevosEquipos = Array.isArray(body.equipos) ? body.equipos : [];
  // PROTECCIÓN: no permitir que una base sin equipos reemplace una que sí tiene
  const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM equipos").first();
  if (!forzar && n > 0 && nuevosEquipos.length === 0) {
    return json({ error: `Bloqueado: la nube tiene ${n} equipos y se intentó guardar 0.` }, 409);
  }
  const ahora = new Date().toISOString();
  const otras = Object.entries(body).filter(([k]) => k !== "equipos" && k !== "_fotos")
    .map(([k, v]) => [k, JSON.stringify(v), ahora]);
  const filasEq = nuevosEquipos.map((eq, i) => {
    const { foto, fotos, ...resto } = eq || {};
    return [String(eq && eq.id != null ? eq.id : `sin-id-${i}`), i, JSON.stringify(resto)];
  });
  const ids = filasEq.map(f => f[0]);
  const filasFotos = Object.entries(fotosNuevas).filter(([id]) => ids.includes(String(id)))
    .map(([id, arr]) => [String(id), JSON.stringify(Array.isArray(arr) ? arr.slice(0, 3) : [])]);

  const stmts = [
    ...insertsPorLotes(env, "INSERT INTO estado (clave, data, actualizado_en)", "ON CONFLICT(clave) DO UPDATE SET data = excluded.data, actualizado_en = excluded.actualizado_en", otras, 3),
    env.DB.prepare("DELETE FROM equipos"),
    ...insertsPorLotes(env, "INSERT OR REPLACE INTO equipos (id, orden, data)", "", filasEq, 3),
  ];
  // Fotos: una consulta por equipo cambiado (las fotos pesan mucho para juntarlas)
  for (const [id, fotos] of filasFotos) {
    stmts.push(env.DB.prepare("INSERT INTO fotos_equipo (id, fotos) VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET fotos = excluded.fotos").bind(id, fotos));
  }
  stmts.push(env.DB.prepare("DELETE FROM fotos_equipo WHERE id NOT IN (SELECT id FROM equipos)"));
  await env.DB.batch(stmts); // todo o nada
  return json({ ok: true, actualizado_en: ahora, equipos: filasEq.length, fotos: filasFotos.length });
}

// ==================== SOLICITUDES DE HARDWARE / SOFTWARE (QR por persona) ====================
const HS_TIPOS = ["ASIGNACIÓN", "PRÉSTAMO", "RENOVACIÓN", "OTRO"];
const HS_ESTADOS = ["PENDIENTE", "AUTORIZADA", "RECHAZADA", "ENTREGADA", "ANULADA"];
const HS_MAX_ITEMS = 6;      // el celular permite 3 (las filas del formato); se aceptan hasta 6 por si alguien tiene abierta la página anterior
const HS_DISP = ["STOCK", "COMPRA"];   // revisión de Sistemas: hay en stock / hay que comprar
const HS_MAX_POR_DIA = 10;   // solicitudes por persona cada 24 horas
const hsTexto = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().toUpperCase().slice(0, max);
const hsFirmaOk = f => typeof f === "string" && f.length < 200000 && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(f);
// Código secreto del QR: 16 letras/números al azar, imposible de adivinar
const hsToken = () => {
  const abc = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  let t = "";
  while (t.length < 16) for (const b of crypto.getRandomValues(new Uint8Array(24))) if (b < 216 && t.length < 16) t += abc[b % 54];
  return t;
};
// Fecha de Ecuador (UTC-5)
const hsHoy = () => new Date(Date.now() - 5 * 3600000).toISOString().slice(0, 10).split("-").reverse().join("/");

let hsColumnasListas = false;
async function hsTablas(env) {
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS hs_personas (id INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT NOT NULL UNIQUE, nombre TEXT NOT NULL UNIQUE, nombres TEXT, apellidos TEXT, cedula TEXT, alias TEXT, area TEXT, cargo TEXT, activo INTEGER NOT NULL DEFAULT 1, creado_en TEXT)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS hs_solicitudes (id INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT UNIQUE, persona_id INTEGER, nombre TEXT, area TEXT, fecha TEXT, tipo TEXT, tipo_otro TEXT, items TEXT NOT NULL, firma TEXT, estado TEXT NOT NULL DEFAULT 'PENDIENTE', nota TEXT, fecha_autorizacion TEXT, actualizado_por TEXT, creado_en TEXT, disponibilidad TEXT, fecha_revision TEXT)"),
  ]);
  if (hsColumnasListas) return;
  // Bases creadas antes de la Revisión 3 del formato: se agregan las columnas sin tocar los datos
  const { results } = await env.DB.prepare("SELECT name FROM pragma_table_info('hs_solicitudes')").all(), hay = new Set(results.map(x => x.name));
  for (const c of ["disponibilidad", "fecha_revision"]) if (!hay.has(c)) {
    try { await env.DB.prepare(`ALTER TABLE hs_solicitudes ADD COLUMN ${c} TEXT`).run(); }
    catch (e) { if (!/duplicate column/i.test(String(e && e.message))) throw e; }   // otra visita la agregó al mismo tiempo
  }
  hsColumnasListas = true;
}

const hsAlias = v => [...new Set((Array.isArray(v) ? v : []).map(x => hsTexto(x, 120)).filter(Boolean))].slice(0, 40);
const hsLista = t => { try { const l = JSON.parse(t || "[]"); return Array.isArray(l) ? l : []; } catch { return []; } };
const hsFila = s => { let items = []; try { items = JSON.parse(s.items); } catch {} return { ...s, items }; };

async function rutasHS(req, env, url, p, ses) {
  await hsTablas(env);
  const met = req.method;

  // ---------- Público: lo que abre el celular al escanear ----------
  const q = p.match(/^\/api\/hs\/qr\/([A-Za-z0-9]{10,40})$/);
  if (q) {
    const per = await env.DB.prepare("SELECT * FROM hs_personas WHERE token = ?1").bind(q[1]).first();
    if (!per || !per.activo) return json({ error: "Este código QR no está activo. Comuníquese con el área de Sistemas." }, 404);
    if (met === "GET") {
      const { results } = await env.DB.prepare("SELECT id, fecha, tipo, items, estado, nota FROM hs_solicitudes WHERE persona_id = ?1 ORDER BY id DESC LIMIT 5").bind(per.id).all();
      return json({ nombre: per.nombre, area: per.area, cargo: per.cargo, solicitudes: results.map(hsFila) });
    }
    if (met === "POST") {
      const b = await req.json();
      const tipo = HS_TIPOS.includes(b.tipo) ? b.tipo : "";
      const tipoOtro = tipo === "OTRO" ? hsTexto(b.tipo_otro, 60) : "";
      const items = (Array.isArray(b.items) ? b.items : []).slice(0, HS_MAX_ITEMS)
        .map(i => ({ clase: i && i.clase === "SOFTWARE" ? "SOFTWARE" : "HARDWARE", detalle: hsTexto(i && i.detalle, 90), razon: hsTexto(i && i.razon, 140) }))
        .filter(i => i.detalle || i.razon);
      if (!tipo) return json({ error: "Elija el tipo de solicitud." }, 400);
      if (tipo === "OTRO" && !tipoOtro) return json({ error: "Indique cuál es el otro tipo de solicitud." }, 400);
      if (!items.length || items.some(i => !i.detalle || !i.razon)) return json({ error: "Escriba qué necesita y la razón en cada requerimiento." }, 400);
      const uid = /^[A-Za-z0-9-]{8,60}$/.test(String(b.uid || "")) ? String(b.uid) : crypto.randomUUID();
      // Si el celular reintenta el mismo envío, no se duplica
      const ya = await env.DB.prepare("SELECT id FROM hs_solicitudes WHERE uid = ?1 AND persona_id = ?2").bind(uid, per.id).first();
      if (ya) return json({ ok: true, id: ya.id });
      const ayer = new Date(Date.now() - 86400000).toISOString();
      const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM hs_solicitudes WHERE persona_id = ?1 AND creado_en > ?2").bind(per.id, ayer).first();
      if (n >= HS_MAX_POR_DIA) return json({ error: "Ya envió muchas solicitudes hoy. Comuníquese con el área de Sistemas." }, 429);
      const r = await env.DB.prepare("INSERT INTO hs_solicitudes (uid, persona_id, nombre, area, fecha, tipo, tipo_otro, items, firma, estado, creado_en) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,'PENDIENTE',?10)")
        .bind(uid, per.id, per.nombre, per.area || "", hsHoy(), tipo, tipoOtro, JSON.stringify(items), null, new Date().toISOString()).run();
      return json({ ok: true, id: r.meta.last_row_id });
    }
    return json({ error: "Método no permitido" }, 405);
  }

  // ---------- Administración ----------
  if (!ses) return json({ error: "Inicie sesión." }, 401);
  const usuario = ses.usuario;

  if (p === "/api/hs/todo" && met === "GET") {
    const conFirmas = url.searchParams.get("firmas") === "1";
    const per = await env.DB.prepare("SELECT * FROM hs_personas ORDER BY nombre").all();
    const sol = await env.DB.prepare(`SELECT id, uid, persona_id, nombre, area, fecha, tipo, tipo_otro, items, estado, nota, fecha_autorizacion, actualizado_por, creado_en, disponibilidad, fecha_revision${conFirmas ? ", firma" : ""} FROM hs_solicitudes ORDER BY id DESC`).all();
    return json({ personas: per.results.map(x => ({ ...x, alias: hsLista(x.alias) })), solicitudes: sol.results.map(hsFila) });
  }
  if (p === "/api/hs/personas" && met === "POST") {
    const b = await req.json();
    const { results: hay } = await env.DB.prepare("SELECT nombre, cedula FROM hs_personas").all();
    const usados = new Set(hay.map(x => x.nombre)), cedulas = new Set(hay.map(x => x.cedula).filter(Boolean)), stmts = [], ahora = new Date().toISOString();
    let repetidas = 0;
    for (const x of (Array.isArray(b.personas) ? b.personas : []).slice(0, 500)) {
      const nombres = hsTexto(x && x.nombres, 60), apellidos = hsTexto(x && x.apellidos, 60), cedula = hsTexto(x && x.cedula, 13).replace(/[^0-9A-Z]/g, "");
      if (!nombres || !apellidos) continue;
      const nombre = `${nombres} ${apellidos}`;
      if (usados.has(nombre) || (cedula && cedulas.has(cedula))) { repetidas++; continue; }
      usados.add(nombre); if (cedula) cedulas.add(cedula);
      stmts.push(env.DB.prepare("INSERT INTO hs_personas (token, nombre, nombres, apellidos, cedula, alias, area, cargo, activo, creado_en) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,1,?9)")
        .bind(hsToken(), nombre, nombres, apellidos, cedula, JSON.stringify(hsAlias(x.alias)), hsTexto(x.area, 80), hsTexto(x.cargo, 80), ahora));
    }
    if (stmts.length) await env.DB.batch(stmts);
    return json({ ok: true, agregadas: stmts.length, repetidas });
  }
  const mp = p.match(/^\/api\/hs\/personas\/(\d+)$/);
  if (mp) {
    const id = Number(mp[1]);
    const per = await env.DB.prepare("SELECT * FROM hs_personas WHERE id = ?1").bind(id).first();
    if (!per) return json({ error: "Esa persona ya no existe." }, 404);
    if (met === "PATCH") {
      const b = await req.json();
      const val = (k, max) => b[k] === undefined ? (per[k] || "") : hsTexto(b[k], max);
      const nombres = val("nombres", 60), apellidos = val("apellidos", 60), cedula = val("cedula", 13).replace(/[^0-9A-Z]/g, ""), nombre = `${nombres} ${apellidos}`;
      if (!nombres || !apellidos) return json({ error: "Faltan los nombres o los apellidos." }, 400);
      const otra = await env.DB.prepare("SELECT nombre FROM hs_personas WHERE id <> ?1 AND (nombre = ?2 OR (?3 <> '' AND cedula = ?3))").bind(id, nombre, cedula).first();
      if (otra) return json({ error: `Ese nombre o esa cédula ya son de ${otra.nombre}.` }, 409);
      // Las otras formas en que se ha escrito su nombre se recuerdan, para reconocerlo siempre
      const alias = hsAlias([...hsLista(per.alias), ...(Array.isArray(b.alias) ? b.alias : []), ...(nombre !== per.nombre ? [per.nombre] : [])]).filter(a => a !== nombre);
      await env.DB.batch([
        env.DB.prepare("UPDATE hs_personas SET nombre = ?1, nombres = ?2, apellidos = ?3, cedula = ?4, alias = ?5, area = ?6, cargo = ?7, activo = ?8, token = ?9 WHERE id = ?10")
          .bind(nombre, nombres, apellidos, cedula, JSON.stringify(alias), val("area", 80), val("cargo", 80), b.activo === undefined ? per.activo : (b.activo ? 1 : 0), b.nuevo_qr ? hsToken() : per.token, id),
        env.DB.prepare("UPDATE hs_solicitudes SET nombre = ?1 WHERE persona_id = ?2").bind(nombre, id),
      ]);
      return json({ ok: true });
    }
    if (met === "DELETE") {
      const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM hs_solicitudes WHERE persona_id = ?1").bind(id).first();
      if (n) return json({ error: `Tiene ${n} solicitud(es) registradas y no se puede eliminar. Use «Desactivar QR».` }, 409);
      await env.DB.prepare("DELETE FROM hs_personas WHERE id = ?1").bind(id).run();
      return json({ ok: true });
    }
  }
  const ms = p.match(/^\/api\/hs\/solicitud\/(\d+)$/);
  if (ms) {
    const s = await env.DB.prepare("SELECT * FROM hs_solicitudes WHERE id = ?1").bind(Number(ms[1])).first();
    if (!s) return json({ error: "Esa solicitud no existe." }, 404);
    if (met === "GET") return json(hsFila(s));
    if (met === "PATCH") {
      const b = await req.json();
      if (b.estado === undefined && b.disponibilidad !== undefined) {   // solo la revisión de Sistemas
        const d = HS_DISP.includes(b.disponibilidad) ? b.disponibilidad : null;
        await env.DB.prepare("UPDATE hs_solicitudes SET disponibilidad = ?1, fecha_revision = ?2, actualizado_por = ?3 WHERE id = ?4").bind(d, d ? hsHoy() : null, usuario, s.id).run();
        return json({ ok: true, disponibilidad: d, fecha_revision: d ? hsHoy() : null });
      }
      if (!HS_ESTADOS.includes(b.estado)) return json({ error: "Estado no válido." }, 400);
      // La fecha de autorización se pone al autorizar y se conserva al entregar
      const fAut = b.estado === "AUTORIZADA" ? hsHoy() : (b.estado === "ENTREGADA" ? (s.fecha_autorizacion || hsHoy()) : null);
      await env.DB.prepare("UPDATE hs_solicitudes SET estado = ?1, nota = ?2, fecha_autorizacion = ?3, actualizado_por = ?4 WHERE id = ?5")
        .bind(b.estado, b.nota === undefined ? s.nota : hsTexto(b.nota, 300), fAut, usuario, s.id).run();
      return json({ ok: true });
    }
  }
  if (p === "/api/hs/restaurar" && met === "POST") {
    // Agrega o actualiza lo que viene en el respaldo; no borra lo que ya está
    const b = await req.json(), stmts = [];
    const COL_P = ["id", "token", "nombre", "nombres", "apellidos", "cedula", "alias", "area", "cargo", "activo", "creado_en"];
    const COL_S = ["id", "uid", "persona_id", "nombre", "area", "fecha", "tipo", "tipo_otro", "items", "firma", "estado", "nota", "fecha_autorizacion", "actualizado_por", "creado_en", "disponibilidad", "fecha_revision"];
    const poner = (tabla, cols, x) => stmts.push(env.DB.prepare(`INSERT OR REPLACE INTO ${tabla} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`)
      .bind(...cols.map(c => c === "items" || c === "alias" ? JSON.stringify(x[c] || []) : (x[c] ?? null))));
    (Array.isArray(b.personas) ? b.personas : []).filter(x => x && x.id && x.token && x.nombre).forEach(x => poner("hs_personas", COL_P, x));
    (Array.isArray(b.solicitudes) ? b.solicitudes : []).filter(x => x && x.id && HS_ESTADOS.includes(x.estado)).forEach(x => poner("hs_solicitudes", COL_S, { ...x, firma: hsFirmaOk(x.firma) ? x.firma : null }));
    if (stmts.length) await env.DB.batch(stmts);
    return json({ ok: true });
  }
  return json({ error: "Ruta no encontrada" }, 404);
}

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    const url = new URL(req.url);
    const p = url.pathname.replace(/\/+$/, "");
    try {
      if (p === "" || p === "/") return json({ ok: true, servicio: "Sistema TIC TRANSTUNDAYME" });
      // ---------- Rutas públicas (celulares que escanean un QR) ----------
      if (p.startsWith("/api/hs/qr/")) return await rutasHS(req, env, url, p, null);
      if (p === "/api/publico/equipo" && req.method === "GET") {
        const c = String(url.searchParams.get("codigo") || "").trim().toUpperCase().slice(0, 120);
        const e = c && await env.DB.prepare("SELECT json_extract(data, '$.detalle') AS detalle FROM equipos WHERE upper(json_extract(data, '$.codigo_generado')) = ?1 OR upper(json_extract(data, '$.numero_equipo')) = ?1 LIMIT 1").bind(c).first();
        return json({ detalle: (e && e.detalle) || "" });
      }
      if (p === "/api/solicitudes" && req.method === "POST") {
        const s = await req.json();
        if (!s || !s.codigo || !s.razon) return json({ error: "Faltan datos" }, 400);
        await env.DB.prepare("INSERT INTO solicitudes_mantenimiento (id, fecha, codigo, responsable, razon, estado) VALUES (?1, ?2, ?3, ?4, ?5, 'PENDIENTE')")
          .bind(Number(s.id) || Date.now(), String(s.fecha || "").slice(0, 40), String(s.codigo).slice(0, 120), String(s.responsable || "").slice(0, 200), String(s.razon).slice(0, 1000)).run();
        return json({ ok: true });
      }
      await tablasSesion(env);
      if (p === "/api/login" && req.method === "POST") return await iniciarSesion(req, env);

      // ---------- De aquí en adelante, solo con sesión iniciada ----------
      const ses = await sesionDe(req, env);
      if (!ses) return json({ error: "Su sesión terminó. Vuelva a ingresar." }, 401);
      if (p === "/api/logout" && req.method === "POST") {
        if (ses.id) await env.DB.prepare("DELETE FROM sesiones WHERE id = ?1").bind(ses.id).run();
        return json({ ok: true });
      }
      if (p.startsWith("/api/hs/")) return await rutasHS(req, env, url, p, ses);
      await asegurarTablas(env);
      if (p === "/api/estado" && req.method === "GET") return json(await leerEstado(env));
      if (p === "/api/estado" && req.method === "PUT") {
        const r = await guardarEstado(env, await req.json(), req.headers.get("X-Forzar") === "1");
        if (r.ok) await conservarSesion(env, ses);
        return r;
      }

      if (p === "/api/solicitudes" && req.method === "GET") {
        const est = url.searchParams.get("estado");
        const q = est
          ? env.DB.prepare("SELECT * FROM solicitudes_mantenimiento WHERE estado = ?1 ORDER BY id DESC").bind(est)
          : env.DB.prepare("SELECT * FROM solicitudes_mantenimiento ORDER BY id DESC");
        return json((await q.all()).results);
      }
      const m = p.match(/^\/api\/solicitudes\/(\d+)$/);
      if (m && req.method === "PATCH") {
        const { estado } = await req.json();
        await env.DB.prepare("UPDATE solicitudes_mantenimiento SET estado = ?1 WHERE id = ?2").bind(String(estado || "ATENDIDA"), Number(m[1])).run();
        return json({ ok: true });
      }
      if (p === "/api/cctv-img" && req.method === "GET") {
        const { results } = await env.DB.prepare("SELECT id, nombre, data, actualizado_en FROM imagenes_cctv").all();
        return json(results);
      }
      const mi = p.match(/^\/api\/cctv-img\/([A-Za-z0-9_\-]{1,80})$/);
      if (mi && req.method === "PUT") {
        const b = await req.json();
        if (!b || typeof b.data !== "string" || !b.data.startsWith("data:image/")) return json({ error: "Imagen inválida" }, 400);
        if (b.data.length > 1900000) return json({ error: "La imagen es demasiado grande" }, 413);
        await env.DB.prepare("INSERT OR REPLACE INTO imagenes_cctv (id, nombre, data, actualizado_en) VALUES (?1, ?2, ?3, ?4)")
          .bind(mi[1], String(b.nombre || ""), b.data, new Date().toISOString()).run();
        return json({ ok: true });
      }
      if (mi && req.method === "DELETE") {
        await env.DB.prepare("DELETE FROM imagenes_cctv WHERE id = ?1").bind(mi[1]).run();
        return json({ ok: true });
      }
      return json({ error: "Ruta no encontrada" }, 404);
    } catch (e) {
      return json({ error: String(e && e.message || e) }, 500);
    }
  },
};
