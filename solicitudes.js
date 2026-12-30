// =====================================================================
//  SOLICITUDES DE HARDWARE / SOFTWARE (formato REG-B-TIC-001)
//  Cada persona tiene un QR propio. Al escanearlo se abre solicitar.html
//  con su nombre y área ya puestos, y la solicitud llega a este módulo.
//  También administra PERSONAL: la lista con el nombre oficial de cada
//  persona, que usan Equipos, Correos, Mantenimiento, Accesos y Salud.
//  Los datos están en la nube (tablas hs_personas y hs_solicitudes).
// =====================================================================
const HS_FORMATO = { codigo: "REG-B-TIC-001", sgcs: "6.1", revision: "3", fecha: "30-12-2026", acta: "REG-B-TIC-006" };
const HS_TECNICO = "TNLGA. JENNIFER MARCA", HS_GERENTE = "LIC. MARIA CHACHA";
const HS_COLOR = { PENDIENTE: "#b45309", AUTORIZADA: "#1d4ed8", ENTREGADA: "#15803d", RECHAZADA: "#dc2626", ANULADA: "#6b7280" };
let HS = { personas: [], solicitudes: [], cargado: false }, hsSelSol = null, hsSelPer = null, hsEditId = null;
let _hsPendAnterior = null, _hsCandidatos = [];
const hsMarcadas = new Set();
const hsEl = id => document.getElementById(id);
const hsNum = id => String(id).padStart(4, "0");
// El QR siempre apunta a la misma dirección, sin importar desde dónde se abrió el sistema
const hsEnlace = per => API_URL.replace(/\/+$/, "") + "/solicitar?p=" + per.token;

async function hsApi(ruta, metodo = "GET", cuerpo) {
    if (!userActivo) throw new Error("Inicie sesión.");
    try {
        return await api(ruta, metodo, cuerpo);
    } catch (e) {
        if (e.message === "Ruta no encontrada") throw new Error("falta publicar la versión nueva del Worker (npx wrangler deploy desde la carpeta worker).");
        throw e;
    }
}
async function hsLeer() {
    const d = await hsApi("/api/hs/todo");
    HS = { personas: d.personas || [], solicitudes: d.solicitudes || [], cargado: true };
    hsEl("lista-personal").innerHTML = HS.personas.filter(p => p.activo).map(p => `<option value="${esc(p.nombre)}">${esc(p.area)}</option>`).join("");
}
async function hsCargar() {
    const errs = [hsEl("hs-error"), hsEl("hs-error-per")];
    try { await hsLeer(); errs.forEach(x => x.classList.add("hidden")); }
    catch (e) { errs.forEach(x => { x.textContent = "No se pudieron leer los datos: " + e.message; x.classList.remove("hidden"); }); }
    hsRenderSolicitudes(); hsRenderPersonas();
}
// Ejecuta un cambio en la nube y vuelve a leer. Devuelve null si falló (y avisa).
async function hsCambio(ruta, metodo, cuerpo) {
    let r;
    try { r = await hsApi(ruta, metodo, cuerpo); } catch (e) { alert("No se pudo guardar: " + e.message); return null; }
    await hsCargar();
    return r || {};
}
function hsIniciar() { document.getElementById("aviso-solicitudes-hs")?.remove(); hsCargar(); }
function hsOlvidar() { HS = { personas: [], solicitudes: [], cargado: false }; hsSelSol = hsSelPer = null; hsMarcadas.clear(); _hsPendAnterior = null; hsEl("hs-qr-box").classList.add("hidden"); document.getElementById("aviso-solicitudes-hs")?.remove(); }

// ==================== MENÚ Y AVISOS ====================
const hsContar = est => HS.solicitudes.filter(s => s.estado === est).length;
function hsPendientes() { return hsContar("PENDIENTE"); }
function hsTextoMenu() { return HS.cargado ? `${hsContar("AUTORIZADA")} por entregar` : "Solicitudes por QR"; }
function hsTextoPersonal() { return HS.cargado ? `${HS.personas.filter(p => p.activo).length} personas activas` : ""; }
async function hsRevisarAviso(alEntrar) {
    if (!userActivo) return;
    try { await hsLeer(); } catch (e) { return; }
    if (window._areaActiva === "salud") return;   // Salud solo usa la lista de Personal
    if (!hsEl("vista-menu").classList.contains("hidden")) renderMenu();
    const enModulo = !hsEl("modulo-solicitudes").classList.contains("hidden");
    if (enModulo) hsRenderSolicitudes();
    const n = hsPendientes(), nuevas = _hsPendAnterior !== null && n > _hsPendAnterior;
    _hsPendAnterior = n;
    if (!n) { document.getElementById("aviso-solicitudes-hs")?.remove(); return; }
    if (enModulo || !(alEntrar || nuevas)) return;
    const u = HS.solicitudes.find(s => s.estado === "PENDIENTE");
    mostrarAvisoSistema(`📝 ${nuevas ? "¡Nueva solicitud de hardware/software! " : ""}${n} pendiente(s). Última: ${u.nombre} — ${u.items.map(i => i.detalle).join(", ").slice(0, 70)}. Clic para atender.`, "solicitudes-hs");
    const b = document.getElementById("aviso-solicitudes-hs");
    b.style.background = "#fbd5d0"; b.style.borderColor = "#e63c2c"; b.style.color = "#7f1d1d"; b.title = "Clic para ir a Solicitudes";
    b.onclick = () => { b.remove(); if (window._areaActiva !== "salud") abrirModulo("solicitudes"); };
}

