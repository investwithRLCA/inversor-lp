/*
 * Pestaña «Mensual» del Vigía — la parte con pantalla. La lógica de cálculo
 * está en mensual.js (pura, probada con Node).
 *
 * PRIVACIDAD: tus compras y ventas se guardan SOLO en este navegador
 * (localStorage). No se envían a Supabase, ni a GitHub, ni a ningún sitio:
 * el repositorio es público y por eso la cartera no puede vivir allí.
 * Consecuencia: si borras los datos del navegador se pierden → usa «Exportar».
 */
(function () {
  "use strict";
  const M = window.Mensual;
  const CLAVE_OPS = "vigia.mensual.ops.v1";
  const CLAVE_CFG = "vigia.mensual.cfg.v1";
  const CLAVE_DIV = "vigia.mensual.div.v1";     // dividendos cobrados (en €), solo en este iPhone

  let informe = null;          // JSON público del mes
  let estadoCarga = "idle";    // idle | cargando | ok | vacio | sinTabla | error
  let mensajeError = "";
  let ops = [];
  let divs = [];
  let cfg = { impuesto: 0.21, importe: "", paquete: "lynch_p" };
  let almacenamientoOk = true;
  let abiertos = new Set();    // tarjetas desplegadas
  let prefill = null;
  let aviso = "", avisoTipo = "info", avisoIr = "";   // mensaje arriba de la pantalla (hasta cerrarlo o cambiar de pestaña)
  let vista = "mes";           // mes | empresas | cartera | mas  (las fichas del bot viven en #lista)

  const $m = document.getElementById("mensual");

  // ───────────── utilidades ─────────────
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (n, d = 2) => (n == null || !isFinite(n)) ? "—" : Number(n).toLocaleString("es-ES", { minimumFractionDigits: d, maximumFractionDigits: d });
  const usd = (n, d = 2) => (n == null || !isFinite(n)) ? "—" : num(n, d) + " $";
  const pct = (n, d = 0) => (n == null || !isFinite(n)) ? "—" : num(n * 100, d) + " %";
  const signo = (n, d = 2) => (n == null || !isFinite(n)) ? "—" : (n > 0 ? "+" : "") + num(n, d);
  const fecha = (iso) => iso ? new Date(iso + "T00:00:00").toLocaleDateString("es-ES", { day: "2-digit", month: "short", year: "numeric" }) : "—";

  function leer(clave, defecto) {
    try { const t = localStorage.getItem(clave); return t ? JSON.parse(t) : defecto; }
    catch (e) { almacenamientoOk = false; return defecto; }
  }
  function guardar(clave, valor) {
    try { localStorage.setItem(clave, JSON.stringify(valor)); }
    catch (e) { almacenamientoOk = false; }
  }
  function cargarLocal() {
    const o = leer(CLAVE_OPS, []);
    ops = (Array.isArray(o) ? o : []).map((x) => M.normalizarOperacion(x).op).filter(Boolean);
    cfg = { ...cfg, ...leer(CLAVE_CFG, {}) };
    const d = leer(CLAVE_DIV, []);
    divs = (Array.isArray(d) ? d : []).map((x) => M.normalizarDividendo(x).div).filter(Boolean);
  }
  const cobradoDe = (lista) => lista.reduce((s, d) => s + d.eur, 0);
  const splitsPublicos = () => (preciosPublicos && preciosPublicos.splits) || null;
  /** Tus operaciones en acciones de hoy (tras un split tienes más acciones, cada una más barata). */
  const opsHoy = () => M.ajustarSplits(ops, splitsPublicos(), M.hoyISO());
  /** Los dividendos que te tocan, calculados solos con tus acciones del día de corte (precios.json trae lo que pagó
   *  cada acción), más los que apuntaste a mano, que sustituyen al estimado de ese pago. */
  const divsAuto = () => M.dividendosEstimados(ops, preciosPublicos && preciosPublicos.dividendos, splitsPublicos(), M.hoyISO(), fxAhora());
  const divsTodos = () => M.combinarDividendos(divsAuto(), divs);

  // ───────────── carga del informe público ─────────────
  async function cargarInforme() {
    if (estadoCarga === "cargando") return;
    estadoCarga = "cargando"; pintar();
    try {
      const { data, error } = await leerVista("v_mensual_ultimo", "select=*&limit=1");
      if (error) {
        const t = `${error.code || ""} ${error.message || ""}`;
        if (/42P01|PGRST205|does not exist|schema cache|404/i.test(t)) { estadoCarga = "sinTabla"; }
        else { estadoCarga = "error"; mensajeError = error.message || String(error); }
      } else if (!data || !data.length) { estadoCarga = "vacio"; }
      else { informe = data[0].informe; estadoCarga = "ok"; }
    } catch (e) { estadoCarga = "error"; mensajeError = (e && e.message) || String(e); }
    pintar();
  }

  // ───────────── piezas de pantalla ─────────────
  function chip(texto, clase) { return `<span class="m-chip ${clase || ""}">${esc(texto)}</span>`; }

  /** Dólares por euro de ahora: el de la lista del mes (se pone al día cada hora con la bolsa abierta) o el último visto. */
  function fxAhora() {
    const v = listaPublica && Number(listaPublica.eurusd);
    if (v > 0.3 && v < 5) return v;
    const g = cfg.fx && Number(cfg.fx.v);
    return g > 0.3 && g < 5 ? g : null;
  }

  /** Precios para valorar la cartera: los del informe del mes y, encima, los de cada hora (con la bolsa abierta)
   *  de las empresas de las listas y del S&P 500, si son más nuevos. */
  function preciosAlDia() {
    const emp = informe ? informe.empresas : {};
    const spy = informe ? informe.spy : null;
    const desde = informe ? informe.datos_a : "";
    const pp = preciosPublicos;
    const dia = pp && /^\d{4}-\d{2}-\d{2}/.test(pp.precios_de || "") ? pp.precios_de.slice(0, 10) : "";
    if (!pp || !dia || (desde && dia < desde) || !pp.precios) return { empresas: emp, spy, hoy: desde || M.hoyISO(), deHoy: false };
    const empresas = { ...emp };
    Object.entries(pp.precios).forEach(([t, p]) => { if (p > 0) empresas[t] = { ...(empresas[t] || { n: "" }), p }; });
    let spy2 = spy;
    if (spy && Array.isArray(spy.f) && pp.spy > 0 && dia > spy.f[spy.f.length - 1]) spy2 = { f: [...spy.f, dia], c: [...spy.c, pp.spy] };
    return { empresas, spy: spy2, hoy: dia, deHoy: true, texto: textoPrecios(pp.precios_de) };
  }

  /** Tu cartera valorada. Por dentro en dólares (las acciones cotizan en dólares: así se reparte y se revisa);
   *  para enseñarla, en euros: lo que pusiste, al cambio de cada compra, y lo que vale, al cambio de hoy. */
  function valoresPos() {
    const calc = M.calcular(opsHoy());
    const pa = preciosAlDia();
    const val = M.valorar(calc.posiciones, pa.empresas, M.hoyISO());
    const valorPos = {};
    val.filas.forEach((f) => { if (f.valor != null) valorPos[f.ticker] = f.valor; });
    const fx = fxAhora();
    const calcE = fx ? M.calcular(M.opsEnEuros(opsHoy(), fx)) : null;
    val.filas.forEach((f) => {
      const pe = calcE && calcE.posiciones[f.ticker];
      f.costeEur = pe ? pe.coste : null;
      f.valorEur = f.valor != null && fx ? f.valor / fx : null;
      f.plEur = f.valorEur != null && f.costeEur != null ? f.valorEur - f.costeEur : null;
      f.plPctEur = f.plEur != null && f.costeEur > 0 ? f.valorEur / f.costeEur - 1 : null;
      f.posEur = pe || null;
    });
    return { calc, val, valorPos, fx, pa };
  }
  /** Totales en euros de unas filas (solo las que tienen precio). */
  function totalesEur(filas) {
    const v = filas.filter((f) => f.valorEur != null && f.costeEur != null);
    const valor = v.reduce((s, f) => s + f.valorEur, 0), coste = v.reduce((s, f) => s + f.costeEur, 0);
    return { valor, coste, r: coste > 0 ? valor / coste - 1 : null };
  }
  const fxTexto = (fx) => `1 € = ${num(fx, 4)} $`;

  const NOMBRE_CORTO = { lynch_p: "Pequeñas", calidad_g: "Grandes", lynch_g: "Grandes (Lynch)", dividendos: "Dividendos" };
  const NOMBRE_PAQ = { corto: "1–3 años", medio: "3–5 años", largo: "5+ años", lynch_g: "Lynch grandes", lynch_p: "Pequeñas (Lynch)", calidad_g: "Grandes (calidad)", dividendos: "Dividendos" };
  // Paquetes ACTIVOS (los que se enseñan, se miden y se pueden elegir). Los retirados no superaron
  // la prueba histórica: solo se conservan sus nombres para las operaciones antiguas de la cartera.
  const PAQS_ORDEN = ["lynch_p", "calidad_g", "dividendos"];
  const CON_IWM = ["dividendos", "lynch_p"];      // se comparan con el Russell 2000
  const TIPO_LYNCH = { rapida: "crecimiento rápido", solida: "sólida", lenta: "lenta con dividendo" };
  const PAQS_RETIRADOS = ["corto", "medio", "largo", "lynch_g"];
  // La autocorrección puede reactivar un paquete retirado (p. ej. Lynch en grandes) si la revalidación mensual lo aprueba.
  const acActivos = () => ((informe && informe.autocorreccion && informe.autocorreccion.activos) || []);
  const retirado = (k) => PAQS_RETIRADOS.includes(k) && !acActivos().includes(k);
  const ordenPaqs = () => [...PAQS_ORDEN.slice(0, -1), ...acActivos().filter((k) => !PAQS_ORDEN.includes(k)), PAQS_ORDEN[PAQS_ORDEN.length - 1]];
  const nombrePaq = (k) => (retirado(k) ? NOMBRE_PAQ[k] + " (retirado)" : NOMBRE_PAQ[k] || k);
  const GRUPO_PAQ = { lynch_p: "pequenas", calidad_g: "grandes", lynch_g: "grandes" };
  const NOMBRE_GRUPO = { pequenas: "Pequeñas", grandes: "Grandes" };
  const INDICE_GRUPO = { pequenas: "Russell 2000", grandes: "S&P 500" };
  const NOMBRE_VARIANTE = { lynch_cribado: "Lynch + calidad", lynch: "Lynch (sin cribado de calidad)", calidad: "las de mejor nota de calidad",
                            calidad_precio: "calidad + más baratas", magica: "fórmula mágica de Greenblatt" };
  const VARIANTE_INICIAL = { pequenas: "lynch_cribado", grandes: "calidad" };

  /** Los paquetes del informe; si es un informe antiguo (solo candidatas), un paquete corto. */
  function paquetesDe(inf) {
    const base = baseDe(inf);
    const d = inf.dividendos;
    if (d && typeof d === "object" && !base.dividendos) {
      base.dividendos = { nombre: d.nombre, horizonte: d.horizonte, etiqueta: d.etiqueta || "Dividendos", descripcion: d.descripcion,
                          criterios: d.criterios || [], n_aptas: (d.resumen || {}).n_elegibles, candidatas: d.candidatas || [],
                          vetadas: [], en_espera: (d.en_espera || []).map((c) => ({ ticker: c.ticker, motivo: `${num(c.puntos, 0)} puntos; fuera del máximo o del tope por sector` })),
                          no_t212: d.no_t212 || [],
                          esDividendos: true };
    }
    return base;
  }
  function baseDe(inf) {
    if (inf.paquetes && Object.keys(inf.paquetes).length) return { ...inf.paquetes };
    return { corto: { nombre: "Descuento con tesis", horizonte: "1–3 años", etiqueta: "1–3 años", descripcion: "", criterios: [],
                      n_aptas: (inf.candidatas || []).length, candidatas: inf.candidatas || [],
                      vetadas: inf.vetadas || [], en_espera: inf.en_espera || [] } };
  }
  const tieneTesis = (c) => c.veredicto && c.veredicto !== "SIN_TESIS";
  const pillNivel = (c) => tieneTesis(c)
    ? `<span class="pill v-${esc(c.veredicto)}">${esc(c.veredicto.replace("_", " "))}</span>`
    : `<span class="m-chip" title="Solo ha pasado el cribado cuantitativo; aún sin análisis de IA">solo cribado</span>`;

  function lineaClave(k) {
    if (!k) return "";
    const p = [];
    if (k.roic != null) p.push(`ROIC ${num(k.roic, 0)} %`);
    if (k.crec != null) p.push(`ingresos ${num(k.crec, 1)} %/año`);
    if (k.fcf_margen != null) p.push(`caja libre ${num(k.fcf_margen, 0)} % de ventas`);
    if (k.deuda != null) p.push(k.deuda <= 0 ? "sin deuda neta" : `deuda/EBITDA ${num(k.deuda, 1)}x`);
    if (k.p_fcf != null && k.p_fcf > 0) p.push(`${num(k.p_fcf, 0)}x caja libre`);
    if (k.per != null && k.per > 0) p.push(`PER ${num(k.per, 0)}`);
    if (k.ev_ebit != null && k.ev_ebit > 0) p.push(`valor/beneficio operativo ${num(k.ev_ebit, 0)}x`);
    return p.join(" · ");
  }

  /** Cambio de veredicto en el último mes (verde si sube, naranja si baja); helpers de index.html. */
  const cambioDe = (antes, ahora, fechaISO) => (window.VigiaCambio ? window.VigiaCambio.cambioVeredicto(antes, ahora, fechaISO) : null);
  const etiquetaCambio = (cv) => (window.VigiaCambio && cv ? window.VigiaCambio.etiquetaCambio(cv) : "");

  function tarjetaCandidata(c, paquete, planEur) {
    const comp = (planEur || {})[c.ticker] || 0;
    const dosMeses = M.avisosDosMeses(c.ticker, ops, M.hoyISO());
    const ia = c.ia && !c.ia.error ? c.ia : null;
    const clave = `c:${paquete}:${c.ticker}`;
    const abierta = abiertos.has(clave);
    const avisos = (c.avisos || []).concat(dosMeses);
    const esCalidad = paquete !== "corto";
    const esDiv = paquete === "dividendos";
    const esLynch = String(paquete).startsWith("lynch");
    const ly = c.lynch || {};
    const dv = c.dividendo || {}, emp = c.empresa || {};
    const r5 = (c.rend || {})["5a"] || (c.rend || {})["3a"];
    const nr5 = (c.rend || {})["5a"] ? "5 años" : "3 años";
    const cagrDiv = dv.cagr_5a != null ? dv.cagr_5a : dv.cagr_3a;
    const gr = c.grandes || {};
    const subPrecio = esDiv ? (c.cap != null ? `cap. ${num(c.cap, 0)} M$` : "")
      : esLynch ? (ly.cap != null ? `cap. ${num(ly.cap, 0)} M$` : "")
      : paquete === "calidad_g" ? (gr.cap != null ? `cap. ${num(gr.cap, 0)} M$` : "")
      : (c.descuento != null ? `${signo(-c.descuento * 100, 0)} % vs su mediana 5a` : "");
    const cv = cambioDe(c.v_ant, c.veredicto, c.v_cambio);
    return `<article class="m-cand ${abierta ? "abierta" : ""} ${cv ? "cambio-" + cv.tipo : ""}" data-t="${esc(c.ticker)}">
      <button class="m-cab m-cab-btn" data-accion="detalle" data-t="${esc(c.ticker)}" data-k="${esc(clave)}" aria-expanded="${abierta}">
        <span><span class="m-tk">${esc(c.ticker)} ${c.doble_descuento ? '<span title="Por debajo del precio de entrada de la tesis">⭐</span>' : ""}
            ${esDiv ? chip(num(dv.rentab_div, 1) + " % dividendo", "m-bien")
              : esLynch && !tieneTesis(c) ? `<span class="m-chip" title="Solo ha pasado el filtro Lynch (los números); aún sin análisis de IA">sin IA aún</span>` : pillNivel(c)}
            ${avisos.length ? chip(avisos.length + (avisos.length === 1 ? " aviso" : " avisos"), "m-warn") : ""}</span>
          <span class="m-nombre">${esc(c.nombre)}${c.sector ? " · " + esc(c.sector) : ""}</span>${etiquetaCambio(cv)}${barraRango(c.ticker, precioVivo(c.ticker, c.precio))}</span>
        <span class="m-precio num">${num(precioVivo(c.ticker, c.precio))} $${comp > 0 ? `<small>Con tu importe: ${eur(comp)}</small>` : ""}</span>
      </button>
      <div class="m-detalle">
        ${esCalidad && c.clave ? `<p>${esc(lineaClave(c.clave))}</p>` : ""}
        ${esLynch ? `<p>PER ${num(ly.per, 0)}, beneficio por acción ${signo(ly.crec, 0)} %/año${ly.div ? ", dividendo " + num(ly.div, 1) + " %" : ""}${ly.de != null ? ", deuda/patrimonio " + num(ly.de * 100, 0) + " %" : ""}${ly.caja != null && ly.caja > 0 ? ", caja neta " + num(ly.caja, 0) + " % de lo que vale" : ""}.</p>` : ""}
        ${esDiv ? `<p>Dividendo ${usd(dv.dps)} por acción al año, ${num(dv.anios_sin_recorte, 0)} años sin recorte${cagrDiv != null ? ", crece " + signo(cagrDiv, 1) + " %/año" : ""}${emp.payout != null ? ", reparte el " + num(emp.payout, 0) + " % de su " + (emp.financiera ? "beneficio/caja" : "caja libre") : ""}${emp.dilucion_5a != null ? ", acciones en 5 años " + signo(emp.dilucion_5a, 0) + " %" : ""}.</p>` : ""}
        <div class="m-chips">
          ${esCalidad && c.puntos != null ? chip("puntos " + num(c.puntos, 0)) : ""}
          ${subPrecio ? chip(subPrecio) : ""}
          ${esCalidad && c.calidad != null ? chip("calidad " + num(c.calidad, 0)) + chip("crecimiento " + num(c.crecimiento, 0)) + chip("precio " + num(c.valoracion, 0)) : ""}
          ${esLynch ? chip(TIPO_LYNCH[ly.cat] || "—") + chip("PEG " + num(ly.peg_usado, 2), ly.peg_usado != null && ly.peg_usado <= 0.5 ? "m-bien" : "") : ""}
          ${esDiv && r5 ? chip(nr5 + ": precio " + signo(r5.precio, 1) + " + dividendo " + signo(r5.div, 1) + " = " + signo(r5.total, 1) + " %/año") : ""}
          ${ia ? chip("IA: " + ia.tipo + " (" + ia.confianza + ")", ia.tipo === "estructural" ? "m-mal" : ia.tipo === "temporal" ? "m-bien" : "") : ""}
        </div>
        ${esCalidad && (c.razones || []).length ? `<p><strong>Por qué está en esta sección:</strong></p><ul>${c.razones.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>` : ""}
        ${!esCalidad ? (ia ? `<p><strong>Por qué ha caído (IA):</strong> ${esc(ia.causa)}</p>
                ${ia.riesgo_clave ? `<p><strong>Riesgo clave:</strong> ${esc(ia.riesgo_clave)}</p>` : ""}
                ${ia.que_vigilar ? `<p><strong>Qué vigilar:</strong> ${esc(ia.que_vigilar)}</p>` : ""}`
              : `<p class="m-dim">Sin explicación de la IA en este informe.</p>`) : ""}
        ${c.salud ? `<p><strong>Último trimestre:</strong> ${esc(c.salud.resumen)}</p>` : ""}
        ${c.tesis ? `<p><strong>Tesis (IA):</strong> ${esc(c.tesis)}</p>` : ""}
        ${esDiv ? "" : tieneTesis(c)
          ? `<p><strong>Tesis:</strong> nota ${c.nota ?? "—"}/10 · rango de valor ${c.valor_min ?? "—"}–${c.valor_max ?? "—"} · precio de entrada ${c.precio_entrada ?? "—"}${c.tesis_dias != null ? ` · analizada hace ${c.tesis_dias} días` : ""}</p>`
          : esLynch ? `<p class="m-dim">Sin tesis de IA todavía: el bot la analizará en los próximos días.</p>`
          : `<p class="m-dim">Sin tesis de IA todavía: nota de cribado cuantitativo ${c.quant ?? "—"}/100.</p>`}
        ${avisos.map((a) => `<p class="m-aviso">${esc(a)}</p>`).join("")}
        ${(c.titulares || []).length ? `<p><strong>Titulares recientes</strong></p><ul>${c.titulares.map((t) => `<li>${esc(t.fecha)} · ${esc(t.titular)}</li>`).join("")}</ul>` : ""}
      </div>
    </article>`;
  }

  /** Comparador de las elegidas de la sección de dividendos: precio + dividendo = rentabilidad total. */
  function tablaDividendos(d) {
    const cs = d.candidatas || [];
    if (!cs.length) return "";
    const ref = ((d.referencia || {}).rend || {})["5a"];
    const gr = ((d.grupo || {})["5a"]) || {};
    const fila = (c) => {
      const dv = c.dividendo || {}, e = c.empresa || {}, r = (c.rend || {})["5a"];
      const cg = dv.cagr_5a != null ? dv.cagr_5a : dv.cagr_3a;
      const bate = r && ref ? r.total >= ref.total : null;
      return `<tr><td><strong>${esc(c.ticker)}</strong></td><td class="num">${num(dv.rentab_div, 1)} %</td><td class="num">${cg != null ? signo(cg, 1) + " %" : "—"}</td>
        <td class="num">${num(dv.anios_sin_recorte, 0)}</td><td class="num">${e.payout != null ? num(e.payout, 0) + " %" : "—"}</td>
        <td class="num">${e.dilucion_5a != null ? signo(e.dilucion_5a, 0) + " %" : "—"}</td>
        <td class="num">${r ? signo(r.precio, 1) : "—"}</td><td class="num">${r ? signo(r.div, 1) : "—"}</td>
        <td class="num"><strong class="${bate == null ? "" : bate ? "m-pos" : "m-neg"}">${r ? signo(r.total, 1) + " %" : "—"}</strong></td></tr>`;
    };
    return `<details class="m-det"><summary>Comparar las ${cs.length} elegidas</summary>
      <p class="m-dim">Rentabilidad anual media de los últimos 5 años = lo que ha subido el precio + lo que ha dado de dividendo. Verde = mejor que el Russell 2000. Son empresas que hoy siguen cotizando (supervivientes): dice lo que pasó, no lo que pasará.</p>
      <div class="m-scroll"><table class="m-tabla m-comp"><tr><th>Empresa</th><th>Dividendo</th><th>Crece/año</th><th>Años sin recorte</th><th>Reparte</th><th>Acciones 5a</th><th>Precio 5a</th><th>+ Dividendo</th><th>= Total/año</th></tr>
      ${cs.map(fila).join("")}
      ${ref ? `<tr class="m-ref"><td>Russell 2000 (IWM)</td><td></td><td></td><td></td><td></td><td></td><td class="num">${signo(ref.precio, 1)}</td><td class="num">${signo(ref.div, 1)}</td><td class="num"><strong>${signo(ref.total, 1)} %</strong></td></tr>` : ""}
      ${gr.total != null ? `<tr class="m-ref"><td>Mediana de las elegibles${gr.n ? " (" + gr.n + ")" : ""}</td><td></td><td></td><td></td><td></td><td></td><td class="num">${signo(gr.precio, 1)}</td><td class="num">${gr.precio != null ? signo(gr.total - gr.precio, 1) : "—"}</td><td class="num"><strong>${signo(gr.total, 1)} %</strong></td></tr>` : ""}
      </table></div></details>`;
  }

  // ───────────── comprar en Trading 212 (botón «Comprar ahora» → script «Vigia Compra» de Scriptable) ─────────────
  // Tú escribes cuánto inviertes y cómo se reparte entre secciones; «Comprar ahora» abre el script del
  // iPhone con eso y con lo que ya tienes, que reparte entre empresas con la misma regla que esta
  // pantalla (M.planCompra) y, tras UNA confirmación, compra. Nada de esto sale de tu móvil.
  const NOMBRE_SCRIPT = "Vigia Compra";
  const urlScriptable = (q) => "scriptable:///run?scriptName=" + encodeURIComponent(NOMBRE_SCRIPT) + "&" + q;

  // «Copiar el script»: Safari (iPhone) solo deja copiar DENTRO del toque, sin esperar a nada antes.
  // Por eso el script se descarga al pintar la tarjeta y, al tocar, ya está en memoria y se copia al momento.
  const urlScript = () => new URL("vigia-compra.js", location.href).href.split("#")[0];
  let scriptTxt = null, scriptDescarga = null, scriptAMano = false;
  function precargarScript() {
    if (scriptTxt) return Promise.resolve(scriptTxt);
    if (!scriptDescarga) {
      scriptDescarga = fetch(urlScript() + "?t=" + Date.now(), { cache: "no-store" })
        .then((r) => r.text().then((t) => {
          if (!r.ok || !t.includes("VIGIA")) throw new Error("no descargado");
          scriptTxt = t; return t;
        }))
        .catch((e) => { scriptDescarga = null; throw e; });
    }
    return scriptDescarga;
  }
  /** Copia a la antigua (para navegadores sin portapapeles moderno). Hay que llamarla dentro del toque. */
  function copiarALaAntigua(t) {
    const ta = document.createElement("textarea");
    ta.value = t; ta.setAttribute("readonly", "");
    ta.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px";
    document.body.appendChild(ta);
    ta.focus(); ta.select();
    try { ta.setSelectionRange(0, t.length); } catch (e) { /* nada */ }
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    ta.remove();
    return ok;
  }
  /** Copia el script. Todo lo que toca el portapapeles se lanza en el mismo toque (sin await antes). */
  function copiarScript() {
    const cb = navigator.clipboard;
    if (scriptTxt) {
      if (cb && cb.writeText) return cb.writeText(scriptTxt).then(() => true, () => copiarALaAntigua(scriptTxt));
      return Promise.resolve(copiarALaAntigua(scriptTxt));
    }
    // Aún descargándose: Safari acepta una promesa dentro del ClipboardItem sin perder el toque.
    if (cb && cb.write && typeof ClipboardItem !== "undefined") {
      const item = new ClipboardItem({ "text/plain": precargarScript().then((t) => new Blob([t], { type: "text/plain" })) });
      return cb.write([item]).then(() => true, () => precargarScript().then((t) => cb.writeText(t)).then(() => true, () => false));
    }
    return precargarScript().then((t) => (cb && cb.writeText ? cb.writeText(t).then(() => true, () => copiarALaAntigua(t)) : copiarALaAntigua(t)));
  }
  const NOMBRE_MES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
  const nombreMes = (mes) => { const [a, m] = String(mes).split("-").map(Number); return NOMBRE_MES[m - 1] ? `${NOMBRE_MES[m - 1]} ${a}` : String(mes); };
  const eur = (n, d = 2) => (n == null || !isFinite(n)) ? "—" : num(n, d) + " €";
  /** Número escrito a la española o no: «1.000», «1.000,50», «500,5», «500.5», «500 €». */
  const leerNum = (v) => {
    let t = String(v ?? "").trim().replace(/[\s€%]/g, "");
    if (t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
    else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, "");
    return /^-?(\d+\.?\d*|\.\d+)$/.test(t) ? parseFloat(t) : NaN;
  };
  let listaPublica = null, listaEstado = "idle", listaFallo = false, pegarManual = false;
  let vigilaVuelta = false;
  let preciosPublicos = null;   // compra/precios.json: precio de cada hora de las empresas de las listas, y del S&P 500

  function autoCfg() {
    const a = cfg.auto && typeof cfg.auto === "object" ? cfg.auto : {};
    return { total: a.total ?? "", reparto: a.reparto || {}, meses: a.meses || {}, entorno: a.entorno === "demo" ? "demo" : "live",
             guardado: a.guardado || null, apuntadas: Array.isArray(a.apuntadas) ? a.apuntadas : [],
             pulsado: a.pulsado && typeof a.pulsado === "object" ? a.pulsado : null,
             ultima: a.ultima && typeof a.ultima === "object" ? a.ultima : null };
  }
  function guardarAuto(a) { cfg.auto = a; guardar(CLAVE_CFG, cfg); }

  /** Secciones que se pueden repartir: las activas de este informe. */
  function seccionesAuto() {
    if (!informe) return [];
    const paqs = paquetesDe(informe);
    return ordenPaqs().filter((k) => paqs[k] && !retirado(k));
  }
  /** Reparto en % (lo que se ve), con 0 para las que falten; por defecto a partes iguales. */
  function repartoPct(a, secs) {
    const tiene = secs.some((k) => a.reparto[k] != null && a.reparto[k] !== "");
    if (!tiene) {
      const base = Math.floor(100 / secs.length), out = {};
      secs.forEach((k, i) => (out[k] = base + (i < 100 - base * secs.length ? 1 : 0)));
      return out;
    }
    const out = {};
    secs.forEach((k) => (out[k] = isFinite(Number(a.reparto[k])) ? Number(a.reparto[k]) : 0));
    return out;
  }
  const mesActual = () => M.mesDe(new Date());

  /** Lo que viaja al iPhone con cada compra: el importe de ESTA compra, el reparto, la cuenta y lo que ya tienes. */
  function configIphone() {
    const a = autoCfg(), secs = seccionesAuto(), pct = repartoPct(a, secs);
    const reparto = {};
    secs.forEach((k) => { if (pct[k] > 0) reparto[k] = Math.round(pct[k] * 100) / 10000; });
    const { valorPos } = valoresPos();
    const posiciones = {};
    Object.entries(valorPos).forEach(([k, v]) => { if (v > 0) posiciones[k] = Math.round(v * 100) / 100; });
    return { v: 1, entorno: a.entorno, total: Number(a.total) || 0, meses: {}, reparto, posiciones,
             fuera: (cfg.t212Fuera || []).slice().sort(),
             lista: new URL("compra/lista.json", location.href).href.split("#")[0], guardado: new Date().toISOString() };
  }
  function erroresAuto(a, secs) {
    const e = [];
    const total = Number(a.total);
    if (a.total === "" || !isFinite(total) || total === 0) e.push("Escribe cuánto vas a invertir.");
    else if (total < 0 || total > M.MAX_IMPORTE_MES) e.push(`El importe tiene que estar entre 1 y ${num(M.MAX_IMPORTE_MES, 0)} €.`);
    const pct = repartoPct(a, secs);
    const suma = secs.reduce((s, k) => s + (pct[k] || 0), 0);
    if (!secs.length) e.push("No hay secciones activas en el informe.");
    else if (Math.abs(suma - 100) > 0.5) e.push(`El reparto entre secciones suma ${num(suma, 0)} %: tiene que sumar 100 %.`);
    if (secs.some((k) => pct[k] < 0)) e.push("Ningún porcentaje puede ser negativo.");
    return e;
  }

  async function cargarListaPublica() {
    if (listaEstado !== "idle") return;
    listaEstado = "cargando";
    try {
      const base = location.href.split("#")[0].replace(/[^/]*$/, "");
      const [r, rp] = await Promise.all([
        fetch(base + "compra/lista.json?t=" + Date.now(), { cache: "no-store" }),
        fetch(base + "compra/precios.json?t=" + Date.now(), { cache: "no-store" }).catch(() => null),
      ]);
      listaPublica = r.ok ? await r.json() : null;
      listaFallo = !r.ok;
      try { preciosPublicos = rp && rp.ok ? await rp.json() : null; } catch (e) { preciosPublicos = null; }
    } catch (e) { listaPublica = null; listaFallo = true; }
    listaEstado = "ok";
    const fx = listaPublica && Number(listaPublica.eurusd);
    if (fx > 0.3 && fx < 5) {
      cfg.fx = { v: fx, de: listaPublica.precios_de || listaPublica.generado || "" }; guardar(CLAVE_CFG, cfg);
      // Las operaciones de antes (sin cambio guardado) se quedan con el de hoy: así su coste en euros ya no se mueve.
      if (ops.some((o) => !(o.fx > 0))) { ops = ops.map((o) => (o.fx > 0 ? o : { ...o, fx })); guardar(CLAVE_OPS, ops); }
    }
    pintar();
  }
  /** Al volver a Vigía (desde Scriptable o desde el aviso del móvil): recarga la lista si aún no era la de este
   *  mes. Si venías de «Comprar ahora», el paso 3 («Pegar compra del iPhone») ya sale destacado. */
  function alVolverAVigia() {
    if (document.visibilityState !== "visible") return;
    if (!(listaPublica && listaPublica.mes === mesActual() && !listaPublica.prueba)) { listaEstado = "idle"; listaFallo = false; }
    pintar();
  }

  /** Lista para la vista previa: la publicada de este mes o, si no, una orientativa con las empresas del informe. */
  function listaParaVista(mes) {
    if (listaPublica && listaPublica.mes === mes && !listaPublica.prueba) return { lista: listaPublica, orientativa: false };
    const paqs = paquetesDe(informe), secciones = {};
    seccionesAuto().forEach((k) => {
      secciones[k] = { pausada: false, ordenes: (paqs[k].candidatas || []).filter((c) => c.precio > 0)
        .map((c) => ({ empresa: c.ticker, ticker: c.t212 || M.tickerT212(c.ticker), precio_usd: c.precio })) };
    });
    return { lista: { mes, eurusd: (listaPublica && listaPublica.eurusd) || 1.08, margen: 0.98,
                      tope_posicion: informe.parametros ? informe.parametros.tope_posicion : 0.25, secciones }, orientativa: true };
  }

  // ───────────── «Este mes»: la compra del mes en tres pasos ─────────────
  const apuntadaDe = (a, mes) => a.apuntadas.some((x) => x === "live:" + mes || x.startsWith("live:" + mes + "#"));
  const diaCorto = (iso) => (/^\d{4}-\d{2}-\d{2}/.test(iso || "") ? new Date(iso.slice(0, 10) + "T00:00:00").toLocaleDateString("es-ES", { day: "numeric", month: "short" }).replace(".", "") : "");
  const horaCorta = (ms) => new Date(ms).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
  const mayus = (t) => String(t).charAt(0).toUpperCase() + String(t).slice(1);

  /** «Precios de hoy a las 16:07» o «Precios del cierre del 1 dic». */
  function textoPrecios(pd) {
    const t = String(pd || "");
    let m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC/.exec(t);
    if (m) {
      const f = new Date(`${m[1]}T${m[2]}:00Z`);
      const hoy = M.hoyISO() === `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, "0")}-${String(f.getDate()).padStart(2, "0")}`;
      return `Precios ${hoy ? "de hoy" : "del " + diaCorto(m[1])} a las ${horaCorta(f)}`;
    }
    m = /^(\d{4}-\d{2}-\d{2})/.exec(t);
    return m ? `Precios del cierre del ${diaCorto(m[1])}` : "";
  }

  /** Un paso de la compra del mes. estado: hecho | activo | espera. */
  function paso(n, estado, titulo, etiqueta, cuerpo) {
    return `<li class="m-paso m-paso-${estado}" style="--i:${n - 1}"><span class="m-paso-n" aria-hidden="true">${estado === "hecho" ? "✓" : n}</span>
      <div class="m-paso-c"><div class="m-paso-t"><strong>${titulo}</strong>${etiqueta ? `<span class="m-paso-e">${etiqueta}</span>` : ""}</div>${cuerpo || ""}</div></li>`;
  }

  /** Lo que se compraría ahora, empresa a empresa (en €), con la misma regla que el iPhone. */
  function planDelMes() {
    if (!informe) return null;
    const a = autoCfg(), secs = seccionesAuto();
    if (erroresAuto(a, secs).length) return null;
    const mes = mesActual();
    const { lista, orientativa } = listaParaVista(mes);
    const plan = M.planCompra(lista, configIphone(), mes);
    const porEmpresa = {};
    Object.values(plan.secciones).forEach((s) => s.ordenes.forEach((o) => (porEmpresa[o.empresa] = (porEmpresa[o.empresa] || 0) + o.eur)));
    return { plan, orientativa, porEmpresa, n: Object.keys(porEmpresa).length };
  }

  function formularioCompra(a, secs, pctR, mes, listaMes) {
    const errores = erroresAuto(a, secs);
    const conf = errores.length ? null : configIphone();
    const demo = a.entorno === "demo";
    let motivoNo = null;
    if (errores.length) motivoNo = errores.join(" ");
    else if (!demo && listaEstado !== "ok") motivoNo = "Comprobando la lista del mes…";
    else if (!demo && !listaMes && !listaFallo) motivoNo = `Podrás comprar cuando salga la lista de ${nombreMes(mes)}.`;
    const urlComprar = conf && motivoNo === null ? urlScriptable("accion=compra&datos=" + M.aB64url(conf)) : "";
    const urlSimular = conf ? urlScriptable("accion=simular&datos=" + M.aB64url(conf)) : "";
    const pd = planDelMes();
    const suma = secs.reduce((s, k) => s + (pctR[k] || 0), 0);
    const repTxt = secs.filter((k) => pctR[k] > 0).map((k) => `${NOMBRE_CORTO[k] || nombrePaq(k)} ${num(pctR[k], pctR[k] % 1 ? 1 : 0)} %`);
    const fuera = (cfg.t212Fuera || []).filter(Boolean);
    const filasRep = secs.map((k) => `<label class="m-auto-rep"><span>${esc(nombrePaq(k))}</span>
        <input type="text" inputmode="decimal" data-auto-rep="${esc(k)}" value="${esc(num(pctR[k], pctR[k] % 1 ? 1 : 0))}" aria-label="% para ${esc(nombrePaq(k))}"><span>%</span></label>`).join("");
    let vista = "";
    if (pd) {
      const filas = Object.entries(pd.plan.secciones).map(([k, s]) => `<li><strong>${esc(nombrePaq(k))}: ${esc(eur(s.eur))}</strong>${s.ordenes.length
        ? `<br><span class="m-dim">${s.ordenes.map((o) => `${esc(o.empresa)} ${esc(eur(o.eur))}`).join(", ")}</span>`
        : ` <span class="m-dim">(${s.pausada ? "en pausa" : "sin empresas"}: se queda en la cuenta)</span>`}</li>`).join("");
      vista = `<details class="m-det" data-k="auto-vista" ${abiertos.has("auto-vista") ? "open" : ""}>
        <summary>Ver el reparto: ${pd.n} empresas</summary>
        <ul class="m-ac-lista">${filas}</ul>
        <p class="m-dim">Se gastan unos ${esc(eur(pd.plan.gastoEur))} y quedan unos ${esc(eur(pd.plan.importe - pd.plan.gastoEur))} en la cuenta (margen del 2 %, tope por empresa y redondeo).
        ${pd.orientativa ? "Orientativo: la lista real sale con el informe del mes." : "Al comprar, el iPhone vuelve a mirar los precios de ese momento."}</p></details>`;
    }
    return `<label class="m-campo m-importe">¿Cuánto inviertes?
        <span class="m-euro"><input id="m-auto-total" type="text" inputmode="decimal" value="${esc(a.total === "" ? "" : num(Number(a.total), Number(a.total) % 1 ? 2 : 0))}" placeholder="500" autocomplete="off"><span aria-hidden="true">€</span></span></label>
      ${urlComprar ? `<a class="m-btn m-btn-ppal m-btn-grande" id="m-auto-comprar" href="${esc(urlComprar)}">Comprar ahora</a>`
                   : `<span class="m-btn m-btn-ppal m-btn-grande m-btn-off" aria-disabled="true">Comprar ahora</span>`}
      <p class="m-dim m-bajo">${motivoNo ? esc(motivoNo) : `Se abre Scriptable con el resumen y no compra nada hasta que confirmes allí. Solo compra, nunca vende.`}</p>
      <p class="m-dim">${demo ? "<strong>Cuenta Practice</strong> (dinero ficticio)" : "Cuenta real"}${repTxt.length ? ", repartido en " + esc(repTxt.join(", ")) : ""}.</p>
      ${vista}
      <details class="m-det" data-k="auto-opciones" ${abiertos.has("auto-opciones") ? "open" : ""}><summary>Cambiar cuenta o reparto</summary>
        <label class="m-campo">Cuenta de Trading 212<select id="m-auto-entorno">
          <option value="live" ${!demo ? "selected" : ""}>Cuenta real</option>
          <option value="demo" ${demo ? "selected" : ""}>Practice (prueba, dinero ficticio)</option></select></label>
        <div class="m-campo">Reparto entre secciones${secs.length > 1 ? ` <button class="m-btn m-btn-mini" data-accion="autoiguales">A partes iguales</button>` : ""}
          <div class="m-auto-reps">${filasRep}</div>
          <span class="${Math.abs(suma - 100) > 0.5 ? "m-auto-mal" : "m-dim"}">Suma: ${esc(num(suma, suma % 1 ? 1 : 0))} %</span></div>
        ${fuera.length ? `<p class="m-dim">No se compran (las quitaste a mano): ${esc(fuera.join(", "))}. <button class="m-enlace" data-accion="autoincluir">Volver a incluirlas</button></p>` : ""}
        <div class="m-acciones">${urlSimular ? `<a class="m-btn" href="${esc(urlSimular)}">Probar sin comprar</a>` : ""}</div>
        <p class="m-dim">«Probar sin comprar» abre el iPhone y enseña lo que compraría, sin enviar nada a Trading 212.</p>
      </details>`;
  }

  function vistaMes() {
    if (!informe) return "";
    cargarListaPublica();
    const a = autoCfg(), secs = seccionesAuto(), pctR = repartoPct(a, secs);
    const mes = mesActual(), demo = a.entorno === "demo";
    const listaMes = !!(listaPublica && listaPublica.mes === mes && !listaPublica.prueba);
    const apuntada = !demo && apuntadaDe(a, mes);
    const pulsado = a.pulsado && a.pulsado.mes === mes && a.pulsado.entorno === a.entorno ? a.pulsado : null;
    const ult = a.ultima && a.ultima.mes === mes ? a.ultima : null;

    // 1 · la lista del mes (la publica el sistema)
    let p1;
    if (listaEstado !== "ok") p1 = paso(1, "activo", "Lista del mes", "comprobando…", "");
    else if (listaMes) p1 = paso(1, "hecho", "Lista del mes", "publicada", `<p class="m-dim">${esc(textoPrecios(listaPublica.precios_de))}. Se ponen al día cada hora con la bolsa abierta.</p>`);
    else if (listaFallo) p1 = paso(1, "activo", "Lista del mes", "sin comprobar", `<p class="m-dim">No he podido comprobarla (¿sin conexión?).</p>`);
    else p1 = paso(1, "activo", "Lista del mes", "aún no", `<p class="m-dim">Sale el día 1, en cuanto termina el informe. Te llega un aviso al móvil.</p>`);

    // 2 · comprar
    let p2;
    if (apuntada && !abiertos.has("otra-compra")) {
      p2 = paso(2, "hecho", "Comprar en Trading 212", "hecho",
        `<p class="m-dim">Ya has comprado este mes. <button class="m-enlace" data-accion="autootra">Comprar más</button></p>`);
    } else if (pulsado && !abiertos.has("otra-compra")) {
      const cuando = new Date(pulsado.ts), hoy = M.hoyISO() === M.iso(pulsado.ts - cuando.getTimezoneOffset() * 60000);
      p2 = paso(2, "espera", "Comprar en Trading 212", "abierta",
        `<p class="m-dim">Abriste la compra ${hoy ? "hoy" : "el " + esc(cuando.toLocaleDateString("es-ES", { day: "numeric", month: "short" }).replace(".", ""))} a las ${esc(horaCorta(pulsado.ts))}. <button class="m-enlace" data-accion="autootra">Abrirla otra vez</button></p>`);
    } else {
      p2 = paso(2, "activo", "Comprar en Trading 212", "", formularioCompra(a, secs, pctR, mes, listaMes));
    }

    // 3 · apuntarla en la cartera (lo que el iPhone dejó copiado)
    const botonPegar = (ppal) => `<button class="m-btn ${ppal ? "m-btn-ppal m-btn-grande" : ""}" data-accion="autopegar">Pegar compra del iPhone</button>`;
    const pegar = cuadroPegar();
    let p3;
    if (demo) {
      p3 = paso(3, "espera", "Apuntar en tu cartera", "", `<p class="m-dim">Con la cuenta Practice es una prueba: no hace falta apuntar nada.</p>`);
    } else if (apuntada) {
      p3 = paso(3, "hecho", "Apuntar en tu cartera", "guardada",
        `<p class="m-dim">${ult ? `${ult.n} compras guardadas el ${esc(diaCorto(ult.fecha))}` : "Guardada"}. Las tienes en <button class="m-enlace" data-accion="ir" data-vista="cartera">Cartera</button>.</p>`);
    } else if (pulsado) {
      p3 = paso(3, "activo", "Apuntar en tu cartera", "",
        `<div class="m-foco"><p>¿Ya has comprado? Al terminar, el iPhone deja la compra copiada. Guárdala en tu cartera:</p>
          ${botonPegar(true)}<p class="m-dim m-bajo">Si el iPhone te enseña «Pegar» o «Permitir pegar», tócalo.</p></div>${pegar}`);
    } else {
      p3 = paso(3, "espera", "Apuntar en tu cartera", "",
        `<p class="m-dim">Al terminar la compra, el iPhone la deja copiada. Vuelve aquí y pulsa:</p><div class="m-acciones">${botonPegar(false)}</div>${pegar}`);
    }

    const hecho = apuntada && !abiertos.has("otra-compra");
    return `<section class="m-hero">
        <h2 class="m-hero-mes">${esc(mayus(nombreMes(mes)))}</h2>
        <p class="m-hero-sub">${hecho ? `La compra del mes está hecha y guardada. ${esc(cuentaAtras())}` : "Tu compra del mes, en tres pasos."}</p>
        <ol class="m-pasos-mes">${p1}${p2}${p3}</ol>
        <p class="m-nota">¿Primera vez o te pide actualizar el script? <button class="m-enlace" data-accion="ir" data-vista="mas" data-abrir="mas-iphone">Preparar el iPhone</button></p>
      </section>` + resumenCartera();
  }

  /** Si no se pudo leer lo copiado: un cuadro para pegarlo a mano. */
  function cuadroPegar() {
    return pegarManual ? `<div class="m-auto-pegar"><label class="m-campo">Pega aquí lo que copió el iPhone (mantén pulsado → Pegar)<textarea id="m-auto-pegado" rows="3" placeholder="VIGIA-COMPRA1:…"></textarea></label>
        <button class="m-btn m-btn-ppal" data-accion="autopegartexto">Guardar en mi cartera</button></div>` : "";
  }

  /** En un iPhone, ¿se ha abierto en Safari (y no desde el icono de la pantalla de inicio)? En Safari, iOS borra lo
   *  guardado por una web si pasan 7 días de uso de Safari sin entrar en ella; desde el icono no. */
  function enSafariDeIphone() {
    const ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    let app = window.navigator.standalone === true;
    try { app = app || window.matchMedia("(display-mode: standalone)").matches; } catch (e) { /* nada */ }
    return ios && !app;
  }
  function avisoSafari() {
    if (!enSafariDeIphone()) return "";
    return `<div class="m-banner m-banner-mal m-safari" role="note"><p><strong>Estás en Safari:</strong> si pasas 7 días sin entrar, iOS puede borrar tu cartera.
      Ábrela desde el icono de la pantalla de inicio (Compartir → «Añadir a pantalla de inicio») y recupera allí tus compras con Scriptable → «Copiar todas las compras para Vigía».</p></div>`;
  }

  /** La cartera en una línea, en «Este mes». */
  function resumenCartera() {
    const { val, fx } = valoresPos();
    const dT = divsTodos(), Tm = totalesEur(val.filas), cobradoM = cobradoDe(dT);
    const valor = Tm.valor, r = Tm.coste > 0 ? (Tm.valor + cobradoM) / Tm.coste - 1 : null;
    if (!fx || !(valor > 0)) return "";
    const pa = preciosAlDia();
    apuntarHistoria(pa.hoy, valor + cobradoM, Tm.coste);
    const mk = ops.length ? M.marcadorEnEuros(opsHoy(), pa.empresas, pa.spy, pa.hoy, fx, fx, dT) : null;
    return avisoSafari() + `<button class="m-card m-mini-cartera" data-accion="ir" data-vista="cartera">
      <span class="m-mini-t">Mi cartera</span>
      <span class="m-mini-v num">${eur(valor, 0)} <span class="${(r ?? 0) >= 0 ? "m-pos" : "m-neg"}">${r != null ? signo(r * 100, 1) + " %" : ""}</span></span>
      ${mk ? `<span class="m-dim">${mk.diferencia >= 0 ? "Por delante" : "Por detrás"} del S&amp;P 500 en ${eur(Math.abs(mk.diferencia), 0)}</span>` : ""}
    </button>`;
  }
  const pct2 = (inf) => pct((inf && inf.parametros && inf.parametros.tope_posicion) || 0.25);

  /** «Preparar el iPhone» (en Más). */
  function bloqueIphone() {
    return `<ol class="m-pasos">
        <li><strong>Instala Scriptable</strong> (gratis, App Store).</li>
        <li>Pulsa <strong>«Copiar el script»</strong> (abajo). En Scriptable: «+» arriba a la derecha, pega, toca el título y llámalo exactamente <code>${esc(NOMBRE_SCRIPT)}</code> → <em>Done</em>. <span class="m-dim">Para actualizarlo: en Scriptable, los tres puntos (…) de «${esc(NOMBRE_SCRIPT)}» → mantén pulsado el texto → <em>Select All</em> → <em>Paste</em> → <em>Done</em>.</span></li>
        <li><strong>Clave:</strong> en Trading 212 → Settings → API (Beta) → crea una clave con el permiso <strong>«Orders: execute»</strong> y, recomendado, los de solo lectura <strong>«Orders: read»</strong> y <strong>«History: orders»</strong> (así, si Trading 212 no contesta a una orden, el iPhone comprueba solo si entró). Ninguno puede vender ni sacar dinero. Scriptable te la pide la primera vez que compras: copia la <em>API key</em> → <em>Pegar</em>; luego el <em>API secret</em> → <em>Pegar</em>. Se guarda solo en el llavero del iPhone.</li>
        <li><strong>Avisos:</strong> app <strong>ntfy</strong> (gratis, sin cuenta), suscrita a tu tema privado. Te avisa cuando sale la lista del mes.</li>
        <li><strong>Dinero:</strong> tenlo en Trading 212 antes de pulsar «Comprar ahora», con algo de margen.</li>
      </ol>
      <div class="m-acciones"><button class="m-btn m-btn-ppal" data-accion="autocopiarscript">Copiar el script</button></div>
      ${scriptAMano && scriptTxt ? `<div class="m-auto-pegar"><p class="m-dim">Este navegador no me deja copiarlo solo. Toca «Seleccionar todo» y luego <em>Copy</em> (o mantén pulsado dentro → <em>Select All</em> → <em>Copy</em>).</p>
        <textarea id="m-auto-script" rows="6" readonly>${esc(scriptTxt)}</textarea>
        <button class="m-btn" data-accion="autoseleccionarscript">Seleccionar todo</button></div>` : ""}`;
  }

  /** «Cómo funciona la compra» (en Más). */
  function bloqueComoCompra() {
    return `<ul class="m-ac-lista">
        <li><strong>Cuándo:</strong> el día 1 de cada mes, en cuanto termina el informe, Vigía publica la lista del mes y te avisa en el móvil. Luego, cada hora con la bolsa de EE. UU. abierta, le pone los precios al día (mismas empresas). Tú compras cuando quieras ese mes. Si la bolsa está cerrada, Trading 212 deja la orden pendiente hasta que abre y reserva un poco más (≈5 %) hasta entonces.</li>
        <li><strong>Euros y dólares:</strong> pagas en euros y Trading 212 convierte solo (0,15 %). Su API pide número de acciones, así que el iPhone lo calcula con el precio y el cambio <strong>de ese momento</strong>. Se gasta el 98 % para que una subida o la comisión no dejen la última orden sin saldo.</li>
        <li><strong>Reparto:</strong> tu importe se divide entre secciones con tus porcentajes y, dentro de cada una, a partes iguales entre sus empresas sin pasar del ${esc(pct2(informe))} de tu cartera por empresa. Una sección en pausa no se invierte: ese dinero se queda en la cuenta.</li>
        <li><strong>Tu cartera:</strong> al terminar, el iPhone deja la compra copiada; «Pegar compra del iPhone» la guarda en Cartera. Va en euros: lo que pusiste, al cambio euro/dólar del momento de cada compra, y lo que vale, al de hoy (así el resultado incluye lo que se mueve el dólar). Se guarda solo en este iPhone, dentro de Vigía (no en Safari si usas el icono de la pantalla de inicio, y al revés): ábrelo siempre del mismo sitio.</li>
        <li><strong>Seguridad:</strong> esta página no puede comprar sola: siempre confirmas en el iPhone. Si pulsas otra vez el mismo mes, te pregunta; si algo se corta a mitad, no repite; las listas de prueba nunca se compran con dinero real; tu importe, tu cartera y tu clave se quedan en tu iPhone.</li>
      </ul>`;
  }

  function enlazarAuto() {
    const tot = document.getElementById("m-auto-total");
    if (tot) tot.addEventListener("change", (e) => {
      const a = autoCfg(), v = e.target.value.trim() === "" ? "" : leerNum(e.target.value);
      a.total = v === "" || isNaN(v) ? "" : Math.round(v * 100) / 100; guardarAuto(a); pintar();
    });
    $m.querySelectorAll("[data-auto-rep]").forEach((inp) => inp.addEventListener("change", (e) => {
      const a = autoCfg(), secs = seccionesAuto(), pctAct = repartoPct(a, secs), v = leerNum(e.target.value);
      a.reparto = { ...pctAct, [e.target.dataset.autoRep]: isNaN(v) ? 0 : Math.round(v * 10) / 10 }; guardarAuto(a); pintar();
    }));
    const ent = document.getElementById("m-auto-entorno");
    if (ent) ent.addEventListener("change", (e) => { const a = autoCfg(); a.entorno = e.target.value === "demo" ? "demo" : "live"; guardarAuto(a); pintar(); });
    if ($m.querySelector('[data-accion="autocopiarscript"]')) precargarScript().catch(() => { /* se reintenta al tocar */ });
    const comprar = document.getElementById("m-auto-comprar");
    // Al tocar «Comprar ahora» se apunta (aquí, en este iPhone) que se abrió la compra: así, al volver,
    // el paso 3 («Pegar compra del iPhone») sale destacado. No se pinta de nuevo: el enlace tiene que abrirse.
    if (comprar) comprar.addEventListener("click", () => { const a = autoCfg(); a.pulsado = { mes: mesActual(), ts: Date.now(), entorno: a.entorno }; guardarAuto(a); });
    if (!vigilaVuelta) { vigilaVuelta = true; document.addEventListener("visibilitychange", alVolverAVigia); }
  }

  async function onAccionAuto(accion, b) {
    const a = autoCfg();
    if (accion === "autoiguales") { a.reparto = {}; guardarAuto(a); pintar(); return; }
    if (accion === "autoincluir") { cfg.t212Fuera = []; guardar(CLAVE_CFG, cfg); pintar(); return; }
    if (accion === "autootra") { abiertos.add("otra-compra"); pintar(); return; }
    if (accion === "autopegar") {
      let texto = "";
      try { texto = await navigator.clipboard.readText(); } catch (e) { texto = ""; }
      if (!M.leerComprasIphone(texto)) {
        pegarManual = true;
        avisar(texto ? "Lo que hay copiado no es una compra del iPhone. En Scriptable, abre «Vigia Compra» → «Copiar la última compra para Vigía» y vuelve a pulsar «Pegar compra del iPhone». O pégala en el cuadro."
                     : "No he podido leer lo copiado. Vuelve a pulsar «Pegar compra del iPhone» y, si el iPhone te enseña «Pegar», tócalo. O pégala en el cuadro.", "mal");
        const t = document.getElementById("m-auto-pegado"); if (t) t.focus(); return;
      }
      apuntarCompraIphone(texto); return;
    }
    if (accion === "autopegartexto") { const t = document.getElementById("m-auto-pegado"); apuntarCompraIphone(t ? t.value : ""); return; }
    if (accion === "autocopiarscript") {
      // Nada de await antes de copiar: copiarScript() lanza la copia en este mismo toque.
      let ok = false;
      try { ok = await copiarScript(); } catch (e) { ok = false; }
      if (ok) {
        scriptAMano = false;
        avisar(`Script copiado. En Scriptable: si ya tienes «${NOMBRE_SCRIPT}», tócale los tres puntos (…) → mantén pulsado el texto → Select All → Paste → Done. Si no, «+» → pega → llámalo «${NOMBRE_SCRIPT}».`, "ok");
        return;
      }
      try { await precargarScript(); } catch (e) { /* sin conexión */ }
      if (scriptTxt) { scriptAMano = true; abiertos.add("mas-iphone"); pintar(); const t = document.getElementById("m-auto-script"); if (t) t.scrollIntoView({ block: "center" }); }
      else avisar("No he podido descargar el script (¿sin conexión?). Vuelve a intentarlo en un momento.", "mal");
      return;
    }
    if (accion === "autoseleccionarscript") {
      const t = document.getElementById("m-auto-script");
      if (t) { t.focus(); t.select(); try { t.setSelectionRange(0, t.value.length); } catch (e) { /* nada */ } }
      return;
    }
  }

  /** Guarda en la cartera lo que copió el iPhone: la última compra o todas (para restaurar), sin repetir. */
  function apuntarCompraIphone(texto) {
    const lista = M.leerComprasIphone(texto);
    if (!lista) {
      const t = String(texto || "").trim();
      avisar(!t ? "No hay nada pegado. En el iPhone: Scriptable → «Vigia Compra» → «Copiar la última compra para Vigía», y vuelve a pegar."
        : !t.includes("VIGIA-COMPRA") ? `Eso no es una compra del iPhone: empieza por «${t.slice(0, 24)}…» (${t.length} caracteres). En el iPhone: Scriptable → «Vigia Compra» → «Copiar la última compra para Vigía», y vuelve a pegar.`
        : `La compra copiada está incompleta o dañada (${t.length} caracteres). Vuelve a copiarla en Scriptable y pégala otra vez. Si sigue igual, haz una captura de este mensaje.`, "mal");
      return;
    }
    const a = autoCfg();
    const reales = lista.filter((c) => c.entorno !== "demo");
    if (!reales.length) { pegarManual = false; avisar(`Era una compra de prueba (cuenta Practice, ${nombreMes(lista[0].mes)}): no se guarda en tu cartera.`, "info"); return; }
    const pendientes = reales.filter((c) => !a.apuntadas.includes(c.id));
    if (!pendientes.length) {
      pegarManual = false;
      avisar(reales.length === 1 ? `Esta compra de ${nombreMes(reales[0].mes)} ya estaba guardada en tu cartera. No se ha duplicado.`
                                 : `Las ${reales.length} compras ya estaban guardadas en tu cartera. No se ha duplicado nada.`, "ok", "cartera");
      return;
    }
    const fxDef = fxAhora();
    const nuevas = [], porCompra = [];
    pendientes.forEach((c) => {
      const o = M.opsDeCompraIphone(c, M.hoyISO(), fxDef).map((x) => M.normalizarOperacion(x).op).filter(Boolean);
      if (o.length) { nuevas.push(...o); porCompra.push({ c, o }); }
    });
    if (!nuevas.length) { avisar("Esa compra no trae operaciones válidas.", "mal"); return; }
    const eurDe = (os) => os.reduce((s, x) => s + x.acciones * x.precio / (x.fx || fxDef || 1), 0);
    const total = fxDef || nuevas.every((x) => x.fx) ? eur(eurDe(nuevas), 0) : usd(nuevas.reduce((s, x) => s + x.acciones * x.precio, 0), 0);
    const que = porCompra.length === 1 ? `${nuevas.length} compras de ${nombreMes(porCompra[0].c.mes)}`
      : `${porCompra.length} compras del mes (${nuevas.length} órdenes, de ${nombreMes(porCompra[0].c.mes)} a ${nombreMes(porCompra[porCompra.length - 1].c.mes)})`;
    const yaEstaban = reales.length - pendientes.length;
    if (!window.confirm(`¿Guardar en tu cartera ${que} (≈ ${total})?${yaEstaban ? `\n\n${yaEstaban} ya estaban guardadas: no se repiten.` : ""}\n\nSe guardan solo en este iPhone, con el precio al que compró el iPhone (el de Trading 212 será casi igual).`)) return;
    ops = [...ops, ...nuevas]; guardar(CLAVE_OPS, ops);
    a.apuntadas = [...a.apuntadas, ...porCompra.map((x) => x.c.id)].slice(-120);
    const ult = porCompra.map((x) => x.c).sort((x, y) => String(x.fecha || x.mes).localeCompare(String(y.fecha || y.mes))).pop();
    const oUlt = porCompra.find((x) => x.c === ult).o;
    a.ultima = { id: ult.id, mes: ult.mes, n: oUlt.length, fecha: M.hoyISO(), usd: Math.round(oUlt.reduce((s, x) => s + x.acciones * x.precio, 0) * 100) / 100, eur: Math.round(eurDe(oUlt) * 100) / 100 };
    guardarAuto(a);
    pegarManual = false;
    if (!almacenamientoOk) { avisar("Este navegador no deja guardar datos (¿modo privado?): la compra se perderá al cerrar.", "mal"); return; }
    avisar(`Guardadas en tu cartera ${que} (≈ ${total}).`, "ok", "cartera");
    celebrar();
  }

  /** Buenas, pero no están en Trading 212: se enseñan y NO se invierten (el informe ya les quitó la plaza). */
  function bloqueNoT212(P) {
    const lista = (P && P.no_t212) || [];
    if (!lista.length) return "";
    const filas = lista.map((x) => `<li><strong>${esc(x.ticker)}</strong>${x.nombre ? ` · ${esc(x.nombre)}` : ""}${x.veredicto && x.veredicto !== "SIN_TESIS" ? ` <span class="pill v-${esc(x.veredicto)}">${esc(String(x.veredicto).replace("_", " "))}</span>` : ""}${(x.por_que || []).length ? `<br><span class="m-dim">${esc(x.por_que.join(" · "))}</span>` : ""}</li>`).join("");
    return `<div class="m-no-t212">
      <p class="m-dim">Cumplen todo, pero en Trading 212 no se pueden comprar (no están o son de solo lectura): <strong>no se invierten</strong>. Su plaza la ocupa la siguiente mejor.</p>
      <ul>${filas}</ul></div>`;
  }
  /** Aviso si este mes el informe no pudo comprobar qué hay en Trading 212. */
  function avisoT212() {
    const t = informe && informe.t212;
    if (!t || t.comprobado !== false) return "";
    return `<div class="m-aviso">Este mes <strong>no se ha podido comprobar</strong> qué empresas están en Trading 212${t.aviso ? ` (${esc(t.aviso)})` : ""}. Alguna elegida podría no estar: al comprar, Trading 212 rechazaría esa orden y el iPhone te diría cuál.</div>`;
  }

  /** Lo que se sabe de la sección en una frase (y el detalle, para «Qué es y cuánto fiarse»). */
  function pruebaDeSeccion(sel) {
    const ac = informe.autocorreccion || null;
    const grupoSel = GRUPO_PAQ[sel], valSel = ac && grupoSel && ((ac.validacion || {}).grupos || {})[grupoSel];
    const indice = sel === "calidad_g" ? "S&P 500" : "Russell 2000";
    if (retirado(sel)) return { corto: "Retirada: no superó la prueba histórica. No compres por ella.", clase: "m-mal",
      largo: "Sale porque este informe es anterior al cambio: lanza el «Recomendador mensual» (GitHub → Actions) para tener el informe nuevo." };
    if (sel === "dividendos") return { corto: "Sin probar en el pasado: experimental.", clase: "m-warn",
      largo: "Esta sección no se ha podido probar en el pasado (faltan las empresas que quebraron o salieron del índice, y las cifras históricas son de supervivientes). Mira «¿Funcionan las secciones?» en Más antes de poner dinero serio. Ojo fiscal: los dividendos tributan cada año como ahorro (en EE. UU. retienen un 15 % que normalmente puedes descontar); la revalorización, solo al vender." };
    let corto = "", largo = "";
    if (valSel && valSel.variante && valSel.variante !== VARIANTE_INICIAL[grupoSel]) {
      corto = `La autocorrección ha cambiado el filtro a «${NOMBRE_VARIANTE[valSel.variante] || valSel.variante}».`;
      largo = `Con los datos al día es el que mejor bate al ${INDICE_GRUPO[grupoSel]} en la prueba histórica (${signo((valSel.ex12 ?? NaN) * 100, 1)} puntos a 1 año, ${signo((valSel.ex24 ?? NaN) * 100, 1)} a 2 años). Faltan las empresas que quebraron.`;
    } else if (sel === "calidad_g") {
      largo = "Probada en el pasado (cuentas tal como se conocían en cada fecha, 2015-2025, ~670 empresas grandes de hoy): las 15 de mejor nota de calidad rindieron +2,4 puntos más que el S&P 500 a 1 año, +6,3 a 2 años y +5,7 a 3 años. Acertó el 48 % de las compras a 1 año (sin criterio, 44 %), pero las que aciertan ganan más de lo que pierden las que fallan. Ventaja modesta: en 2015-2019 quedó empatada con el índice. Faltan las que quebraron.";
    } else if (sel === "lynch_p") {
      largo = "Probada en el pasado (cuentas tal como se conocían en cada fecha, 2015-2025, ~1.100 empresas pequeñas de hoy): rindió +5,9 puntos al año más que el Russell 2000 a 1 año y +14,9 a 2 años. Acertó (batió al Russell 2000) el 54 % de las compras a 1 año y el 60 % a 3 años, frente a un 47-48 % sin criterio. Faltan las empresas que quebraron, así que la realidad será algo peor.";
    }
    if (!corto) {
      const x12 = valSel && valSel.ex12 != null ? valSel.ex12 : (sel === "calidad_g" ? 0.024 : sel === "lynch_p" ? 0.059 : null);
      corto = x12 != null ? `En la prueba 2015-2025: ${signo(x12 * 100, 1)} puntos al año sobre el ${indice}.` : "";
    }
    if (valSel && valSel.activo && valSel.ex24 != null && ac.validacion.actualizado) {
      largo += ` Revalidada el ${fecha(ac.validacion.actualizado)} con las cuentas y precios al día: ${signo(valSel.ex12 * 100, 1)} puntos a 1 año y ${signo(valSel.ex24 * 100, 1)} a 2 años frente al ${INDICE_GRUPO[grupoSel]}. Se repite cada mes.`;
    }
    return { corto, largo, clase: "m-bien" };
  }

  function vistaEmpresas() {
    const inf = informe;
    const paqs = paquetesDe(inf);
    let claves = ordenPaqs().filter((k) => paqs[k]);
    if (!claves.length) claves = Object.keys(paqs);     // informe muy antiguo: solo trae un paquete retirado
    if (!claves.includes(cfg.paquete)) cfg.paquete = claves[0];
    const sel = cfg.paquete, P = paqs[sel];
    const cands = P.candidatas || [];
    cargarListaPublica();
    const pd = planDelMes();
    const planEur = pd ? pd.porEmpresa : {};
    const pr = pruebaDeSeccion(sel);

    let h = `<h2 class="m-vista-t">Empresas de ${esc(nombreMes(inf.mes))}</h2>` + avisoT212();
    (inf.avisos || []).forEach((a) => (h += `<div class="m-aviso">${esc(a)}</div>`));
    h += `<div class="m-paquetes" role="group" aria-label="Sección">${claves.map((k) =>
      `<button class="m-paq" data-accion="paquete" data-paq="${k}" aria-pressed="${k === sel}">
         <span class="m-paq-h">${esc(NOMBRE_CORTO[k] || paqs[k].etiqueta || NOMBRE_PAQ[k])}</span>
         <span class="m-paq-n">${(paqs[k].candidatas || []).length} empresa${(paqs[k].candidatas || []).length === 1 ? "" : "s"}</span></button>`).join("")}</div>`;
    h += `<div class="m-paq-info">
        ${P.descripcion ? `<p>${esc(P.descripcion)}</p>` : ""}
        ${pr.corto ? `<p><span class="m-chip ${pr.clase}">${esc(pr.corto)}</span></p>` : ""}
        <details class="m-det" data-k="emp-que-${esc(sel)}" ${abiertos.has("emp-que-" + sel) ? "open" : ""}><summary>Qué es y cuánto fiarse</summary>
          ${pr.largo ? `<p>${esc(pr.largo)}</p>` : ""}
          ${(P.criterios || []).length ? `<p><strong>Criterios exactos</strong></p><ul>${P.criterios.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
          <p class="m-dim">Precios a ${esc(fecha(inf.datos_a))}. El juez de verdad es «¿Funcionan las secciones?», en Más.</p>
        </details>
      </div>`;

    if (!cands.length) {
      h += `<p class="m-vacio"><strong>Ninguna empresa cumple hoy los criterios de esta sección.</strong> No fuerces ninguna compra: ese dinero se queda en la cuenta.</p>`;
    } else {
      cands.forEach((c) => (h += tarjetaCandidata(c, sel, planEur)));
    }

    const mas = [];
    const noT = (P && P.no_t212) || [];
    if (noT.length) mas.push(`<details class="m-det" data-k="emp-not212"><summary>No están en Trading 212 (${noT.length})</summary>${bloqueNoT212(P)}</details>`);
    const otras = [].concat((P.vetadas || []).map((v) => `<li><strong>${esc(v.ticker)}</strong> (frenada): ${esc(v.motivo)}</li>`),
                            (P.en_espera || []).map((v) => `<li><strong>${esc(v.ticker)}</strong>: ${esc(v.motivo)}</li>`));
    if (otras.length) mas.push(`<details class="m-det"><summary>Otras que cumplían los criterios (${otras.length})</summary><ul>${otras.join("")}</ul></details>`);
    if (sel === "dividendos") {
      mas.push(tablaDividendos(inf.dividendos || {}));
      const d = inf.dividendos || {}, rd = d.resumen || {};
      mas.push(`<p class="m-nota">Universo: ${esc(d.fuente || "small caps")}: ${rd.n_universo ?? "—"} empresas, ${rd.n_pagan ?? "—"} pagan dividendo regular, ${rd.n_puerta_dividendo ?? "—"} llevan ≥5 años pagando sin recortes y ${rd.n_elegibles ?? "—"} son elegibles tras revisar caja, deuda y dilución.</p>`);
    } else {
      const r = inf.resumen || {};
      mas.push(`<p class="m-nota">Este mes había ${r.n_lista ?? "—"} empresas elegibles; cumplen esta sección ${P.n_aptas ?? "—"}.</p>`);
    }
    h += mas.join("");
    h += `<div class="m-acciones"><button class="m-btn" data-accion="ir" data-vista="fichas">Todas las fichas del bot</button></div>`;
    return h;
  }

  function seccionSeguimiento() {
    const seg = informe && informe.seguimiento;
    let h = `<p class="m-dim">Cada mes la herramienta apunta qué habría elegido cada sección y, con los meses, mide cuánto habría rendido frente al S&amp;P 500 (la sección de dividendos, frente al Russell 2000) y frente al resto del universo (todas las empresas elegibles a partes iguales). Es información pública de empresas: no usa tu cartera.</p>`;
    // informes guardados antes de retirar paquetes pueden traer cohortes de los retirados: no se enseñan
    const cohortes = ((seg && seg.cohortes) || []).filter((c) => ordenPaqs().includes(c.paquete));
    if (!seg || !cohortes.length) {
      h += `<p class="m-vacio">Aún no hay historial: la primera cifra aparece cuando haya un informe anterior con al menos unos días de recorrido, y es fiable de verdad a partir de 12-24 meses.</p>`;
      return h;
    }
    const fila = (k) => {
      const s = (seg.resumen || {})[k]; if (!s || !s.cohortes) return "";
      const nom = CON_IWM.includes(k) ? `${esc(nombrePaq(k))} <small class="m-dim">vs Russell 2000</small>` : nombrePaq(k);
      if (!s.cohortes_maduras) return `<tr><td>${nom}</td><td colspan="3" class="m-dim">${s.cohortes} cohorte(s), aún sin 3 meses</td></tr>`;
      const cl = s.exceso_medio >= 0 ? "m-pos" : "m-neg";
      return `<tr><td>${nom}</td><td class="num">${s.cohortes_maduras}</td>
        <td class="num"><span class="${cl}">${signo(s.exceso_medio * 100, 1)} pp</span></td>
        <td class="num">${s.superan_spy}/${s.cohortes_maduras}</td></tr>`;
    };
    h += `<table class="m-tabla"><tr><th></th><th>Cohortes ≥3 m</th><th>Exceso vs referencia</th><th>Superan</th></tr>${ordenPaqs().map(fila).join("")}</table>`;
    const conPool = ordenPaqs().filter((k) => seg.resumen && seg.resumen[k] && seg.resumen[k].exceso_medio_pool != null);
    if (conPool.length) {
      h += `<p class="m-dim">Frente al resto del universo: ${conPool.map((k) => `${nombrePaq(k)} ${signo(seg.resumen[k].exceso_medio_pool * 100, 1)} pp`).join(" · ")}. Si los paquetes baten al S&amp;P pero no al resto del universo, lo que funciona es el filtro de calidad, no la selección.</p>`;
    }
    const ta = ordenPaqs().map((k) => (seg.resumen || {})[k]).filter((s) => s && s.tier_a && s.tier_b);
    if (ta.length) {
      const media = (t) => { let n = 0, sx = 0; ta.forEach((s) => { n += s[t].n; sx += s[t].rent_media * s[t].n; }); return n ? sx / n : null; };
      h += `<p class="m-dim">Rentabilidad media por empresa elegida: con análisis de IA ${signo(media("tier_a") * 100, 1)} % · solo con cribado ${signo(media("tier_b") * 100, 1)} % (así se verá con el tiempo si la IA aporta algo).</p>`;
    }
    const recientes = [...cohortes].sort((a, b) => b.datos_a.localeCompare(a.datos_a) || a.paquete.localeCompare(b.paquete)).slice(0, 9);
    h += `<details class="m-det"><summary>Últimas cohortes (${cohortes.length})</summary>
      <table class="m-tabla"><tr><th>Mes · paquete</th><th>Días</th><th>Paquete</th><th>Referencia</th></tr>
      ${recientes.map((c) => `<tr><td>${esc(c.mes)} · ${esc(nombrePaq(c.paquete))}${c.n_sin_precio ? ` <span class="m-dim">(${c.n_sin_precio} sin precio)</span>` : ""}</td>
        <td class="num">${c.dias}</td><td class="num">${c.rent != null ? signo(c.rent * 100, 1) + " %" : "—"}</td><td class="num">${c.spy != null ? signo(c.spy * 100, 1) + " % <span class=\"m-dim\">" + (c.ref === "IWM" ? "R2000" : "S&amp;P") + "</span>" : "—"}</td></tr>`).join("")}</table></details>`;
    h += `<div class="m-aviso">${esc(seg.aviso || "")}</div>`;
    return h;
  }

  function seccionAutocorreccion() {
    const ac = informe && informe.autocorreccion;
    let h = `<p class="m-dim">Según se acumulan datos, el sistema corrige su método solo. Para no dar bandazos por una racha de dos meses, cada ajuste exige un mínimo de datos y una diferencia clara (intervalo de confianza al 90 %). Las reglas están escritas en <code>backend/mensual/autocorreccion.py</code> y no se tocan a la vista de los resultados.</p>`;
    if (!ac) {
      h += `<p class="m-vacio">Se activa con el próximo informe mensual.</p>`;
      return `<div class="m-autocorr">${h}</div>`;
    }
    const val = ac.validacion || {}, grupos = val.grupos || {};
    const pp = (x) => (x == null ? "—" : signo(x * 100, 1) + " pp");
    // 1) revalidación histórica
    h += `<h3>1 · Revalidación histórica <span class="m-sub">cada mes</span></h3>
      <p class="m-dim">La prueba del pasado se repite cada mes con las cuentas y los precios al día. Si el filtro en uso deja de batir al índice, se cambia a otro de los probados que sí lo haga; si ninguno lo hace, esa sección se pone en pausa. Si otro le saca al menos ${num(ac.reglas && ac.reglas.margen_cambio_pp, 0)} puntos a 2 años, se cambia a ese.</p>`;
    const gs = Object.keys(NOMBRE_GRUPO).filter((g) => grupos[g]);
    if (gs.length) {
      h += `<table class="m-tabla"><tr><th></th><th>Filtro en uso</th><th>1 año</th><th>2 años</th></tr>${gs.map((g) => {
        const x = grupos[g];
        const estado = x.activo ? `<span class="m-chip m-bien">en marcha</span>` : `<span class="m-chip m-mal">en pausa</span>`;
        return `<tr><td>${esc(NOMBRE_GRUPO[g])}<br><small class="m-dim">vs ${esc(INDICE_GRUPO[g])}</small></td>
          <td>${esc(NOMBRE_VARIANTE[x.variante] || x.variante || "—")} ${estado}${x.motivo && x.motivo !== "sigue aprobando" ? `<br><small class="m-dim">${esc(x.motivo)}</small>` : ""}</td>
          <td class="num"><span class="${(x.ex12 ?? 0) >= 0 ? "m-pos" : "m-neg"}">${pp(x.ex12)}</span></td>
          <td class="num"><span class="${(x.ex24 ?? 0) >= 0 ? "m-pos" : "m-neg"}">${pp(x.ex24)}</span></td></tr>`;
      }).join("")}</table>
      <p class="m-nota">Última revalidación: ${esc(fecha(val.actualizado))}. Puntos por encima (o por debajo) del índice en la prueba histórica.</p>`;
    } else {
      h += `<p class="m-vacio">Aún no hay revalidación guardada: la primera llega con la próxima «Prueba histórica de los filtros» (se lanza sola entre el 24 y el 28 de cada mes).</p>`;
    }
    const hist = (val.historial || []).slice().reverse();
    if (hist.length) {
      h += `<details class="m-det"><summary>Cambios hechos por la autocorrección (${hist.length})</summary><ul>${hist.map((c) =>
        `<li>${esc(fecha(c.fecha))} · ${esc(NOMBRE_GRUPO[c.grupo] || c.grupo)}: ${c.activo ? `de «${esc(NOMBRE_VARIANTE[c.de] || c.de || "—")}» a «${esc(NOMBRE_VARIANTE[c.a] || c.a)}»` : "en pausa"} — ${esc(c.motivo)}</li>`).join("")}</ul></details>`;
    }
    // 2) freno por resultados reales
    const frenos = ac.frenos || {};
    const ks = ordenPaqs().filter((k) => frenos[k] && (acActivos().includes(k) || frenos[k].pausa));
    h += `<h3>2 · Freno por resultados reales</h3>
      <p class="m-dim">Si lo que elige una sección rinde menos que su índice de forma clara, con al menos ${frenos[ks[0]] ? frenos[ks[0]].necesarias : 12} meses de elecciones con más de un año de recorrido, la sección se pone en pausa hasta que vuelva a ir por delante.</p>`;
    h += ks.length ? `<ul class="m-ac-lista">${ks.map((k) => {
      const f = frenos[k];
      const txt = f.pausa ? `<span class="m-chip m-mal">en pausa</span> ${pp(f.exceso_medio)} de media`
        : f.estado === "en_marcha" ? `<span class="m-chip m-bien">en marcha</span> ${pp(f.exceso_medio)} de media`
        : `acumulando datos: <strong>${f.n} de ${f.necesarias}</strong> meses con más de un año${f.exceso_medio != null ? ` (de momento ${pp(f.exceso_medio)})` : ""}`;
      return `<li><strong>${esc(nombrePaq(k))}</strong>: ${txt}</li>`;
    }).join("")}</ul>` : "";
    // 3) VIGILAR y sin IA
    const vs = ac.veredictos || {};
    h += `<h3>3 · ¿Hay que hacer caso a la IA?</h3>
      <p class="m-dim">Hoy el reparto incluye también las VIGILAR y las «sin IA aún» (la prueba histórica no usaba la IA). Se mide cuánto rinden frente a las COMPRA de la misma sección; si rinden menos de forma clara durante ${vs.VIGILAR ? vs.VIGILAR.necesarias : 24} meses de elecciones con más de un año, dejan de recibir dinero.</p>`;
    h += `<ul class="m-ac-lista">${[["VIGILAR", "VIGILAR"], ["SIN_TESIS", "«sin IA aún»"]].filter(([k]) => vs[k]).map(([k, nom]) => {
      const r = vs[k];
      const txt = r.excluir ? `<span class="m-chip m-mal">fuera del reparto</span> ${pp(r.diferencia_media)} frente a las COMPRA`
        : r.estado === "dentro" ? `<span class="m-chip m-bien">siguen dentro</span> ${pp(r.diferencia_media)} frente a las COMPRA`
        : `acumulando datos: <strong>${r.n} de ${r.necesarias}</strong> meses${r.diferencia_media != null ? ` (de momento ${pp(r.diferencia_media)} frente a las COMPRA)` : ""}`;
      return `<li><strong>${nom}</strong>: ${txt}</li>`;
    }).join("")}</ul>`;
    if ((ac.notas || []).length) h += ac.notas.map((n) => `<div class="m-aviso">${esc(n)}</div>`).join("");
    else h += `<p class="m-nota">Este mes la autocorrección no ha cambiado nada.</p>`;
    return `<div class="m-autocorr">${h}</div>`;
  }

  // ───────────── gráficos (SVG a mano, sin librerías) ─────────────
  const CLAVE_HIST = "vigia.mensual.hist.v1";   // valor de tu cartera (€) por día, solo en este iPhone

  /** Apunta el valor de hoy de la cartera (uno por día) para dibujar su línea. */
  function apuntarHistoria(dia, valor, puesto) {
    if (!dia || !(valor > 0)) return;
    try {
      const h = JSON.parse(localStorage.getItem(CLAVE_HIST) || "{}");
      h[dia] = [Math.round(valor * 100) / 100, Math.round(puesto * 100) / 100];
      const dias = Object.keys(h).sort();
      dias.slice(0, Math.max(0, dias.length - 800)).forEach((d) => delete h[d]);
      localStorage.setItem(CLAVE_HIST, JSON.stringify(h));
    } catch (e) { /* sin almacenamiento: no hay línea, nada más */ }
  }
  function leerHistoria() { try { return JSON.parse(localStorage.getItem(CLAVE_HIST) || "{}"); } catch (e) { return {}; } }

  /** Cierre del S&P 500 (SPY) en una fecha: el último conocido hasta ese día. */
  function spyEn(spy, dia) {
    let r = null;
    for (let i = 0; i < spy.f.length && spy.f[i] <= dia; i++) r = spy.c[i];
    return r != null ? r : spy.c[0];
  }

  /** Tu cartera, lo que has puesto y lo que valdría ese mismo dinero en el S&P 500, desde tu primera compra. */
  function graficoCartera(opsE, fx, pa, valorHoy, puestoHoy) {
    const spy = pa.spy;
    if (!spy || !Array.isArray(spy.f) || !spy.f.length || !opsE.length) return "";
    const flujos = opsE.map((o) => ({ d: o.fecha, eur: (o.tipo === "compra" ? 1 : -1) * (o.acciones * o.precio + (o.tipo === "compra" ? 1 : -1) * (o.comision || 0)), fx: o.fx || fx }))
      .sort((a, b) => a.d.localeCompare(b.d));
    const desde = flujos[0].d, hasta = pa.hoy > desde ? pa.hoy : M.hoyISO();
    const hist = leerHistoria();
    const dias = [...new Set([desde, ...spy.f.filter((d) => d > desde && d < hasta), ...Object.keys(hist).filter((d) => d > desde && d < hasta), hasta])].sort();
    if (dias.length < 2) return "";
    // El cambio euro/dólar de cada día no se guarda: entre el de tu primera compra y el de hoy se reparte en línea
    // recta (así la línea del S&P 500 sale de lo que pusiste y acaba en el mismo valor que el marcador).
    const ta = Date.parse(desde), tb = Date.parse(hasta), fx0 = flujos[0].fx || fx;
    const fxEn = (d) => fx0 + (fx - fx0) * Math.min(1, Math.max(0, (Date.parse(d) - ta) / Math.max(1, tb - ta)));
    const filas = dias.map((d) => {
      let puesto = 0, unidades = 0;
      flujos.forEach((f) => { if (f.d <= d) { puesto += f.eur; unidades += (f.eur * f.fx) / spyEn(spy, f.d); } });
      const cartera = d === hasta ? valorHoy : hist[d] ? hist[d][0] : null;
      return { d, puesto, sp: (unidades * spyEn(spy, d)) / fxEn(d), cartera };
    });
    const W = 340, H = 150, pi = 6, ps = 10, pb = 18;
    const vals = filas.flatMap((f) => [f.puesto, f.sp, f.cartera]).filter((v) => v != null && isFinite(v));
    let lo = Math.min(...vals), hi = Math.max(...vals);
    if (hi - lo < hi * 0.04) { const m = (hi + lo) / 2; lo = m * 0.98; hi = m * 1.02; }
    const t0 = Date.parse(dias[0]), t1 = Date.parse(dias[dias.length - 1]);
    const X = (d) => pi + ((Date.parse(d) - t0) / Math.max(1, t1 - t0)) * (W - 2 * pi);
    const Y = (v) => ps + (1 - (v - lo) / (hi - lo)) * (H - ps - pb);
    const linea = (k) => filas.filter((f) => f[k] != null).map((f) => `${X(f.d).toFixed(1)},${Y(f[k]).toFixed(1)}`).join(" ");
    const puntosCartera = filas.filter((f) => f.cartera != null);
    const ult = filas[filas.length - 1];
    const etq = (d) => diaCorto(d);
    return `<figure class="m-graf" aria-label="Tu cartera frente al S&amp;P 500 desde tu primera compra">
      <svg viewBox="0 0 ${W} ${H}" role="img" preserveAspectRatio="none">
        <line class="m-graf-eje" x1="${pi}" x2="${W - pi}" y1="${H - pb}" y2="${H - pb}"/>
        <polyline class="m-graf-puesto" points="${linea("puesto")}"/>
        <polyline class="m-graf-sp" points="${linea("sp")}"/>
        ${puntosCartera.length > 1 ? `<polyline class="m-graf-cartera" points="${linea("cartera")}"/>` : ""}
        ${puntosCartera.map((f) => `<circle class="m-graf-punto" cx="${X(f.d).toFixed(1)}" cy="${Y(f.cartera).toFixed(1)}" r="${f === ult ? 3.6 : 2.2}"/>`).join("")}
        <text class="m-graf-txt" x="${pi}" y="${H - 4}">${esc(etq(dias[0]))}</text>
        <text class="m-graf-txt" x="${W - pi}" y="${H - 4}" text-anchor="end">${esc(etq(hasta))}</text>
      </svg>
      <figcaption class="m-graf-ley">
        <span><i class="k-cartera"></i>Tu cartera ${ult.cartera != null ? esc(eur(ult.cartera, 0)) : ""}</span>
        <span><i class="k-sp"></i>Lo mismo en el S&amp;P 500 ${esc(eur(ult.sp, 0))}</span>
        <span><i class="k-puesto"></i>Lo que has puesto ${esc(eur(ult.puesto, 0))}</span>
      </figcaption>
      ${puntosCartera.length < 3 ? `<p class="m-dim">La línea de tu cartera se dibuja con un punto cada día que abres Vigía (se guarda solo en este iPhone).</p>` : ""}
    </figure>`;
  }

  /** Reparto del valor entre secciones, en una barra. */
  function barraReparto(grupos) {
    const orden = [...ordenPaqs(), ...PAQS_RETIRADOS.filter((k) => !ordenPaqs().includes(k)), "sin"].filter((k) => grupos[k]);
    const v = orden.map((k) => ({ k, v: totalesEur(grupos[k]).valor })).filter((x) => x.v > 0);
    const tot = v.reduce((s, x) => s + x.v, 0);
    if (!(tot > 0) || v.length < 2) return "";
    return `<div class="m-reparto" role="img" aria-label="Reparto por sección">${v.map((x, i) =>
      `<span class="m-rep-${i % 4}" style="flex-grow:${(x.v / tot).toFixed(4)}" title="${esc(x.k === "sin" ? "Sin sección" : NOMBRE_CORTO[x.k] || nombrePaq(x.k))}"></span>`).join("")}</div>
      <div class="m-reparto-ley">${v.map((x, i) => `<span><i class="m-rep-${i % 4}"></i>${esc(x.k === "sin" ? "Sin sección" : NOMBRE_CORTO[x.k] || nombrePaq(x.k))} ${num((x.v / tot) * 100, 0)} %</span>`).join("")}</div>`;
  }

  /** Dónde está el precio de ahora entre el mínimo y el máximo de las últimas 52 semanas. */
  function barraRango(ticker, precio) {
    const r = preciosPublicos && preciosPublicos.rangos && preciosPublicos.rangos[ticker];
    if (!r || !(r[1] > r[0]) || !(precio > 0)) return "";
    const x = Math.max(0, Math.min(1, (precio - r[0]) / (r[1] - r[0])));
    const dice = x <= 0.25 ? ["cerca de su mínimo del año", "m-pos"] : x >= 0.75 ? ["cerca de su máximo del año", "m-neg"] : ["a media altura de su año", "m-dim"];
    return `<span class="m-rango" title="Mínimo y máximo de las últimas 52 semanas">
        <span class="m-rango-b"><i style="left:${(x * 100).toFixed(1)}%"></i></span>
        <span class="m-rango-t"><span>${num(r[0])} $</span><span class="${dice[1]}">${dice[0]}</span><span>${num(r[1])} $</span></span></span>`;
  }

  /** Precio de ahora de una empresa (el de cada hora si lo hay; si no, el del informe). */
  function precioVivo(ticker, delInforme) {
    const pp = preciosPublicos;
    const p = pp && pp.precios && pp.precios[ticker];
    return p > 0 && informe && String(pp.precios_de || "").slice(0, 10) >= informe.datos_a ? p : delInforme;
  }

  /** Al guardar la compra: los pasos se completan uno a uno (si el sistema no pide menos movimiento). */
  function celebrar() {
    try { if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return; } catch (e) { /* nada */ }
    const el = $m.querySelector(".m-hero, .m-resumen");
    if (!el) return;
    el.classList.remove("m-celebra"); void el.offsetWidth; el.classList.add("m-celebra");
    setTimeout(() => el.classList.remove("m-celebra"), 1800);
  }

  /** «La lista de enero sale el 1 (en 2 días)». */
  function cuentaAtras() {
    const ahora = new Date();
    const sig = new Date(ahora.getFullYear(), ahora.getMonth() + 1, 1);
    const dias = Math.round((sig - new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate())) / 86400000);
    const mes = M.mesSiguiente(mesActual());
    return `La lista de ${nombreMes(mes).split(" ")[0]} sale el día 1 (${dias === 1 ? "mañana" : `en ${dias} días`}).`;
  }

  /** Una fila desplegable (las de Más y Cartera): título, subtítulo y contenido. */
  function fila(k, titulo, sub, contenido) {
    return `<details class="m-mas" data-k="${esc(k)}" ${abiertos.has(k) ? "open" : ""}>
      <summary><span><strong>${titulo}</strong>${sub ? `<small>${sub}</small>` : ""}</span></summary>
      <div class="m-mas-c">${contenido}</div></details>`;
  }

  function vistaCartera() {
    cargarListaPublica();                      // de ahí sale el cambio euro/dólar de hoy
    const { calc, val, fx, pa } = valoresPos();
    const a = autoCfg();
    const dT = divsTodos();
    let h = `<h2 class="m-vista-t">Mi cartera</h2>` + avisoSafari();
    const botones = `<div class="m-acciones m-acciones-2"><button class="m-btn" data-accion="autopegar">Pegar compra del iPhone</button></div>${cuadroPegar()}`;
    if (!val.filas.length) {
      h += `<div class="m-vacio"><p><strong>Aún no hay nada apuntado.</strong></p>
        <p>Después de comprar en Trading 212, el iPhone deja la compra copiada: pulsa «Pegar compra del iPhone» y se guarda aquí.</p></div>${botones}`;
    } else if (!fx) {
      h += listaEstado === "ok"
        ? `<div class="m-aviso">No he podido cargar el cambio euro/dólar (¿sin conexión?): vuelve a abrir Cartera en un momento.</div>${botones}`
        : `<div class="carga">Cargando…</div>`;
    } else {
      const T = totalesEur(val.filas), cobrado = cobradoDe(dT);
      const rT = T.coste > 0 ? (T.valor + cobrado) / T.coste - 1 : null;
      h += `<div class="m-resumen"><div><span class="m-et">Valor</span><span class="num">${eur(T.valor, 0)}</span></div>
            <div><span class="m-et">Has puesto</span><span class="num">${eur(T.coste, 0)}</span></div>
            <div><span class="m-et">Resultado</span><span class="num ${(rT ?? 0) >= 0 ? "m-pos" : "m-neg"}">${rT != null ? signo(rT * 100, 1) + " %" : "—"}</span></div></div>
            ${cobrado > 0 ? `<p class="m-dim">El resultado incluye ${esc(eur(cobrado))} de dividendos.</p>` : ""}`;
      const mk = ops.length && informe ? M.marcadorEnEuros(opsHoy(), pa.empresas, pa.spy, pa.hoy, fx, fx, dT) : null;
      if (mk) {
        h += `<p class="${mk.diferencia >= 0 ? "m-pos" : "m-neg"} m-marcador"><strong>${mk.diferencia >= 0 ? "Vas por delante" : "Vas por detrás"} del S&amp;P 500 en ${eur(Math.abs(mk.diferencia), 0)}</strong>
          <span class="m-dim">${mk.anualizable ? "" : " · llevas menos de 6 meses: aún es ruido"}</span></p>`;
      }
      apuntarHistoria(pa.hoy, T.valor + cobrado, T.coste);
      h += graficoCartera(M.opsEnEuros(opsHoy(), fx), fx, pa, T.valor + cobrado, T.coste);
      h += `<p class="m-dim">${pa.deHoy ? `${esc(pa.texto)}, con` : informe ? `Con los precios del informe (${esc(diaCorto(informe.datos_a))}) y` : "Con"} el cambio de hoy, ${esc(fxTexto(fx))}. Lo que has puesto va al cambio del día de cada compra.</p>`;
      if (a.ultima) h += `<p class="m-dim">Última compra guardada: ${esc(nombreMes(a.ultima.mes))}, ${a.ultima.n} empresas${a.ultima.eur ? ` por unos ${esc(eur(a.ultima.eur, 0))}` : ""}, el ${esc(diaCorto(a.ultima.fecha))}.</p>`;
      calc.errores.forEach((e) => (h += `<div class="m-aviso">${esc(e)}</div>`));
      h += "<!--por-seccion-->" + botones;
      const NIVEL = { rota: 0, revisar: 1, info: 2, ok: 3 };
      const ordenadas = [...val.filas].sort((x, y) => (NIVEL[x.revision.nivel] - NIVEL[y.revision.nivel]) || ((y.valor || 0) - (x.valor || 0)));
      const tarjeta = (f) => {
        const r = f.revision;
        const abierta = abiertos.has("p:" + f.ticker);
        const clase = { rota: "m-mal", revisar: "m-warn", info: "", ok: "m-bien" }[r.nivel];
        const etiqueta = { rota: "Tesis rota", revisar: "Revisar", info: "Info", ok: "En orden" }[r.nivel];
        const pos = f.posEur;
        let imp = "";
        if (f.precio != null && pos) {
          const sv = M.impuestoSiVende(pos, pos.acciones, f.precio / fx, cfg.impuesto);
          const avisos = M.avisosVentaConPerdida(f.ticker, ops, M.hoyISO(), sv.resultado < 0);
          imp = `<p><strong>Si vendieras todo ahora:</strong> resultado ≈ ${signo(sv.resultado)} €, impuesto estimado ≈ ${eur(sv.impuesto)} (al ${pct(cfg.impuesto)}; aproximación, no asesoramiento fiscal).</p>` +
                avisos.map((x) => `<p class="m-aviso">${esc(x)}</p>`).join("");
        }
        const ep = (informe && informe.empresas && informe.empresas[f.ticker]) || {};
        const cvp = cambioDe(ep.va, ep.v, ep.vc);
        return `<article class="m-posicion ${abierta ? "abierta" : ""} ${cvp ? "cambio-" + cvp.tipo : ""}">
          <button class="m-cab m-cab-btn" data-accion="detallepos" data-t="${esc(f.ticker)}" aria-expanded="${abierta}">
            <span><span class="m-tk">${esc(f.ticker)} ${r.nivel !== "ok" ? chip(etiqueta, clase) : ""}</span><span class="m-nombre">${esc(f.nombre || "")}${f.paq ? " · " + esc(NOMBRE_CORTO[f.paq] || nombrePaq(f.paq)) : ""}</span>${etiquetaCambio(cvp)}</span>
            <span class="m-precio num">${f.valorEur != null ? eur(f.valorEur, f.valorEur < 100 ? 2 : 0) : "—"}<small class="${(f.plEur ?? 0) >= 0 ? "m-pos" : "m-neg"}">${f.plPctEur != null ? signo(f.plPctEur * 100, 1) + " %" : "sin precio"}</small></span>
          </button>
          <div class="m-detalle">
            <p class="m-dim">${num(f.acciones, 4)} acciones${f.costeEur != null ? ` por las que pusiste ${eur(f.costeEur)}` : ""} (precio medio ${num(f.costeMedio)} $, hoy ${f.precio != null ? num(f.precio) + " $" : "sin precio"})${f.peso != null ? `, ${pct(f.peso)} de la cartera` : ""}, desde el ${esc(fecha(f.desde))}.</p>
            ${cobradoDe(dT.filter((d) => d.ticker === f.ticker)) > 0 ? `<p>Dividendos: <strong>${esc(eur(cobradoDe(dT.filter((d) => d.ticker === f.ticker))))}</strong>.</p>` : ""}
            ${r.motivos.map((x) => `<p>${esc(x)}</p>`).join("")}${imp}
            <div class="m-acciones"><button class="m-btn" data-accion="vender" data-t="${esc(f.ticker)}" data-p="${f.precio ?? ""}" data-a="${f.acciones}">Apuntar una venta</button></div>
            <p class="m-dim">Solo la apunta aquí: Vigía nunca vende en Trading 212.</p>
          </div>
        </article>`;
      };
      const revisar = ordenadas.filter((f) => f.revision.nivel === "rota" || f.revision.nivel === "revisar");
      if (revisar.length) h += `<h3 class="m-h3">Para revisar (${revisar.length})</h3>` + revisar.map(tarjeta).join("");
      const resto = ordenadas.filter((f) => !revisar.includes(f));
      if (resto.length) h += fila("car-empresas", revisar.length ? `El resto de empresas (${resto.length})` : `Empresas (${resto.length})`, "Valor y resultado de cada una", resto.map(tarjeta).join(""));
      let porSeccion = "";
      const grupos = {};
      val.filas.forEach((f) => { const k = f.paq || "sin"; (grupos[k] = grupos[k] || []).push(f); });
      if (Object.keys(grupos).length > 1 || (Object.keys(grupos).length === 1 && !grupos.sin)) {
        porSeccion = barraReparto(grupos) + `<table class="m-tabla m-tabla-sec"><tr><th></th><th>Valor</th><th>Puesto</th><th>Resultado</th></tr>${[...ordenPaqs(), ...PAQS_RETIRADOS.filter((k) => !ordenPaqs().includes(k)), "sin"].filter((k) => grupos[k]).map((k) => {
          const o = totalesEur(grupos[k]);
          const tks = new Set(grupos[k].map((f) => f.ticker)), dv = cobradoDe(dT.filter((d) => tks.has(d.ticker)));
          if (dv > 0 && o.coste > 0) o.r = (o.valor + dv) / o.coste - 1;
          return `<tr><td>${k === "sin" ? "Sin sección" : esc(NOMBRE_CORTO[k] || nombrePaq(k))}</td><td class="num">${eur(o.valor, 0)}</td><td class="num">${eur(o.coste, 0)}</td><td class="num"><span class="${(o.r ?? 0) >= 0 ? "m-pos" : "m-neg"}">${o.r != null ? signo(o.r * 100, 1) + " %" : "—"}</span></td></tr>`;
        }).join("")}</table>`;
      }
      if (mk) {
        h += fila("car-sp", "Frente al S&amp;P 500", "Tu mismo dinero, en las mismas fechas, en el índice", `<table class="m-tabla"><tr><th></th><th>Valor</th><th>Ganancia</th><th>Anual</th></tr>
          <tr><td>Tu cartera</td><td class="num">${eur(mk.usuario.valor, 0)}</td><td class="num">${signo(mk.usuario.ganancia, 0)} €</td><td class="num">${mk.anualizable ? pct(mk.usuario.xirr, 1) : "—"}</td></tr>
          <tr><td>S&amp;P 500</td><td class="num">${eur(mk.spy.valor, 0)}</td><td class="num">${signo(mk.spy.ganancia, 0)} €</td><td class="num">${mk.anualizable ? pct(mk.spy.xirr, 1) : "—"}</td></tr></table>
          <p class="m-dim">En euros: lo que pusiste, al cambio de cada día; lo que vale, al de hoy. Valorado a ${esc(fecha(pa.hoy))}. Juzga a partir de 12-24 meses.</p>
          ${mk.sinValorar.length ? `<div class="m-aviso">No tengo precio de ${esc(mk.sinValorar.join(", "))}: no cuentan en el valor y el marcador sale incompleto.</div>` : ""}
          ${mk.spyFueraDeRango ? `<div class="m-aviso">Alguna operación es anterior al histórico del S&amp;P 500 guardado (unos 3 años): se usó el primer precio disponible.</div>` : ""}`);
      }
      h = h.replace("<!--por-seccion-->", porSeccion);
    }
    const ult = [...ops].sort((x, y) => y.fecha.localeCompare(x.fecha)).slice(0, 60);
    if (ops.length) {
      h += fila("car-ops", `Operaciones (${ops.length})`, "Todo lo apuntado, con la opción de borrar", `<ul class="m-ops">${ult.map((o) => `<li><span class="${o.tipo === "compra" ? "m-pos" : "m-neg"}">${o.tipo === "compra" ? "Compra" : "Venta"}</span>
        <strong>${esc(o.ticker)}</strong> ${num(o.acciones, 4)} × ${num(o.precio)} $${o.fx > 0 ? ` ≈ ${eur(o.acciones * o.precio / o.fx)}` : ""} · ${esc(fecha(o.fecha))}
        <button class="m-link" data-accion="borrar" data-id="${esc(o.id)}">borrar</button></li>`).join("")}</ul>
        ${ops.length > ult.length ? `<p class="m-dim">Se ven las ${ult.length} últimas.</p>` : ""}`);
    }
    if (ops.length || divs.length) {
      const tks = [...new Set(ops.map((o) => o.ticker))].sort();
      const ultD = [...dT].sort((x, y) => y.fecha.localeCompare(x.fecha)).slice(0, 40);
      const nAuto = dT.filter((d) => d.auto).length;
      const sinDatos = !(preciosPublicos && preciosPublicos.dividendos);
      h += fila("car-div", `Dividendos${dT.length ? ` (${esc(eur(cobradoDe(dT)))})` : ""}`, "Los calcula Vigía sola y cuentan en tu resultado", `
        <p>Vigía mira cuánto ha pagado cada acción de tus empresas y cuántas tenías el día de corte (las compradas ese mismo día ya no cobran). Le quita el 15 % que retiene EE. UU. y lo pasa a euros al cambio de ese día. Trading 212 te lo ingresa unas semanas después del día de corte.</p>
        ${sinDatos ? `<p class="m-dim">Los dividendos de cada empresa se ponen al día una vez al día, con la bolsa de EE. UU. abierta. Todavía no han llegado.</p>`
          : !ultD.length ? `<p class="m-dim">Todavía ninguna de tus empresas ha repartido dividendo desde que la compraste.</p>` : ""}
        ${ultD.length ? `<ul class="m-ops">${ultD.map((d) => `<li><span class="m-pos">Dividendo</span> <strong>${esc(d.ticker)}</strong> ${esc(eur(d.eur))} · ${esc(fecha(d.fecha))}
          ${d.auto ? `<span class="m-dim">· ${esc(num(d.acciones, 3))} acciones × ${esc(num(d.dps, d.dps < 0.1 ? 4 : 2))} $, estimado</span>`
            : `<span class="m-dim">· apuntado por ti</span> <button class="m-link" data-accion="borrardiv" data-id="${esc(d.id)}">borrar</button>`}</li>`).join("")}</ul>` : ""}
        <details class="m-det" data-k="car-div-otra" ${abiertos.has("car-div-otra") ? "open" : ""}><summary>¿Te ha llegado otra cifra?</summary>
        <p>Apunta lo que te ingresó Trading 212 (en euros, ya con la retención). Sustituye al estimado de ese pago${nAuto ? "" : ", o lo añade si Vigía no lo tenía"}.</p>
        <form id="m-form-div" class="m-form" autocomplete="off">
          <div class="m-fila2">
            <label>Empresa<input name="ticker" list="m-tks-div" required autocapitalize="characters"></label>
            <label>Importe (€)<input name="eur" type="text" inputmode="decimal" required placeholder="1,25"></label>
          </div>
          <datalist id="m-tks-div">${tks.map((t) => `<option value="${esc(t)}">`).join("")}</datalist>
          <label>Fecha en que te llegó<input name="fecha" type="date" required value="${esc(M.hoyISO())}"></label>
          <div id="m-form-div-msg"></div>
          <button class="m-btn m-btn-ppal" type="submit">Guardar dividendo</button>
        </form></details>`);
    }
    h += fila("car-mano", "Añadir a mano", "Una compra o venta que no vino del iPhone", formularioOperacion());
    h += fila("car-copia", "Copia de seguridad", "Dónde se guarda y cómo no perderla", `
      <p>Tu cartera se guarda <strong>solo en este iPhone</strong>, dentro de Vigía: no va a ningún servidor. Si abres Vigía desde el icono de la pantalla de inicio y desde Safari, son dos sitios distintos: usa siempre el mismo.</p>
      <p><strong>Restaurar desde el iPhone:</strong> cada compra que hace el iPhone queda también en tu iCloud Drive (carpeta Scriptable, «vigia-compras.json»). Si se borra la cartera o cambias de móvil: Scriptable → «Vigia Compra» → «Copiar todas las compras para Vigía» y aquí «Pegar compra del iPhone». Guarda lo que falte y no repite lo que ya está.</p>
      <p>Lo que añades a mano (y las ventas) no está en esa copia: para eso, exporta una copia de vez en cuando (a Notas, al correo o a la nube). Importar suma lo nuevo sin duplicar.</p>
      <div class="m-acciones">
        <button class="m-btn" data-accion="exportar">Exportar copia (.json)</button>
        <label class="m-btn m-fichero">Importar copia<input id="m-importar" type="file" accept=".json,application/json" hidden></label>
      </div>
      ${almacenamientoOk ? "" : '<div class="m-aviso">Este navegador no deja guardar datos (¿modo privado?). Lo que apuntes se perderá al cerrar: exporta la copia.</div>'}`);
    return h;
  }

  function formularioOperacion() {
    const p = prefill || {};
    const tickers = informe ? Object.keys(informe.empresas).sort() : [];
    return `<form id="m-form" class="m-form" autocomplete="off">
        <div class="m-fila2">
          <label>Tipo<select name="tipo"><option value="compra" ${p.tipo !== "venta" ? "selected" : ""}>Compra</option><option value="venta" ${p.tipo === "venta" ? "selected" : ""}>Venta</option></select></label>
          <label>Ticker<input name="ticker" list="m-tickers" required value="${esc(p.ticker || "")}" autocapitalize="characters"></label>
        </div>
        <datalist id="m-tickers">${tickers.map((t) => `<option value="${esc(t)}">`).join("")}</datalist>
        <div class="m-fila2">
          <label>Acciones<input name="acciones" type="text" inputmode="decimal" required value="${esc(p.acciones ?? "")}"></label>
          <label>Precio por acción ($)<input name="precio" type="text" inputmode="decimal" required value="${esc(p.precio ?? "")}"></label>
        </div>
        <div class="m-fila2">
          <label>Comisión total ($)<input name="comision" type="text" inputmode="decimal" placeholder="0"></label>
          <label>Fecha<input name="fecha" type="date" required value="${esc(p.fecha || M.hoyISO())}"></label>
        </div>
        <label>Sección (opcional)
          <select name="paq"><option value="">—</option>${[...ordenPaqs(), ...PAQS_RETIRADOS.filter((k) => p.paq === k && !ordenPaqs().includes(k))].map((k) => `<option value="${k}" ${p.paq === k ? "selected" : ""}>${esc(nombrePaq(k))}</option>`).join("")}</select></label>
        <p class="m-dim">El precio, en dólares, como sale en Trading 212. Se pasa a euros al cambio de hoy${fxAhora() ? ` (${esc(fxTexto(fxAhora()))})` : ""}.</p>
        <div id="m-form-msg"></div>
        <button class="m-btn m-btn-ppal" type="submit">Guardar</button>
      </form>`;
  }

  function seccionNotas() {
    return `<div class="m-notas"><ul>
        <li><strong>Qué hay:</strong> tres secciones, por tamaño de empresa (no por años: todo es para largo plazo). <em>Pequeñas</em> (300 a 5.000 M$): las que cumplen las reglas de Peter Lynch («One Up on Wall Street») y además el cribado de calidad del bot. <em>Grandes</em> (más de 5.000 M$): las 15 con mejor nota del cribado de calidad. Y <em>Dividendos</em>: small caps que pagan dividendo sin recortarlo.</li>
        <li><strong>Las reglas de Lynch:</strong> beneficio por acción que crece (20–50 %/año las «rápidas»; 10–20 % las «sólidas» grandes) sin años de pérdidas; PEG ≤ 1 (PER dividido entre el crecimiento: no pagar más de lo que crece; 0,5 es una ganga); deuda/patrimonio ≤ 80 %; inventario que no crece más que las ventas. Lo que Lynch hacía además (hablar con la empresa, conocer el producto, compras de directivos) no está en los números: mira qué hace cada empresa antes de comprar.</li>
        <li><strong>El cribado de calidad:</strong> rentabilidad sobre el capital ≥ 8 %, caja libre positiva, ingresos que no caen, deuda e intereses bajo control, sin diluir al accionista y un PER no disparatado; con todo eso, una nota de 0 a 100.</li>
        <li><strong>Lo que dijo la prueba histórica</strong> (2015-2025, cuentas tal como se conocían en cada fecha). <em>Pequeñas</em>: Lynch + calidad batió al Russell 2000 (+5,9 puntos a 1 año, +14,9 a 2 años) y acertó el 54-61 % de las veces (sin criterio, 47-48 %); a 3 años duplicó el 22 % de las compras y solo el 2 % perdió más de la mitad. <em>Grandes</em>: la calidad batió al S&amp;P 500 (+2,4 a 1 año, +6,3 a 2 años), con ventaja modesta. Lynch en grandes, «calidad + más baratas» y la «fórmula mágica» de Greenblatt NO batieron al S&amp;P 500, así que no se usan.</li>
        <li><strong>Qué se ha quitado:</strong> los paquetes por años (1–3, 3–5 y 5+). Ninguno batió a elegir sin criterio entre las mismas empresas. El de 3–5 años parecía aprobar por poco, pero la prueba tenía un fallo (precios antiguos ajustados por splits que hacían parecer baratas a las futuras ganadoras); corregido, suspende (−1,7 puntos a 1 año). Las compras que ya tengas anotadas con ellos se conservan, marcadas «retirado».</li>
        <li><strong>Cuánto fiarse:</strong> a la prueba le faltan las empresas que quebraron (sesgo a favor), y el pasado no se repite. Es experimental: el juez es el «Seguimiento» (pequeñas frente al Russell 2000, grandes frente al S&amp;P 500) y tu marcador frente al S&amp;P 500. Dale 12-24 meses con importes que puedas permitirte. Las pequeñas se mueven más que las grandes: espera años malos. Vender por precio rindió peor que el índice: aquí no se manda vender por precio, sino si la empresa deja de cumplir las reglas (tu cartera te avisa).</li>
        <li><strong>Dividendos (small caps):</strong> empresas pequeñas del Russell 2000 que pagan dividendo y <em>no lo recortan</em>, con caja que lo cubre, poca deuda y sin diluir. La rentabilidad anual es precio + dividendo y se compara con el Russell 2000. <strong>No está probada en el pasado</strong> (faltan las que quebraron). Si una que tienes recorta o deja de pagar el dividendo, «Mi cartera» la marca como tesis rota. Los dividendos que te pagan los calcula Vigía sola (Cartera → Dividendos) y cuentan en tu resultado.</li>
        <li><strong>Autocorrección:</strong> cada mes se repite la prueba histórica con los datos al día y, si el filtro de una sección deja de batir a su índice, se cambia o se pone en pausa. Con el tiempo, además, los resultados reales pueden pausar una sección o dejar fuera del reparto a las VIGILAR, pero solo con 1-2 años de datos y una diferencia clara. Todo queda a la vista en la tarjeta «Autocorrección».</li>
        <li>Los análisis de tesis del bot y los chequeos solo pueden quitar o avisar sobre una candidata, nunca añadirla. Las marcadas «sin IA aún» solo han pasado los números.</li>
        <li>Información automática; no es asesoramiento financiero ni fiscal.</li>
      </ul></div>`;
  }

  function vistaMas() {
    let h = `<h2 class="m-vista-t">Más</h2>`;
    h += fila("mas-iphone", "Preparar el iPhone", "Scriptable, la clave de Trading 212 y los avisos", bloqueIphone());
    if (informe) {
      h += fila("mas-compra", "Cómo funciona la compra", "Cuándo, euros y dólares, reparto y seguridad", bloqueComoCompra());
      h += fila("mas-seg", "¿Funcionan las secciones?", "Lo que rinde lo elegido cada mes frente a su índice", seccionSeguimiento());
      h += fila("mas-ac", "Autocorrección", "Cómo se ajusta sola, con reglas fijadas de antemano", seccionAutocorreccion());
    }
    h += fila("mas-notas", "Cómo elige las empresas", "Las reglas y cuánto fiarse", seccionNotas());
    h += fila("mas-ajustes", "Ajustes", "Tipo impositivo de las estimaciones de venta", `<label class="m-campo m-pequeno">Tipo impositivo (%)<input id="m-imp" type="text" inputmode="decimal" value="${esc(String(cfg.impuesto * 100).replace(".", ","))}"></label>`);
    h += `<div class="m-acciones"><button class="m-btn" data-accion="ir" data-vista="fichas">Todas las fichas del bot</button></div>`;
    return h;
  }

  /** Mensaje arriba de la pantalla: se queda hasta cerrarlo o cambiar de pestaña. */
  function avisar(txt, tipo = "info", ir = "") {
    aviso = txt; avisoTipo = tipo; avisoIr = ir;
    pintar(); window.scrollTo({ top: 0, behavior: "smooth" });
  }
  function banner() {
    if (!aviso) return "";
    const ir = avisoIr && avisoIr !== vista ? `<button class="m-btn m-btn-mini" data-accion="ir" data-vista="${esc(avisoIr)}">${avisoIr === "cartera" ? "Ver mi cartera" : "Ver"}</button>` : "";
    return `<div class="m-banner m-banner-${esc(avisoTipo)}" role="status">
      <p>${avisoTipo === "ok" ? "✓ " : ""}${esc(aviso)}</p>${ir}
      <button class="m-cerrar" data-accion="cerraraviso" aria-label="Cerrar el mensaje">×</button></div>`;
  }

  // ───────────── pintado ─────────────
  function pintar() {
    if (!$m || $m.hidden) return;
    let h = "";
    const hayDatos = estadoCarga === "ok";
    if (vista === "mas") h = vistaMas();
    else if (vista === "cartera" && (hayDatos || estadoCarga === "vacio" || estadoCarga === "sinTabla")) h = vistaCartera();
    else if (estadoCarga === "cargando" || estadoCarga === "idle") h = `<div class="carga">Cargando el informe del mes…</div>`;
    else if (estadoCarga === "sinTabla") h = `<section class="m-card"><h2>Falta un paso</h2><p>Todavía no existe la tabla del módulo mensual en Supabase. Aplica la migración <code>db/006_mensual.sql</code> (Supabase → SQL Editor → pegar → Run) y vuelve a abrir Vigía.</p></section>`;
    else if (estadoCarga === "vacio") h = `<section class="m-card"><h2>Aún no hay informe</h2><p>Lanza el workflow <strong>Recomendador mensual</strong> (GitHub → Actions → Run workflow). Tarda unos minutos.</p></section>`;
    else if (estadoCarga === "error") h = `<div class="error">No se pudo cargar el informe.<br>${esc(mensajeError)}</div>`;
    else if (vista === "empresas") h = vistaEmpresas();
    else h = vistaMes();
    const y = window.scrollY;
    $m.innerHTML = banner() + h;
    window.scrollTo(0, y);
    prefill = null;
    enlazar();
    const $est = document.getElementById("estado");
    if ($est && vista !== "fichas") $est.textContent = "";
  }

  function enlazar() {
    const tipoImp = document.getElementById("m-imp");
    if (tipoImp) tipoImp.addEventListener("change", (e) => {
      const v = parseFloat(String(e.target.value).replace(",", "."));
      if (v >= 0 && v <= 60) { cfg.impuesto = v / 100; guardar(CLAVE_CFG, cfg); pintar(); }
    });
    const form = document.getElementById("m-form");
    if (form) form.addEventListener("submit", onGuardar);
    const fdiv = document.getElementById("m-form-div");
    if (fdiv) fdiv.addEventListener("submit", onGuardarDividendo);
    const fic = document.getElementById("m-importar");
    if (fic) fic.addEventListener("change", onImportar);
    $m.querySelectorAll("[data-accion]").forEach((b) => b.addEventListener("click", onAccion));
    enlazarAuto();
    $m.querySelectorAll("details[data-k]").forEach((d) => d.addEventListener("toggle", () => (d.open ? abiertos.add(d.dataset.k) : abiertos.delete(d.dataset.k))));
  }

  /** Abre un desplegable de la pantalla y lo lleva a la vista. */
  function abrirYMostrar(k) {
    abiertos.add(k); pintar();
    const d = $m.querySelector(`details[data-k="${k}"]`);
    if (d) d.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function onAccion(e) {
    const b = e.currentTarget, a = b.dataset.accion, t = b.dataset.t;
    if (a === "paquete") { cfg.paquete = b.dataset.paq; guardar(CLAVE_CFG, cfg); pintar(); return; }
    if (a === "ir") { activarVista(b.dataset.vista, b.dataset.abrir); return; }
    if (a === "abrir") { abrirYMostrar(b.dataset.abrir); return; }
    if (a === "cerraraviso") { aviso = ""; pintar(); return; }
    if (a && a.startsWith("auto")) { onAccionAuto(a, b); return; }
    if (a === "detalle" || a === "detallepos") {
      const k = b.dataset.k || ((a === "detalle" ? "c:" : "p:") + t);
      abiertos.has(k) ? abiertos.delete(k) : abiertos.add(k);
      const card = b.closest("article"); card.classList.toggle("abierta", abiertos.has(k));
      b.setAttribute("aria-expanded", String(abiertos.has(k)));
    } else if (a === "vender") {
      prefill = { tipo: "venta", ticker: t, precio: b.dataset.p, acciones: b.dataset.a, paq: "" };
      abiertos.add("car-mano"); pintar();
      const f = document.getElementById("m-form"); if (f) f.scrollIntoView({ behavior: "smooth", block: "start" });
    } else if (a === "borrar") {
      const o = ops.find((x) => x.id === b.dataset.id);
      if (o && window.confirm(`¿Borrar ${o.tipo} de ${o.ticker} del ${o.fecha}?`)) {
        ops = ops.filter((x) => x.id !== o.id); guardar(CLAVE_OPS, ops); pintar();
      }
    } else if (a === "borrardiv") {
      const d = divs.find((x) => x.id === b.dataset.id);
      if (d && window.confirm(`¿Borrar el dividendo de ${d.ticker} (${eur(d.eur)}) del ${d.fecha}?`)) {
        divs = divs.filter((x) => x.id !== d.id); guardar(CLAVE_DIV, divs); pintar();
      }
    } else if (a === "exportar") {
      const blob = new Blob([JSON.stringify({ version: 2, exportado: new Date().toISOString(), operaciones: ops, dividendos: divs }, null, 1)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const l = document.createElement("a");
      l.href = url; l.download = `vigia-mensual-${M.hoyISO()}.json`; document.body.appendChild(l); l.click(); l.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    }
  }

  function onGuardarDividendo(e) {
    e.preventDefault();
    const f = new FormData(e.target);
    const r = M.normalizarDividendo({ ticker: f.get("ticker"), eur: String(f.get("eur") || "").trim(), fecha: f.get("fecha") });
    const msg = document.getElementById("m-form-div-msg");
    if (r.error) { if (msg) msg.innerHTML = `<div class="m-aviso">${esc(r.error)}</div>`; return; }
    divs = [...divs, r.div]; guardar(CLAVE_DIV, divs);
    abiertos.add("car-div"); abiertos.delete("car-div-otra");
    avisar(`Guardado: dividendo de ${r.div.ticker}, ${eur(r.div.eur)}.`, "ok");
  }

  function onGuardar(e) {
    e.preventDefault();
    const f = new FormData(e.target);
    const dec = (s) => String(s ?? "").trim().replace(",", ".");
    const r = M.normalizarOperacion({
      tipo: f.get("tipo"), ticker: f.get("ticker"), acciones: dec(f.get("acciones")),
      precio: dec(f.get("precio")), comision: dec(f.get("comision")), fecha: f.get("fecha"),
      paq: f.get("paq"), fx: fxAhora(),
    });
    const msg = document.getElementById("m-form-msg");
    if (r.error) { msg.innerHTML = `<div class="m-aviso">${esc(r.error)}</div>`; return; }
    const prueba = M.calcular(M.ajustarSplits([...ops, r.op], splitsPublicos(), M.hoyISO()));
    if (prueba.errores.length && !window.confirm(prueba.errores.join("\n") + "\n\n¿Guardar de todas formas?")) return;
    const avisos = r.op.tipo === "compra" ? M.avisosDosMeses(r.op.ticker, ops, r.op.fecha) : [];
    ops = [...ops, r.op]; guardar(CLAVE_OPS, ops);
    abiertos.delete("car-mano");
    avisar(`Guardada en tu cartera: ${r.op.tipo} de ${r.op.ticker}.` + (avisos.length ? " " + avisos.join(" ") : ""), "ok");
  }

  async function onImportar(e) {
    const fich = e.target.files && e.target.files[0];
    if (!fich) return;
    try {
      const j = JSON.parse(await fich.text());
      const lista = Array.isArray(j) ? j : j.operaciones;
      if (!Array.isArray(lista)) throw new Error("El archivo no tiene una lista de operaciones.");
      const ids = new Set(ops.map((o) => o.id));
      let nuevas = 0, malas = 0;
      lista.forEach((x) => {
        const r = M.normalizarOperacion(x);
        if (!r.op) { malas++; return; }
        if (!ids.has(r.op.id)) { ops.push(r.op); ids.add(r.op.id); nuevas++; }
      });
      guardar(CLAVE_OPS, ops);
      let nuevosDiv = 0;
      if (Array.isArray(j.dividendos)) {
        const idsD = new Set(divs.map((d) => d.id));
        j.dividendos.forEach((x) => { const r = M.normalizarDividendo(x); if (r.div && !idsD.has(r.div.id)) { divs.push(r.div); idsD.add(r.div.id); nuevosDiv++; } });
        guardar(CLAVE_DIV, divs);
      }
      avisar(`Importadas ${nuevas} operación(es) nuevas${nuevosDiv ? ` y ${nuevosDiv} dividendo(s)` : ""}` + (malas ? `; ${malas} descartadas por datos no válidos.` : "."), "ok");
    } catch (err) { avisar("No se pudo importar: " + ((err && err.message) || err), "mal"); }
  }

  // ───────────── pestañas: Este mes · Empresas (las del mes | todas las fichas) · Cartera · Más ─────────────
  const VISTAS = ["mes", "empresas", "fichas", "cartera", "mas"];
  const DE_HASH = { mensual: "mes", mes: "mes", empresas: "empresas", fichas: "fichas", cartera: "cartera", mas: "mas" };

  function activarVista(v, abrir) {
    if (!VISTAS.includes(v)) v = "mes";
    if (v !== vista) aviso = "";
    vista = v;
    if (abrir) abiertos.add(abrir);
    const fichas = v === "fichas";
    document.querySelectorAll(".nav-b").forEach((b) => {
      if (b.dataset.vista === (fichas ? "empresas" : v)) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
    });
    const sub = document.getElementById("sub-empresas");
    if (sub) {
      sub.hidden = !(v === "empresas" || fichas);
      sub.querySelectorAll("[data-sub]").forEach((b) => b.setAttribute("aria-pressed", String((b.dataset.sub === "fichas") === fichas)));
    }
    document.getElementById("lista").hidden = !fichas;
    document.getElementById("barra-cartera").hidden = !fichas;
    $m.hidden = fichas;
    try { history.replaceState(null, "", "#" + v); } catch (e) { /* nada */ }
    window.scrollTo(0, 0);
    if (fichas) {
      const $est = document.getElementById("estado");
      if ($est && typeof datos !== "undefined") $est.textContent = `${datos.length} empresa${datos.length === 1 ? "" : "s"}`;
      return;
    }
    if (estadoCarga === "idle" || estadoCarga === "error") cargarInforme(); else pintar();
    if (abrir) { const d = $m.querySelector(`details[data-k="${abrir}"]`); if (d) d.scrollIntoView({ block: "start" }); }
  }

  cargarLocal();
  document.querySelectorAll(".nav-b").forEach((b) => b.addEventListener("click", () => activarVista(b.dataset.vista)));
  document.querySelectorAll("#sub-empresas [data-sub]").forEach((b) => b.addEventListener("click", () => activarVista(b.dataset.sub === "fichas" ? "fichas" : "empresas")));
  activarVista(DE_HASH[location.hash.replace("#", "")] || "mes");
})();
