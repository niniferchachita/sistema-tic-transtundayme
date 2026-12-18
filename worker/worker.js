// API del Sistema TIC TRANSTUNDAYME (Cloudflare Worker + D1 "sistema_tic_db")
// Rutas:
//   GET  /api/estado                 -> toda la base del sistema
//   PUT  /api/estado                 -> guarda toda la base (protegido contra borrados)
//   GET  /api/solicitudes?estado=X   -> solicitudes de mantenimiento
//   POST /api/solicitudes            -> nueva solicitud (formulario del QR)
//   PATCH /api/solicitudes/:id       -> cambia el estado de una solicitud
//   GET  /api/cctv-img               -> imágenes de Cámaras CCTV (planos/croquis y fotos de vista)
//   PUT  /api/cctv-img/:id           -> guarda una imagen { nombre, data }
//   DELETE /api/cctv-img/:id         -> borra una imagen

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, PUT, POST, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Forzar",
};
const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json", ...CORS } });

// Las fotos de cada equipo se guardan aparte (tabla fotos_equipo) para no reenviarlas en cada guardado
async function asegurarTablas(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS fotos_equipo (id TEXT PRIMARY KEY, fotos TEXT NOT NULL)").run();
  // Planos (croquis) y fotos de las cámaras: aparte, para no reenviarlos en cada guardado
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS imagenes_cctv (id TEXT PRIMARY KEY, nombre TEXT, data TEXT NOT NULL, actualizado_en TEXT)").run();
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

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    const url = new URL(req.url);
    const p = url.pathname.replace(/\/+$/, "");
    try {
      await asegurarTablas(env);
      if (p === "/api/estado" && req.method === "GET") return json(await leerEstado(env));
      if (p === "/api/estado" && req.method === "PUT") return guardarEstado(env, await req.json(), req.headers.get("X-Forzar") === "1");

      if (p === "/api/solicitudes" && req.method === "GET") {
        const est = url.searchParams.get("estado");
        const q = est
          ? env.DB.prepare("SELECT * FROM solicitudes_mantenimiento WHERE estado = ?1 ORDER BY id DESC").bind(est)
          : env.DB.prepare("SELECT * FROM solicitudes_mantenimiento ORDER BY id DESC");
        return json((await q.all()).results);
      }
      if (p === "/api/solicitudes" && req.method === "POST") {
        const s = await req.json();
        if (!s || !s.codigo || !s.razon) return json({ error: "Faltan datos" }, 400);
        await env.DB.prepare("INSERT INTO solicitudes_mantenimiento (id, fecha, codigo, responsable, razon, estado) VALUES (?1, ?2, ?3, ?4, ?5, 'PENDIENTE')")
          .bind(Number(s.id) || Date.now(), String(s.fecha || ""), String(s.codigo).slice(0, 120), String(s.responsable || "").slice(0, 200), String(s.razon).slice(0, 1000)).run();
        return json({ ok: true });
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
      if (p === "" || p === "/") return json({ ok: true, servicio: "Sistema TIC TRANSTUNDAYME" });
      return json({ error: "Ruta no encontrada" }, 404);
    } catch (e) {
      return json({ error: String(e && e.message || e) }, 500);
    }
  },
};