// ==================== SOLICITUDES RECIBIDAS ====================
function hsVisibles() {
    const q = normNom(hsEl("hs-buscar-sol").value), f = hsEl("hs-filtro-sol").value;
    return HS.solicitudes.filter(s => (f === "TODAS" || (f === "ABIERTAS" ? ["PENDIENTE", "AUTORIZADA"].includes(s.estado) : s.estado === f))
        && (!q || `${hsNum(s.id)} ${s.nombre} ${s.area} ${s.tipo} ${s.items.map(i => i.clase + " " + i.detalle + " " + i.razon).join(" ")}`.toUpperCase().includes(q)));
}
const hsTipo = s => s.tipo === "OTRO" ? `OTRO: ${s.tipo_otro || ""}` : s.tipo;
const hsChip = e => `<b style="color:${HS_COLOR[e] || "#111"};">${esc(e)}</b>`;
function hsRenderSolicitudes() {
    const lista = hsVisibles(), tb = hsEl("hs-tbody-sol");
    hsEl("hs-resumen").innerHTML = `<span style="color:${HS_COLOR.PENDIENTE}">${hsPendientes()} pendientes</span><span style="color:${HS_COLOR.AUTORIZADA}">${hsContar("AUTORIZADA")} por entregar</span>`;
    tb.innerHTML = lista.length ? "" : `<tr><td colspan="7" style="padding:18px; color:#64748b;">${HS.solicitudes.length ? "No hay solicitudes con este filtro." : "Todavía no hay solicitudes. Imprima las tarjetas en el módulo «Personal» y entréguelas."}</td></tr>`;
    lista.forEach(s => {
        const tr = document.createElement("tr"); if (s.id === hsSelSol) tr.classList.add("selected");
        tr.onclick = () => { hsSelSol = s.id; tb.querySelectorAll(".selected").forEach(x => x.classList.remove("selected")); tr.classList.add("selected"); };
        tr.ondblclick = () => hsVerSolicitud();
        tr.innerHTML = `<td>${hsNum(s.id)}</td><td>${esc(s.fecha)}</td><td>${esc(s.nombre)}</td><td>${esc(s.area)}</td><td>${esc(hsTipo(s))}</td><td style="text-align:left; white-space:normal; min-width:220px;">${s.items.map(i => `<b>${esc(i.clase)}:</b> ${esc(i.detalle)}`).join("<br>")}</td><td>${hsChip(s.estado)}</td>`;
        tb.appendChild(tr);
    });
}
async function hsTraerSolicitud() {
    if (!hsSelSol) { alert("Seleccione una solicitud."); return null; }
    try { return await hsApi("/api/hs/solicitud/" + hsSelSol); } catch (e) { alert("No se pudo abrir la solicitud: " + e.message); return null; }
}
// ---- ¿Hay en stock? Sistemas decide; aquí se muestra lo parecido que ya tiene registrado ----
const HS_DISP = { STOCK: "HAY EN STOCK", COMPRA: "HAY QUE COMPRAR" };
const HS_IGUALES = { HOJA: "RESMA", PAPEL: "RESMA", LAPTOP: "PORTATIL", NOTEBOOK: "PORTATIL", RATON: "MOUSE", COMPUTADORA: "CPU", COMPUTADOR: "CPU", PC: "CPU", PANTALLA: "MONITOR", TELEFONO: "CELULAR", TINTA: "TINTA", CARTUCHO: "TONER" };
const hsRaices = t => [...new Set(hsPalabras(t).filter(x => x.length > 1 && !["PARA", "CON", "SIN", "UN", "UNA", "UNO", "EL", "EN", "POR", "MI", "NUEVO", "NUEVA", "EQUIPO", "COLOR", "MARCA", "LICENCIA", "PROGRAMA"].includes(x)).map(x => { const r = x.length > 4 ? x.replace(/(?<=[^AEIOU])ES$|S$/, "") : x; return HS_IGUALES[r] || r; }))];
// De una lista deja solo lo que más coincide con lo pedido (máximo 6)
function hsParecidos(pedido, lista, texto) {
    const p = hsRaices(pedido), l = lista.map(x => { const w = new Set(hsRaices(texto(x))); return { x, n: p.filter(q => w.has(q)).length }; }), mx = Math.max(0, ...l.map(q => q.n));
    return mx ? l.filter(q => q.n === mx).slice(0, 6).map(q => q.x) : [];
}
function hsAyudaStock(it) {
    if (it.clase === "SOFTWARE") return hsParecidos(it.detalle, (DB.software || []).filter(s => !s.baja && (eqDeSW(s) || {}).estado === "BAJA"), s => s.nombre + " " + s.version)
        .map(s => ({ ver: true, txt: `${s.nombre} ${s.version}: licencia del equipo ${numEqSW(s)}, que está de baja` }));
    const ins = hsParecidos(it.detalle, DB.suministros || [], s => s.nombre).map(s => ({ ok: Number(s.stock) > 0, txt: `${s.nombre}: ${Number(s.stock) > 0 ? `quedan ${s.stock}` : "agotado"}${s.ubicacion ? ` (${s.ubicacion})` : ""}` }));
    const eqs = hsParecidos(it.detalle, (DB.equipos || []).filter(e => e.estado !== "BAJA" && /^(IT|TIC|SISTEMAS|INFRAESTRUCTURA TEC.*)$/.test(hsClave(e.area))), e => e.detalle).map(e => ({ ver: true, txt: `${e.numero_equipo} ${e.detalle} ${e.marca || ""}: está en Sistemas, confirme que esté libre` }));
    return [...ins, ...eqs];
}
function hsBloqueStock(s) {
    const abierta = ["PENDIENTE", "AUTORIZADA"].includes(s.estado), filas = abierta ? s.items.map(it => { const l = hsAyudaStock(it);
        return `<div style="margin-top:6px;"><b>${esc(it.detalle)}</b>${l.length ? l.map(a => `<div style="padding-left:10px; color:${a.ver ? "#475569" : a.ok ? "#166534" : "#b91c1c"};">● ${esc(a.txt)}</div>`).join("") : `<div style="padding-left:10px; color:#64748b;">No se encontró nada parecido registrado.</div>`}</div>`; }).join("") : "";
    const b = (k, col) => { const si = s.disponibilidad === k; return `<button type="button" class="btn" aria-pressed="${si}" ${abierta ? "" : "disabled"} style="background:${si ? col : "#fff"}; color:${si ? "#fff" : "#1c1c1c"}; border:1.5px solid ${si ? col : "#94a3b8"};" onclick="hsMarcarStock(${s.id}, '${si ? "" : k}')">${si ? "✔ " : ""}${HS_DISP[k]}</button>`; };
    return `<div class="actions-bar" style="margin:0; align-items:center;"><b>Revisión de Sistemas:</b>${b("STOCK", "#15803d")}${b("COMPRA", "#b45309")}<span style="font-size:11px; color:#475569;">${s.fecha_revision ? "Revisado el " + esc(s.fecha_revision) : (abierta ? "Sin revisar" : "")}</span></div>${filas ? `<div style="font-size:11.5px; line-height:1.5; margin-top:4px;">${filas}</div>` : ""}`;
}
let _hsDetalle = null;
async function hsMarcarStock(id, valor) {
    let r; try { r = await hsApi("/api/hs/solicitud/" + id, "PATCH", { disponibilidad: valor }); } catch (e) { return alert("No se pudo guardar: " + e.message); }
    if (!_hsDetalle || _hsDetalle.id !== id) return;
    Object.assign(_hsDetalle, { disponibilidad: r.disponibilidad, fecha_revision: r.fecha_revision }); hsEl("hs-det-stock").innerHTML = hsBloqueStock(_hsDetalle);
    const x = HS.solicitudes.find(q => q.id === id); if (x) Object.assign(x, { disponibilidad: r.disponibilidad, fecha_revision: r.fecha_revision });
}
async function hsVerSolicitud() {
    const s = _hsDetalle = await hsTraerSolicitud(); if (!s) return;
    hsEl("hs-det-titulo").textContent = `SOLICITUD N° ${hsNum(s.id)}`;
    const btn = (est, txt, col) => `<button class="btn" style="background:${col};" onclick="hsCambiarEstado(${s.id}, '${est}')">${txt}</button>`;
    const acc = { PENDIENTE: btn("AUTORIZADA", "✅ Autorizada por Gerencia", "#1d4ed8") + btn("RECHAZADA", "✖ Rechazar", "#dc2626") + btn("ANULADA", "Anular", "#6b7280"),
        AUTORIZADA: btn("ENTREGADA", "📦 Marcar entregada", "#15803d") + btn("PENDIENTE", "↩ Volver a pendiente", "#6b7280") }[s.estado] || btn("PENDIENTE", "↩ Volver a pendiente", "#6b7280");
    hsEl("hs-det-cuerpo").innerHTML = `
        <div style="font-size:12.5px; line-height:1.6;"><b>Solicitante:</b> ${esc(s.nombre)}<br><b>Área:</b> ${esc(s.area)}<br><b>Fecha:</b> ${esc(s.fecha)}<br><b>Tipo:</b> ${esc(hsTipo(s))}<br><b>Estado:</b> ${hsChip(s.estado)}${s.fecha_autorizacion ? ` (autorizada el ${esc(s.fecha_autorizacion)})` : ""}</div>
        <table style="margin-top:8px;"><thead><tr><th>Item</th><th>Hardware / Software</th><th>Razón de solicitud</th></tr></thead><tbody>${s.items.map((i, n) => `<tr style="cursor:default;"><td>${n + 1}</td><td style="text-align:left; white-space:normal;"><b>${esc(i.clase)}:</b> ${esc(i.detalle)}</td><td style="text-align:left; white-space:normal;">${esc(i.razon)}</td></tr>`).join("")}</tbody></table>
        ${s.firma ? `<div style="text-align:center; margin-top:8px;"><img src="${esc(s.firma)}" alt="Firma del solicitante" style="max-height:80px; max-width:240px;"><div style="font-size:10.5px;">Firma del solicitante</div></div>` : ""}
        <div id="hs-det-stock" style="margin-top:10px; padding:9px 10px; border:1px solid #cbd5e1; border-radius:6px; background:#f8fafc;">${hsBloqueStock(s)}</div>
        <label>Respuesta para el solicitante (la verá al escanear su QR)</label><textarea id="hs-det-nota" maxlength="300">${esc(s.nota)}</textarea>
        <div class="actions-bar" style="margin-top:10px;">${acc}<button class="btn" style="background:#b8261a; margin-left:auto;" onclick="hsPdfSolicitud()">📄 Formato (PDF)</button><button class="btn" style="background:#4b5563;" onclick="cerrarModales()">Cerrar</button></div>`;
    hsEl("modal-hs-detalle").classList.remove("hidden");
}
async function hsCambiarEstado(id, estado) {
    const nota = hsEl("hs-det-nota").value.trim();
    if (estado === "RECHAZADA" && !nota) { alert("Escriba en la respuesta el motivo del rechazo."); hsEl("hs-det-nota").focus(); return; }
    if (await hsCambio("/api/hs/solicitud/" + id, "PATCH", { estado, nota })) cerrarModales();
}
function hsExcel() {
    const filas = hsVisibles().flatMap(s => s.items.map((i, n) => ({ "N°": hsNum(s.id), FECHA: s.fecha, SOLICITANTE: s.nombre, "ÁREA": s.area, TIPO: hsTipo(s), ITEM: n + 1, CLASE: i.clase, REQUERIMIENTO: i.detalle, "RAZÓN": i.razon, ESTADO: s.estado, DISPONIBILIDAD: HS_DISP[s.disponibilidad] || "", "F. AUTORIZACIÓN": s.fecha_autorizacion || "", RESPUESTA: s.nota || "" })));
    if (!filas.length) return alert("No hay solicitudes para exportar con este filtro.");
    const ws = XLSX.utils.json_to_sheet(filas); ws["!cols"] = [7, 11, 32, 20, 16, 6, 11, 38, 45, 13, 18, 15, 35].map(wch => ({ wch }));
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, "SOLICITUDES"); XLSX.writeFile(wb, "Solicitudes_Hardware_Software.xlsx");
}

// ==================== PDF: FORMATO REG-B-TIC-001 ====================
let _hsLogo = null;
async function hsLogo() {
    if (_hsLogo) return _hsLogo;
    try {
        const im = new Image(); im.src = "img/logo_tt.png"; await im.decode();
        const c = document.createElement("canvas"); c.width = im.naturalWidth; c.height = im.naturalHeight; c.getContext("2d").drawImage(im, 0, 0);
        _hsLogo = { url: c.toDataURL("image/png"), r: c.width / c.height };
    } catch (e) { return null; }
    return _hsLogo;
}
function hsPonerLogo(doc, logo, x, y, w, h) {
    if (!logo) return;
    const an = Math.min(w, h * logo.r), al = an / logo.r;
    doc.addImage(logo.url, "PNG", x + (w - an) / 2, y + (h - al) / 2, an, al, "logoTT", "FAST");
}
// Escribe dentro de una celda: baja el tamaño de letra hasta que entre todo el texto
function hsCelda(doc, txt, x, y, w, h) {
    let t = 9, l;
    do { doc.setFontSize(t); l = doc.splitTextToSize(txt, w - 8); if (l.length * t * 1.15 <= h - 4) break; t -= 0.5; } while (t > 5);
    doc.text(l, x + 4, y + (h - l.length * t * 1.15) / 2 + t * 0.85);
}
async function hsPdfSolicitud() {
    const s = await hsTraerSolicitud(); if (!s) return;
    const doc = new window.jspdf.jsPDF({ unit: "pt", format: "a4" }), logo = await hsLogo();
    const X = 37, F = 558, W = F - X, M = (X + F) / 2, B = "bold", N = "normal", cen = { align: "center" };
    const t = (txt, x, y, est = N, tam = 10, op) => { doc.setFont("helvetica", est); doc.setFontSize(tam); doc.text(String(txt), x, y, op); };
    let y = 36;
    // Fila de alto h; con gris = título de sección. Devuelve la altura donde va el texto
    const fila = (h, gris) => { if (gris) { doc.setFillColor(217, 217, 217); doc.rect(X, y, W, h, "FD"); } else doc.rect(X, y, W, h); const yt = y + h / 2 + 3.5; y += h; return yt; };
    const titulo = txt => t(txt, M, fila(23, true), B, 10, cen);
    const dato = (etq, val, x, x2, yt, est = N) => { t(etq, x, yt, est); const a = doc.getTextWidth(etq) + 2; doc.setFont("helvetica", N); if (val) hsCelda(doc, String(val), x + a, yt - 13, x2 - x - a, 19); };
    const casillas = (l, x, yt, sep = 18) => (l.forEach(([txt, si]) => {
        doc.setLineWidth(1.1); doc.rect(x, yt - 10.5, 13, 13); doc.setLineWidth(0.8); if (si) t("X", x + 6.5, yt, B, 11, cen);
        t(txt, x + 18, yt); x += 18 + doc.getTextWidth(txt) + sep;
    }), x);
    const firma = (h, txt, nombre, fecha) => {
        const y1 = y, yl = y1 + h - 40; fila(h); doc.line(M - 111, yl, M + 111, yl); t(txt, M, yl + 13, B, 10, cen);
        dato("Nombre:", nombre, M - 159, fecha === undefined ? M + 159 : M + 40, yl + 31); if (fecha !== undefined) dato("Fecha:", fecha, M + 45, M + 190, yl + 31);
        return yl;
    };
    doc.setLineWidth(0.8); doc.setDrawColor(0); doc.setTextColor(0);
    // Encabezado
    doc.rect(X, y, W, 66); doc.line(146, y, 146, y + 66); doc.line(443, y, 443, y + 66);
    hsPonerLogo(doc, logo, X + 4, y + 4, 101, 58);
    t("FORMATO SOLICITUD DE", 294.5, y + 30, B, 13, cen); t("HARDWARE/SOFTWARE", 294.5, y + 46, B, 13, cen);
    [`CÓDIGO: ${HS_FORMATO.codigo}`, `SGCS: ${HS_FORMATO.sgcs}`, `REVISIÓN: ${HS_FORMATO.revision}`, `FECHA: ${HS_FORMATO.fecha}`].forEach((x, i) => t(x, 449, y + 14 + i * 14, B, 8.5));
    y += 66;
    // Solicitud y solicitante
    dato("FECHA DE SOLICITUD:", s.fecha, X + 6, F, fila(23), B);
    let yt = fila(23); t("TIPO DE SOLICITUD:", X + 6, yt, B);
    const xo = casillas([["ASIGNACIÓN", s.tipo === "ASIGNACIÓN"], ["PRÉSTAMO", s.tipo === "PRÉSTAMO"], ["RENOVACIÓN", s.tipo === "RENOVACIÓN"], ["OTRO:", s.tipo === "OTRO"]], 152, yt, 9) - 9;
    if (s.tipo === "OTRO") { doc.setFont("helvetica", N); hsCelda(doc, s.tipo_otro || "", xo, yt - 13, F - xo, 19); } else doc.line(xo + 5, yt + 1, F - 8, yt + 1);
    titulo("DATOS DEL SOLICITANTE");
    dato("NOMBRES Y APELLIDOS:", s.nombre, X + 6, F, fila(23), B);
    doc.line(M, y, M, y + 23); yt = fila(23);
    dato("ÁREA:", s.area, X + 6, M, yt, B); dato("CARGO:", (HS.personas.find(p => p.id === s.persona_id) || {}).cargo, M + 6, F, yt, B);
    // Requerimiento: 3 filas; las solicitudes anteriores que traían más usan filas más bajas
    titulo("REQUERIMIENTO");
    const C1 = 89, C2 = 323, filas = Math.max(3, s.items.length), alto = 117 / filas, y0 = y;
    yt = fila(23); t("ÍTEM", (X + C1) / 2, yt, B, 10, cen); t("HARDWARE/SOFTWARE", (C1 + C2) / 2, yt, B, 10, cen); t("RAZÓN DE LA SOLICITUD", (C2 + F) / 2, yt, B, 10, cen);
    for (let i = 0; i < filas; i++) {
        const yf = y, it = s.items[i]; t(i + 1, (X + C1) / 2, fila(alto), N, 10, cen); if (!it) continue; doc.setFont("helvetica", N);
        hsCelda(doc, `${it.clase}: ${it.detalle}`, C1, yf, C2 - C1, alto); hsCelda(doc, it.razon, C2, yf, F - C2, alto);
    }
    doc.line(C1, y0, C1, y); doc.line(C2, y0, C2, y);
    const yl = firma(108, "FIRMA DEL SOLICITANTE", s.nombre);
    if (s.firma) try { const p = doc.getImageProperties(s.firma), an = Math.min(150, 40 * p.width / p.height), al = an * p.height / p.width; doc.addImage(s.firma, "PNG", M - an / 2, yl - al - 1, an, al); } catch (e) {}
    y += 14;
    // Sistemas y Gerencia
    const si = ["AUTORIZADA", "ENTREGADA"].includes(s.estado), no = s.estado === "RECHAZADA";
    titulo("REVISIÓN Y AUTORIZACIÓN (USO EXCLUSIVO DE SISTEMAS Y GERENCIA)");
    yt = fila(25); t("Disponibilidad:", X + 6, yt); casillas([["HAY EN STOCK", s.disponibilidad === "STOCK"], ["HAY QUE COMPRAR", s.disponibilidad === "COMPRA"]], 125, yt);
    yt = fila(25); t("Decisión:", X + 6, yt); casillas([["AUTORIZADO", si], ["NO AUTORIZADO", no]], 125, yt);
    dato("Observación o motivo:", s.nota, X + 6, F, fila(28));
    // Las dos firmas, una al lado de la otra
    const yf = y; fila(128); doc.line(M, yf, M, y);
    [[X, "RECIBIDO POR IT", HS_TECNICO, s.fecha_revision], [M, "FIRMA DE GERENCIA", HS_GERENTE, s.fecha_autorizacion]].forEach(([x, txt, nombre, fecha]) => {
        const m = x + W / 4; doc.line(m - 95, yf + 70, m + 95, yf + 70); t(txt, m, yf + 84, B, 10, cen);
        dato("Nombre:", nombre, x + 12, x + W / 2, yf + 102); dato("Fecha:", fecha || "", x + 12, x + W / 2, yf + 119);
    });
    t(`Si se autoriza, la entrega se registra en el Acta de Entrega de Equipo (${HS_FORMATO.acta}).`, X + 6, fila(21), N, 9);
    t(`Solicitud N° ${hsNum(s.id)}${s.estado === "ANULADA" ? " — ANULADA" : ""}`, F, y + 12, N, 7.5, { align: "right" });
    doc.save(`REG-B-TIC-001_Solicitud_${hsNum(s.id)}_${s.nombre.replace(/[^A-ZÑÁÉÍÓÚÜ0-9]+/gi, "_")}.pdf`);
}

// ==================== NOMBRE OFICIAL: RECONOCER A LA PERSONA ====================
const hsClave = t => normNom(t).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
const hsPalabras = t => hsClave(t).split(" ").filter(x => x && !["DE", "DEL", "LA", "LAS", "LOS", "Y", "ING", "LIC", "TNLGA", "TNLGO", "TLGO", "TLGA", "SR", "SRA", "SRTA", "DR", "DRA", "ECON", "ABG", "ARQ"].includes(x));
// Una sola letra distinta en medio de una palabra larga (GONZALES/GONZALEZ sí; MARCELO/MARCELA no)
function hsCasiIgual(a, b) {
    if (a === b) return true;
    if (Math.min(a.length, b.length) < 6 || Math.abs(a.length - b.length) > 1 || a[0] !== b[0]) return false;
    if (/[AO]$/.test(a) && /[AO]$/.test(b) && a.slice(0, -1) === b.slice(0, -1)) return false;
    if (a + "A" === b || b + "A" === a || a + "O" === b || b + "O" === a) return false;
    let i = 0; while (i < a.length && a[i] === b[i]) i++;
    let x = a.length, y = b.length; while (x > i && y > i && a[x - 1] === b[y - 1]) { x--; y--; }
    return x - i <= 1 && y - i <= 1;
}
// ¿Todas las palabras del nombre más corto están en el más largo, en cualquier orden? (mínimo dos)
function hsCoincide(a, b, conErrores) {
    let p = hsPalabras(a), q = hsPalabras(b); if (p.length > q.length) [p, q] = [q, p];
    if (p.filter(x => x.length > 1).length < 2) return false;
    const libres = q.slice();   // las iniciales (JUAN C. PEREZ) se comparan al final
    return p.sort((x, y) => y.length - x.length).every(x => { const i = libres.findIndex(y => x.length === 1 ? y[0] === x : (conErrores ? hsCasiIgual(x, y) : x === y)); if (i < 0) return false; libres.splice(i, 1); return true; });
}
const hsNA = v => /^\s*N\s*\/\s*A\s*$/i.test(v || "");   // "N/A" no son dos nombres
const hsDigitos = c => String(c || "").replace(/\D/g, "");
// Seguro: misma cédula, mismo nombre (sin importar tildes ni orden) o una forma ya reconocida antes
function hsBuscarSeguro(nombre, cedula) {
    const c = hsDigitos(cedula), k = hsClave(nombre), orden = t => hsPalabras(t).sort().join(" "), o = orden(nombre);
    if (c.length >= 9) { const p = HS.personas.find(x => hsDigitos(x.cedula) === c); if (p) return p; }
    if (!k) return null;
    const exacta = HS.personas.find(x => hsClave(x.nombre) === k); if (exacta) return exacta;
    const l = HS.personas.filter(x => (x.alias || []).some(a => hsClave(a) === k) || (o && orden(x.nombre) === o));
    return l.length === 1 ? l[0] : null;
}
// También acepta nombres incompletos, solo si hay una única persona posible
function hsBuscar(nombre, cedula) {
    const s = hsBuscarSeguro(nombre, cedula); if (s) return s;
    const l = HS.personas.filter(x => hsCoincide(nombre, x.nombre));
    return l.length === 1 ? l[0] : null;
}
function nombreOficial(nombre, cedula) { const p = hsBuscarSeguro(nombre, cedula); return p ? p.nombre : String(nombre || ""); }

// Campos donde se escribe el nombre de una persona, y los que se completan con sus datos si están vacíos
const HS_CAMPOS = {
    "eq-responsable": { area: "eq-area" }, "eq-responsable_2": { area: "eq-area_2" }, "eq-responsable_3": { area: "eq-area_3" },
    "ed-responsable": { area: "ed-area" }, "ed-responsable_2": { area: "ed-area_2" }, "ed-responsable_3": { area: "ed-area_3" },
    "cr-u1": { cedula: "cr-c1", cargo: "cr-ca1", area: "cr-dep" }, "cr-u2": { cedula: "cr-c2", cargo: "cr-ca2" }, "cr-sup": { cargo: "cr-csup" },
    "mt-solicitante": {}, "acc-resp": {}
};
document.addEventListener("change", e => {
    const otros = HS_CAMPOS[e.target.id]; if (!otros || !HS.cargado || !HS.personas.length) return;
    const inp = e.target, v = inp.value.trim(), aviso = inp.nextElementSibling?.classList.contains("hs-aviso") ? inp.nextElementSibling : null;
    aviso?.remove(); if (!v || hsNA(v)) return;
    const partes = v.split("/").map(x => x.trim()).filter(Boolean), pers = partes.map(x => hsBuscar(x));
    inp.value = partes.map((x, i) => pers[i] ? pers[i].nombre : x.toUpperCase()).join(" / ");
    if (partes.length === 1 && pers[0]) Object.entries(otros).forEach(([k, id]) => { const o = hsEl(id); if (o && !o.value.trim() && pers[0][k]) o.value = pers[0][k]; });
    if (pers.some(p => !p)) {
        const d = document.createElement("div"); d.className = "hs-aviso"; d.style.cssText = "font-size:10.5px; font-weight:bold; color:#b45309;";
        d.textContent = "⚠ No está en la lista de Personal. Revise el nombre o agréguelo allí."; inp.after(d);
    }
});
document.addEventListener("reset", e => e.target.querySelectorAll(".hs-aviso").forEach(x => x.remove()));

// Todos los lugares del sistema donde hay nombres de personas
const HS_LUGARES = [["equipos", "Equipos", ["responsable", "responsable_2", "responsable_3"]], ["correos", "Correos", ["u1", "u2", "sup"]], ["mantenimientos", "Mantenimientos", ["solicitante"]], ["accesos", "Accesos", ["resp", "respEq"]]];
function hsRecorrerNombres(fn) {   // fn(nombre, módulo) devuelve el nombre nuevo, o nada para dejarlo igual
    let n = 0;
    HS_LUGARES.forEach(([lista, modulo, campos]) => (DB[lista] || []).forEach(r => campos.forEach(k => {
        const v = String(r[k] || ""); if (!v.trim() || hsNA(v)) return;
        let cambio = false;
        const nuevo = v.split("/").map(x => { const t = normNom(x), o = t && fn(t, modulo); if (o && o !== x.trim()) { cambio = true; return o; } return x.trim(); }).join(" / ");
        if (cambio) { r[k] = nuevo; n++; }
    })));
    return n;
}
let _hsUni = [];
async function hsAbrirUnificar() {
    await hsCargar();
    if (!HS.personas.length) return alert("Primero agregue las personas a la lista.");
    const m = new Map(), oficiales = new Set(HS.personas.map(p => p.nombre));
    hsRecorrerNombres((t, mod) => { if (oficiales.has(t)) return; const x = m.get(t) || { nombre: t, donde: {} }; x.donde[mod] = (x.donde[mod] || 0) + 1; m.set(t, x); });
    _hsUni = [...m.values()].map(x => {
        const p = hsBuscar(x.nombre), parecidas = p ? [] : HS.personas.filter(q => hsCoincide(x.nombre, q.nombre, true));
        return { ...x, id: p ? p.id : (parecidas.length === 1 ? parecidas[0].id : ""), seguro: !!p };
    }).sort((a, b) => b.seguro - a.seguro || !!b.id - !!a.id || a.nombre.localeCompare(b.nombre, "es"));
    if (!_hsUni.length) return alert("✅ Todos los nombres del sistema ya coinciden con la lista de Personal.");
    const ops = HS.personas.map(p => `<option value="${p.id}">${esc(p.nombre)}</option>`).join("");
    hsEl("hs-uni-tbody").innerHTML = _hsUni.map((x, i) => `<tr style="cursor:default;" ${x.seguro ? "" : 'class="alerta-naranja"'}><td><input type="checkbox" id="hs-uni-ok-${i}" ${x.seguro ? "checked" : ""}></td><td style="text-align:left;">${esc(x.nombre)}</td><td>${Object.entries(x.donde).map(([k, n]) => `${k} (${n})`).join(", ")}</td><td><select id="hs-uni-${i}" onchange="hsEl('hs-uni-ok-${i}').checked = !!this.value"><option value="">— No es una persona de la lista —</option>${ops}</select></td></tr>`).join("");
    _hsUni.forEach((x, i) => { hsEl("hs-uni-" + i).value = x.id; });
    hsEl("modal-hs-unificar").classList.remove("hidden");
}
async function hsUnificar() {
    const cambios = new Map(), alias = new Map();
    _hsUni.forEach((x, i) => {
        const p = hsEl("hs-uni-ok-" + i).checked && HS.personas.find(q => String(q.id) === hsEl("hs-uni-" + i).value); if (!p) return;
        cambios.set(x.nombre, p.nombre); alias.set(p.id, [...(alias.get(p.id) || []), x.nombre]);
    });
    if (!cambios.size) return alert("No hay nombres marcados con una persona elegida.");
    if (!confirm(`Se cambiarán ${cambios.size} forma(s) de escribir nombres por el nombre oficial en todos los módulos.\n\nEsto no se puede deshacer; conviene tener un «Respaldo» reciente. ¿Continuar?`)) return;
    // Se trabaja sobre lo último que hay en la nube, por si otra computadora guardó algo
    if (nubeActiva && !(await cargarDBDesdeNube())) return alert("No se pudo leer la nube. No se cambió nada.");
    try { for (const [id, l] of alias) await hsApi("/api/hs/personas/" + id, "PATCH", { alias: l }); }
    catch (e) { return alert("No se cambió ningún registro: " + e.message); }
    const n = hsRecorrerNombres(t => cambios.get(t));
    guardarDB(); cerrarModales(); await hsCargar();
    alert(`✅ Listo: ${n} dato(s) actualizados con el nombre oficial.`);
}

// ==================== PERSONAL Y CÓDIGOS QR ====================
function hsPersonasVisibles() { const q = normNom(hsEl("hs-buscar-per").value); return HS.personas.filter(p => !q || `${p.nombre} ${p.cedula} ${p.area} ${p.cargo}`.toUpperCase().includes(q)); }
function hsRenderPersonas() {
    const tb = hsEl("hs-tbody-per"), lista = hsPersonasVisibles(), n = {};
    HS.solicitudes.forEach(s => { n[s.persona_id] = (n[s.persona_id] || 0) + 1; });
    tb.innerHTML = lista.length ? "" : `<tr><td colspan="7" style="padding:18px; color:#64748b;">${HS.personas.length ? "Nadie coincide con la búsqueda." : "Agregue una persona o use los botones verdes para traerlas del sistema o de un Excel."}</td></tr>`;
    lista.forEach(p => {
        const tr = document.createElement("tr"); if (p.id === hsSelPer) tr.classList.add("selected"); if (!p.activo) tr.classList.add("fila-gris");
        tr.onclick = () => { hsSelPer = p.id; hsRenderPersonas(); };
        tr.innerHTML = `<td onclick="event.stopPropagation()"><input type="checkbox" ${hsMarcadas.has(p.id) ? "checked" : ""} onchange="hsMarcar(${p.id}, this.checked)"></td><td title="${esc((p.alias || []).length ? "También escrito: " + p.alias.join(", ") : "")}">${esc(p.nombre)}</td><td>${esc(p.cedula)}</td><td>${esc(p.area)}</td><td>${esc(p.cargo)}</td><td>${n[p.id] || 0}</td><td><b style="color:${p.activo ? "#15803d" : "#6b7280"};">${p.activo ? "ACTIVO" : "DESACTIVADO"}</b></td>`;
        tb.appendChild(tr);
    });
    hsEl("hs-lista-areas").innerHTML = [...new Set(HS.personas.map(p => p.area).filter(Boolean))].map(a => `<option value="${esc(a)}">`).join("");
    hsInfoMarcadas(); hsMostrarQR();
}
function hsMarcar(id, si) { if (si) hsMarcadas.add(id); else hsMarcadas.delete(id); hsInfoMarcadas(); }
function hsMarcarTodos(si) { hsPersonasVisibles().forEach(p => si ? hsMarcadas.add(p.id) : hsMarcadas.delete(p.id)); hsRenderPersonas(); }
function hsInfoMarcadas() {
    hsEl("hs-sel-info").textContent = hsMarcadas.size ? `${hsMarcadas.size} persona(s) marcada(s)` : "";
    const v = hsPersonasVisibles(), n = v.filter(p => hsMarcadas.has(p.id)).length, t = hsEl("hs-todos"); t.checked = v.length > 0 && n === v.length; t.indeterminate = n > 0 && n < v.length;
}
const hsPersona = () => HS.personas.find(p => p.id === hsSelPer);
function hsPersonaElegida() { const p = hsPersona(); if (!p) alert("Seleccione una persona de la lista."); return p; }
function hsMostrarQR() {
    const p = hsPersona(), box = hsEl("hs-qr-box"); box.classList.toggle("hidden", !p || !p.activo); if (!p || !p.activo) return;
    hsEl("hs-qr-canvas").innerHTML = ""; new QRCode(hsEl("hs-qr-canvas"), { text: hsEnlace(p), width: 150, height: 150, correctLevel: QRCode.CorrectLevel.M });
    hsEl("hs-qr-nombre").textContent = `${p.nombre} — ${p.area || ""}`;
}
function hsCopiarEnlace() { const p = hsPersonaElegida(); if (!p) return; navigator.clipboard?.writeText(hsEnlace(p)).catch(() => {}); prompt(`Enlace personal de ${p.nombre}:`, hsEnlace(p)); }
const HS_DATOS = ["nombres", "apellidos", "cedula", "area", "cargo"];
function hsVistaNombre() { const n = normNom(hsEl("hs-nombres").value + " " + hsEl("hs-apellidos").value); hsEl("hs-vista-nombre").innerHTML = n ? `Nombre oficial: <b>${esc(n)}</b>` : ""; }
function hsLimpiarForm() { hsEditId = null; hsEl("hs-form-per").reset(); hsEl("hs-cedula").style.borderColor = ""; hsVistaNombre(); hsEl("hs-form-titulo").textContent = "AGREGAR PERSONA"; hsEl("hs-btn-guardar").textContent = "💾 Guardar persona"; hsEl("hs-btn-cancelar").classList.add("hidden"); }
async function hsGuardarPersona(e) {
    e.preventDefault();
    const d = {}; HS_DATOS.forEach(k => d[k] = normNom(hsEl("hs-" + k).value));
    if (!d.nombres || !d.apellidos || !d.area) return alert("Complete los nombres, los apellidos y el área.");
    if (d.cedula && !cedulaValida(d.cedula) && !confirm("La cédula no parece válida. ¿Guardar igual?")) return;
    const nombre = `${d.nombres} ${d.apellidos}`, ant = HS.personas.find(p => p.id === hsEditId);
    if (!ant) {
        const ya = hsBuscarSeguro(nombre, d.cedula); if (ya) return alert(`Esa persona ya está en la lista como ${ya.nombre}.`);
        const par = HS.personas.find(p => hsCoincide(nombre, p.nombre, true));
        if (par && !confirm(`Se parece a ${par.nombre}, que ya está en la lista. ¿Es otra persona?`)) return;
    }
    const r = ant ? await hsCambio("/api/hs/personas/" + ant.id, "PATCH", d) : await hsCambio("/api/hs/personas", "POST", { personas: [d] });
    if (!r) return;
    hsLimpiarForm(); const p = HS.personas.find(x => x.nombre === nombre); if (p) hsSelPer = p.id;
    hsRenderPersonas();
    // Si se corrigió el nombre, se corrige también en los demás módulos
    if (ant && ant.nombre !== nombre) {
        if (nubeActiva && !(await cargarDBDesdeNube())) return alert("El nombre se corrigió en Personal, pero no se pudo leer la nube para corregirlo en los demás módulos. Use «Unificar nombres».");
        const n = hsRecorrerNombres(t => t === ant.nombre ? nombre : null);
        if (n) { guardarDB(); alert(`El nombre también se corrigió en ${n} dato(s) de los demás módulos.`); }
    }
}
function hsEditarPersona() {
    const p = hsPersonaElegida(); if (!p) return;
    hsEditId = p.id; HS_DATOS.forEach(k => hsEl("hs-" + k).value = p[k] || ""); hsVistaNombre();
    hsEl("hs-form-titulo").textContent = "EDITAR PERSONA"; hsEl("hs-btn-guardar").textContent = "💾 Guardar cambios (el QR no cambia)"; hsEl("hs-btn-cancelar").classList.remove("hidden");
}
function hsExcelPersonal() {
    if (!HS.personas.length) return alert("La lista está vacía.");
    const ws = XLSX.utils.json_to_sheet(HS.personas.map(p => ({ NOMBRES: p.nombres, APELLIDOS: p.apellidos, "NOMBRE OFICIAL": p.nombre, "CÉDULA": p.cedula || "", "ÁREA": p.area || "", CARGO: p.cargo || "", ESTADO: p.activo ? "ACTIVO" : "INACTIVO" }))); ws["!cols"] = [22, 24, 40, 13, 22, 26, 10].map(wch => ({ wch }));
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, "PERSONAL"); XLSX.writeFile(wb, "Personal_TRANSTUNDAYME.xlsx");
}
async function hsActivar() {
    const p = hsPersonaElegida(); if (!p) return;
    if (p.activo && !confirm(`¿Desactivar a ${p.nombre}? Su QR dejará de funcionar y ya no saldrá en las listas para elegir. Sus registros se conservan y puede activarlo otra vez.`)) return;
    await hsCambio("/api/hs/personas/" + p.id, "PATCH", { activo: !p.activo });
}
async function hsNuevoQR() {
    const p = hsPersonaElegida(); if (!p) return;
    if (!confirm(`¿Crear un QR nuevo para ${p.nombre}? La tarjeta que ya tiene impresa DEJARÁ DE FUNCIONAR y habrá que imprimir otra.`)) return;
    await hsCambio("/api/hs/personas/" + p.id, "PATCH", { nuevo_qr: true });
}
async function hsEliminarPersona() {
    const p = hsPersonaElegida(); if (!p || !confirm(`¿Eliminar a ${p.nombre} y su QR?`)) return;
    if (await hsCambio("/api/hs/personas/" + p.id, "DELETE")) { hsMarcadas.delete(p.id); if (hsEditId === p.id) hsLimpiarForm(); hsSelPer = null; hsRenderPersonas(); }
}
// Nombres de pila comunes: ayudan a saber si un nombre viene como NOMBRES APELLIDOS o al revés
const HS_PILA = new Set("JENNIFER MARIA JOSE LUIS JUAN CARLOS JORGE MANUEL ANGEL ANA ROSA CARMEN MARTHA PATRICIA DIANA GABRIELA KAREN KATHERINE KATERINE VERONICA SANDRA MONICA PAOLA ANDREA DANIELA DANIEL DAVID DIEGO CRISTIAN CHRISTIAN FERNANDO FERNANDA EDUARDO EDISON EDWIN BYRON BAYRON WILSON WILMER FRANKLIN FREDDY MILTON MARCO MARIO MIGUEL PEDRO PABLO PAUL ROBERTO RICARDO RAUL VICTOR VICENTE XAVIER JAVIER HENRY HUGO IVAN JAIME JHON JOHN JONATHAN JONNATHAN KEVIN KLEVER CLEVER LENIN LEONARDO MAURICIO NELSON OSCAR PATRICIO RENE RODRIGO RUBEN SANTIAGO SEGUNDO SERGIO STALIN WALTER WASHINGTON ALEX ALEXANDER ALEXANDRA ALEXIS ANDRES ANTONIO BRYAN CESAR DARWIN ESTEBAN FABIAN FAUSTO FRANCISCO GABRIEL GALO GEOVANNY GIOVANNY GONZALO GUILLERMO GUSTAVO JESSICA JESSENIA YESSENIA JOHANNA JOHANA KARLA CARLA LAURA LORENA LUCIA LUISA MARCELA MARCELO MARGARITA MARIANA MAYRA MIRIAN NANCY NATALY NATALIA NELLY SILVIA SONIA STEFANY TANIA TATIANA VALERIA VANESSA XIMENA ELENA ELIZABETH ERIKA ESTEFANIA EVELYN GLADYS GLORIA GUADALUPE INES ISABEL".split(" "));
function hsSeparar(nombre) {
    const w = normNom(nombre).split(" "), pila = i => HS_PILA.has(hsClave(w[i] || "")), n = w.length;
    if (n < 2) return { nombres: w[0] || "", apellidos: "" };
    const corte = n > 3 ? n - 2 : 1;   // JENNIFER MARCA · JENNIFER MARCA RUIZ · JENNIFER PAOLA MARCA RUIZ
    if (!pila(0) && pila(n > 2 ? 2 : 1)) { const c = n > 2 ? 2 : 1; return { nombres: w.slice(c).join(" "), apellidos: w.slice(0, c).join(" ") }; }
    if (n === 3 && pila(0) && pila(1)) return { nombres: w.slice(0, 2).join(" "), apellidos: w[2] };
    return { nombres: w.slice(0, corte).join(" "), apellidos: w.slice(corte).join(" ") };
}
// Junta las distintas formas de escribir a la misma persona y abre la ventana para revisarlas
function hsRevisarCandidatos(lista) {
    const grupos = []; let yaEstan = 0;
    lista.map(x => ({ ...x, nombre: normNom(x.nombre), cedula: hsDigitos(x.cedula) })).filter(x => hsClave(x.nombre).length > 3 && x.nombre !== "N/A")
        .sort((a, b) => hsPalabras(b.nombre).length - hsPalabras(a.nombre).length).forEach(x => {
            if (hsBuscar(x.nombre, x.cedula)) { yaEstan++; return; }
            let g = grupos.find(y => hsClave(y.nombre) === hsClave(x.nombre) || (x.cedula.length >= 9 && y.cedula === x.cedula));
            if (!g) { const l = grupos.filter(y => hsCoincide(y.nombre, x.nombre) && !(x.cedula && y.cedula)); if (l.length === 1) g = l[0]; }
            if (!g) { grupos.push({ ...x, area: normNom(x.area), cargo: normNom(x.cargo), alias: new Set() }); return; }
            if (x.nombre !== g.nombre) g.alias.add(x.nombre);
            ["cedula", "area", "cargo"].forEach(k => { g[k] = g[k] || normNom(x[k]); });
        });
    if (!grupos.length) return alert(yaEstan ? "Todas esas personas ya están en la lista." : "No se encontraron nombres.");
    _hsCandidatos = grupos.sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
    const inp = (i, k, v, an) => `<input type="text" data-i="${i}" data-k="${k}" value="${esc(v)}" style="width:${an}px;">`;
    hsEl("hs-imp-tbody").innerHTML = _hsCandidatos.map((p, i) => {
        const s = p.nombres && p.apellidos ? p : hsSeparar(p.nombre), par = [...HS.personas, ..._hsCandidatos].find((q, k) => {   // se marca como dudoso solo el nombre menos completo de los dos
            if (q === p || !hsCoincide(p.nombre, q.nombre, true)) return false;
            const a = hsPalabras(p.nombre).length, b = hsPalabras(q.nombre).length; return k < HS.personas.length || a < b || (a === b && k - HS.personas.length < i);
        });
        const duda = par ? `Se parece a ${par.nombre}` : (!s.apellidos ? "Falta el apellido" : "");
        return `<tr style="cursor:default;" ${duda ? 'class="alerta-naranja"' : ""}><td><input type="checkbox" data-i="${i}" data-k="ok" ${duda ? "" : "checked"}></td><td>${inp(i, "nombres", s.nombres, 150)}</td><td><button type="button" class="btn" style="background:#64748b; padding:4px 7px;" title="Intercambiar nombres y apellidos" onclick="hsInvertir(${i})">⇄</button></td><td>${inp(i, "apellidos", s.apellidos, 150)}</td><td>${inp(i, "cedula", p.cedula, 92)}</td><td>${inp(i, "area", p.area, 120)}</td><td>${inp(i, "cargo", p.cargo, 120)}</td><td style="white-space:normal; text-align:left; min-width:130px;">${duda ? `<b>${esc(duda)}</b><br>` : ""}${esc([...p.alias].join(", "))}</td></tr>`;
    }).join("");
    hsEl("modal-hs-importar").classList.remove("hidden");
}
const hsImp = (i, k) => document.querySelector(`#hs-imp-tbody [data-i="${i}"][data-k="${k}"]`);
function hsInvertir(i) { const a = hsImp(i, "nombres"), b = hsImp(i, "apellidos"); [a.value, b.value] = [b.value, a.value]; }
async function hsImportarSistema() {
    await hsCargar(); if (!HS.cargado) return;
    const l = [], poner = (nombres, area, cargo, cedula) => hsNA(nombres) || String(nombres || "").split("/").forEach((nombre, i, t) => l.push({ nombre, area, cargo, cedula: t.length === 1 ? cedula : "" }));
    (DB.correos || []).filter(c => c.estado !== "DESVINCULADO").forEach(c => { poner(c.u1, c.dep, c.ca1, c.c1); poner(c.u2, c.dep, c.ca2, c.c2); poner(c.sup, "", c.csup); });
    (DB.equipos || []).filter(e => e.estado !== "BAJA").forEach(e => { poner(e.responsable, e.area); poner(e.responsable_2, e.area_2); poner(e.responsable_3, e.area_3); });
    hsRevisarCandidatos(l);
}
async function hsImportarExcel(f) {
    if (!f) return; await hsCargar(); if (!HS.cargado) return;
    try {
        const wb = XLSX.read(await f.arrayBuffer()), l = [];
        wb.SheetNames.forEach(hoja => {
            const filas = XLSX.utils.sheet_to_json(wb.Sheets[hoja], { header: 1, raw: false, defval: "" });
            const cab = filas.findIndex(r => r.filter(x => /NOMBRE|APELLIDO|CEDULA|CARGO|AREA|DEPARTAMENTO/.test(hsClave(x))).length >= 2); if (cab < 0) return;
            const H = filas[cab].map(hsClave), col = re => H.findIndex(x => re.test(x));
            const ape = col(/^APELLIDOS?$/), cNom = ape >= 0 ? col(/^NOMBRES?$/) : col(/NOMBRE|APELLIDO/), ced = col(/CEDULA|IDENTIFICACION|^C ?I$/), area = col(/AREA|DEPARTAMENTO/), cargo = col(/CARGO|PUESTO/);
            if (cNom < 0) return;
            filas.slice(cab + 1).forEach(r => {
                const nombres = normNom(r[cNom]), apellidos = ape >= 0 ? normNom(r[ape]) : ""; if (!nombres || /^(TOTAL|ELABORADO|REVISADO|APROBADO)/.test(nombres)) return;
                let c = hsDigitos(r[ced]); if (c.length === 9) c = "0" + c;   // Excel quita el 0 inicial
                l.push({ nombre: `${nombres} ${apellidos}`, ...(apellidos ? { nombres, apellidos } : {}), cedula: c, area: area >= 0 ? r[area] : "", cargo: cargo >= 0 ? r[cargo] : "" });
            });
        });
        if (!l.length) return alert("No se encontró una columna de nombres en ese Excel. Debe tener títulos como NOMBRES, APELLIDOS, CÉDULA, ÁREA y CARGO.");
        hsRevisarCandidatos(l);
    } catch (e) { alert("No se pudo leer el Excel: " + e.message); }
}
async function hsImportar() {
    const personas = _hsCandidatos.map((p, i) => { if (!hsImp(i, "ok").checked) return null; const d = { alias: [p.nombre, ...p.alias] }; HS_DATOS.forEach(k => d[k] = normNom(hsImp(i, k).value)); d.alias = d.alias.filter(a => a !== `${d.nombres} ${d.apellidos}`); return d; }).filter(Boolean);
    if (!personas.length) return alert("Marque al menos una persona.");
    const mala = personas.find(d => !d.nombres || !d.apellidos); if (mala) return alert(`Complete nombres y apellidos de «${mala.nombres || mala.apellidos}», o desmárquelo.`);
    const r = await hsCambio("/api/hs/personas", "POST", { personas });
    if (r) { cerrarModales(); alert(`${r.agregadas} persona(s) agregadas.${r.repetidas ? ` ${r.repetidas} no se agregaron porque su nombre o cédula ya existe.` : ""}\n\nAhora use «Unificar nombres» para corregirlos en los demás módulos.`); }
}
// Tarjetas de 85 x 54 mm (tamaño credencial), 10 por hoja A4
async function hsPdfTarjetas() {
    let lista = HS.personas.filter(p => hsMarcadas.has(p.id));
    if (!lista.length) {
        if (!confirm("No marcó a nadie. ¿Imprimir las tarjetas de TODAS las personas activas?")) return;
        lista = HS.personas;
    }
    lista = lista.filter(p => p.activo);
    if (!lista.length) return alert("No hay personas con QR activo para imprimir.");
    const doc = new window.jspdf.jsPDF({ unit: "mm", format: "a4" }), logo = await hsLogo(), w = 85, h = 54;
    for (let i = 0; i < lista.length; i++) {
        const p = lista[i], k = i % 10; if (i && !k) doc.addPage();
        const x = 17 + (k % 2) * (w + 6), y = 9 + Math.floor(k / 2) * (h + 2);
        doc.setDrawColor(150); doc.setLineWidth(0.2); doc.rect(x, y, w, h);
        doc.setFillColor(230, 60, 44); doc.rect(x, y, w, 2, "F");
        const qr = await crearQRPngDataURL(hsEnlace(p), 400); if (qr) doc.addImage(qr, "PNG", x + 4, y + 8, 38, 38);
        hsPonerLogo(doc, logo, x + 46, y + 5, 35, 12);
        const cx = x + 63.5; let yy = y + 23;
        doc.setTextColor(0); doc.setFont("helvetica", "bold"); doc.setFontSize(9);
        let l = doc.splitTextToSize(p.nombre, 36); if (l.length > 3) { doc.setFontSize(7); l = doc.splitTextToSize(p.nombre, 36); }
        doc.text(l, cx, yy, { align: "center" }); yy += l.length * 3.8 + 0.6;
        doc.setFont("helvetica", "normal"); doc.setFontSize(7); doc.setTextColor(70);
        doc.text(doc.splitTextToSize(p.area || "", 36).slice(0, 2), cx, yy, { align: "center" });
        doc.setTextColor(184, 38, 26); doc.setFont("helvetica", "bold"); doc.setFontSize(7);
        doc.text(["Escanee para solicitar", "hardware o software"], cx, y + 43, { align: "center" });
        doc.setTextColor(90); doc.setFont("helvetica", "normal"); doc.setFontSize(5.8); doc.text("QR personal: no lo comparta", x + 23, y + 50, { align: "center" });
    }
    doc.save(`Tarjetas_QR_Solicitudes_${lista.length}.pdf`);
}
// Restaura desde un respaldo, en partes para no enviar demasiado de una vez
async function hsRestaurar(d) {
    await hsApi("/api/hs/restaurar", "POST", { personas: d.personas || [] });
    const s = d.solicitudes || [];
    for (let i = 0; i < s.length; i += 40) await hsApi("/api/hs/restaurar", "POST", { solicitudes: s.slice(i, i + 40) });
}
