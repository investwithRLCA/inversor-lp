/*
 * Lógica de la pestaña «Mensual» del Vigía. Funciones PURAS (sin DOM, sin red),
 * para poder probarlas con Node igual que en el navegador.
 *
 * PRIVACIDAD: tus operaciones viven solo en localStorage de tu dispositivo. Este
 * fichero no envía nada a ningún sitio; recibe el informe público del mes
 * (empresas, precios, señales) y tus operaciones, y devuelve cálculos.
 *
 * El reparto (`repartir`) es un port exacto de backend/mensual/estrategia.py::repartir;
 * hay una prueba que compara ambos sobre casos aleatorios.
 */
(function (raiz) {
  "use strict";

  const DIA = 86400000;
  const TOPE_POSICION = 0.25;
  const MESES_REVISION = 24;
  const TESIS_ANTIGUA_DIAS = 200;
  // Etiquetas válidas en una operación. «corto» (1-3 años) y «largo» (5+ años) están RETIRADOS
  // (no superaron la prueba histórica) pero se aceptan para no perder las operaciones ya
  // anotadas con ese paquete. Los activos hoy son «medio» (3-5 años) y «dividendos».
  const PAQUETES = ["corto", "medio", "largo", "lynch_g", "lynch_p", "calidad_g", "dividendos"];

  // ───────────────────────── fechas ─────────────────────────

  function ms(fechaISO) {
    const [a, m, d] = String(fechaISO).slice(0, 10).split("-").map(Number);
    return Date.UTC(a, m - 1, d);
  }
  function iso(msUTC) { return new Date(msUTC).toISOString().slice(0, 10); }
  function hoyISO() {                       // fecha LOCAL (no UTC): la que ves en tu calendario
    const d = new Date(), z = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
  }
  function sumarDias(fechaISO, n) { return iso(ms(fechaISO) + n * DIA); }
  function mesesEntre(f1, f2) { return (ms(f2) - ms(f1)) / DIA / 30.4375; }

  // ───────────────────────── operaciones ─────────────────────────

  /** Normaliza una operación; devuelve {op} o {error}. */
  function normalizarOperacion(o) {
    const tipo = String(o.tipo || "").toLowerCase();
    const ticker = String(o.ticker || "").trim().toUpperCase();
    const acciones = Number(o.acciones), precio = Number(o.precio);
    const comision = o.comision === "" || o.comision == null ? 0 : Number(o.comision);
    const fecha = String(o.fecha || "").slice(0, 10);
    if (tipo !== "compra" && tipo !== "venta") return { error: "El tipo debe ser compra o venta." };
    if (!ticker) return { error: "Falta el ticker." };
    if (!(acciones > 0)) return { error: "El número de acciones debe ser mayor que 0." };
    if (!(precio > 0)) return { error: "El precio debe ser mayor que 0." };
    if (!(comision >= 0)) return { error: "La comisión no puede ser negativa." };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || isNaN(ms(fecha))) return { error: "La fecha no es válida." };
    const op = { id: o.id || (Date.now().toString(36) + Math.random().toString(36).slice(2, 7)),
                 fecha, ticker, tipo, acciones, precio, comision };
    if (PAQUETES.includes(o.paq)) op.paq = o.paq;          // opcional: de qué paquete salió la compra
    const fx = Number(o.fx);
    if (fx > 0.3 && fx < 5) op.fx = fx;                     // opcional: dólares por euro el día de la operación
    return { op };
  }

  /** Posiciones abiertas y ventas realizadas, por el método FIFO (el que exige
   *  Hacienda para valores fungibles). Devuelve también los errores (p. ej. una
   *  venta de más acciones de las que había). */
  function calcular(ops) {
    const rango = (o) => (o.tipo === "compra" ? 0 : 1);          // el mismo día, primero las compras
    const orden = [...ops].sort((a, b) => a.fecha.localeCompare(b.fecha) || rango(a) - rango(b));
    const lotes = {};        // ticker -> [{fecha, acciones, coste}]
    const realizadas = [];
    const errores = [];
    for (const o of orden) {
      const L = (lotes[o.ticker] = lotes[o.ticker] || []);
      if (o.tipo === "compra") {
        L.push({ fecha: o.fecha, acciones: o.acciones, coste: o.acciones * o.precio + o.comision, paq: o.paq || null });
        continue;
      }
      let falta = o.acciones;
      const disponibles = L.reduce((s, l) => s + l.acciones, 0);
      if (o.acciones > disponibles + 1e-9) {
        errores.push(`Venta de ${o.acciones} ${o.ticker} el ${o.fecha}, pero solo había ${disponibles.toFixed(4)}.`);
        falta = disponibles;
      }
      const vendidas = falta;
      let coste = 0;
      while (falta > 1e-12 && L.length) {
        const l = L[0];
        const toma = Math.min(falta, l.acciones);
        coste += l.coste * (toma / l.acciones);
        l.coste -= l.coste * (toma / l.acciones);
        l.acciones -= toma;
        falta -= toma;
        if (l.acciones <= 1e-12) L.shift();
      }
      if (vendidas > 0) {
        const ingreso = vendidas * o.precio - o.comision * (vendidas / o.acciones);
        realizadas.push({ id: o.id, fecha: o.fecha, ticker: o.ticker, acciones: vendidas,
                          ingreso, coste, resultado: ingreso - coste });
      }
    }
    const posiciones = {};
    for (const [t, L] of Object.entries(lotes)) {
      const acciones = L.reduce((s, l) => s + l.acciones, 0);
      if (acciones > 1e-9) {
        const coste = L.reduce((s, l) => s + l.coste, 0);
        const conPaq = L.find((l) => l.paq);
        posiciones[t] = { acciones, coste, costeMedio: coste / acciones, desde: L[0].fecha,
                          paq: conPaq ? conPaq.paq : null, lotes: L.map(l => ({ ...l })) };
      }
    }
    return { posiciones, realizadas, errores };
  }

  // ───────────────────────── valoración y revisión ─────────────────────────

  /** Une tus posiciones con el informe del mes (precio actual, tesis...). */
  function valorar(posiciones, empresas, hoy) {
    hoy = hoy || hoyISO();
    const filas = [];
    let total = 0;
    for (const [t, p] of Object.entries(posiciones)) {
      const e = empresas[t] || null;
      const precio = e && e.p != null ? e.p : null;
      const valor = precio != null ? p.acciones * precio : null;
      if (valor != null) total += valor;
      filas.push({ ticker: t, nombre: e ? e.n : "", acciones: p.acciones, coste: p.coste,
                   costeMedio: p.costeMedio, desde: p.desde, paq: p.paq || null, precio, valor, emp: e,
                   pl: valor != null ? valor - p.coste : null,
                   plPct: valor != null && p.coste > 0 ? valor / p.coste - 1 : null });
    }
    for (const f of filas) {
      f.peso = f.valor != null && total > 0 ? f.valor / total : null;
      f.revision = revisar(f, hoy);
    }
    filas.sort((a, b) => (b.valor || 0) - (a.valor || 0));
    return { filas, total };
  }

  /** Qué mirar de cada posición. NO hay «vender porque está cara»: en el
   *  backtest esa regla perdió frente al S&P 500. Se vende, si acaso, por
   *  tesis rota (decisión tuya). Niveles: rota > revisar > info > ok. */
  function revisar(f, hoy, tope) {
    tope = tope || TOPE_POSICION;
    const e = f.emp;
    const m = [];
    let nivel = "ok";
    const sube = (n) => { const o = { ok: 0, info: 1, revisar: 2, rota: 3 }; if (o[n] > o[nivel]) nivel = n; };

    if (!e || e.e === "sin_datos") {
      m.push("Sin precio ni tesis en el Vigía: no puedo valorarla ni vigilarla."); sube("revisar");
    } else {
      const deLynch = String(f.paq || "").startsWith("lynch");
      if (deLynch && e.ly === "no") {
        m.push("Ya no pasa el filtro Lynch por algo que no es el precio (beneficios, deuda o inventario han empeorado " +
               "en sus últimas cuentas). Era la razón de comprarla: revisa si la historia sigue en pie."); sube("revisar");
      } else if (deLynch && e.ly === "precio") {
        m.push("Ya no está barata según Lynch (el PEG pasa de 1 al precio de hoy): no añadas más. " +
               "Si la historia sigue en pie, Lynch dejaba correr a las ganadoras."); sube("info");
      }
      if (e.qp === false && !deLynch) {
        m.push("Ya no pasa el cribado cuantitativo del bot (calidad, caja o solvencia han empeorado " +
               "en sus últimas cuentas). Relee la tesis: es motivo para revisar, no para vender a ciegas."); sube("revisar");
      }
      if (e.dv === "recorte" || e.dv === "parado") {
        const roto = f.paq === "dividendos";
        m.push((e.dv === "parado" ? "Ha dejado de pagar dividendo." : "Ha recortado el dividendo por acción en los últimos 5 años.") +
               (roto ? " Era la razón de estar en el paquete de dividendos: la tesis está rota, es el motivo serio para plantearse vender."
                     : " Revisa si sigue encajando con lo que buscas."));
        sube(roto ? "rota" : "revisar");
      }
      if (e.v === "DESCARTE" || e.v === "NO_INVERTIBLE") {
        m.push("Tesis rota: el bot de largo plazo ya la marca como " + e.v.replace("_", " ") +
               ". Es el motivo serio para plantearse vender."); sube("rota");
      }
      if (e.td != null && e.td > TESIS_ANTIGUA_DIAS) {
        m.push(`La tesis tiene ${e.td} días: se refrescará en el próximo ciclo.`); sube("info");
      }
      if (e.sv) {
        m.push("El precio ya supera el rango de valor de la tesis (sin margen de seguridad). " +
               "No es motivo de venta por sí solo; sí de no añadir más."); sube("info");
      }
      if (e.c) {
        m.push("Muy cara frente a su propio historial de 5 años. Solo informativo: en la prueba " +
               "histórica, vender por esto rindió PEOR que el S&P 500."); sube("info");
      }
    }
    if (mesesEntre(f.desde, hoy) >= MESES_REVISION) {
      m.push(`Llevas ${Math.floor(mesesEntre(f.desde, hoy))} meses con ella: toca revisión periódica (releer la tesis).`);
      sube("revisar");
    }
    if (f.peso != null && f.peso > tope + 1e-9) {
      m.push(`Pesa el ${(f.peso * 100).toFixed(0)} % de tu cartera mensual (tope ${(tope * 100).toFixed(0)} %): no añadas más.`);
      sube("revisar");
    }
    return { nivel, motivos: m };
  }

  /** Valor y coste de las posiciones agrupados por paquete (los que no tienen
   *  paquete anotado van a «sin»). Solo las que tienen precio. */
  function resumenPorPaquete(filas) {
    const out = {};
    for (const f of filas) {
      if (f.valor == null) continue;
      const k = PAQUETES.includes(f.paq) ? f.paq : "sin";
      const o = (out[k] = out[k] || { valor: 0, coste: 0, n: 0 });
      o.valor += f.valor; o.coste += f.coste; o.n += 1;
    }
    return out;
  }

  /** Impuesto estimado si vendieras `acciones` ahora (FIFO). Aproximación: tipo único. */
  function impuestoSiVende(pos, acciones, precio, tipo) {
    let falta = acciones, coste = 0;
    for (const l of pos.lotes) {
      const toma = Math.min(falta, l.acciones);
      coste += l.coste * (toma / l.acciones);
      falta -= toma;
      if (falta <= 1e-12) break;
    }
    const resultado = acciones * precio - coste;
    return { resultado, impuesto: Math.max(0, resultado) * tipo };
  }

  /** Regla de los 2 meses (art. 33.5.f LIRPF): una pérdida por venta no es
   *  deducible si compras el mismo valor en los 2 meses anteriores o posteriores.
   *  Devuelve avisos para una compra que vas a hacer hoy. */
  function avisosDosMeses(ticker, ops, hoy) {
    const calc = calcular(ops);
    const out = [];
    for (const r of calc.realizadas) {
      if (r.ticker === ticker && r.resultado < 0) {
        const limite = sumarDias(r.fecha, 61);
        if (hoy <= limite) {
          out.push(`Vendiste ${ticker} con pérdida el ${r.fecha}. Si la recompras antes del ${limite}, ` +
                   "esa pérdida no se podrá deducir (regla de los 2 meses).");
        }
      }
    }
    return out;
  }

  /** Avisos para una VENTA que vas a hacer hoy: si hay compras del mismo valor en los
   *  últimos 2 meses y la venta es con pérdida. */
  function avisosVentaConPerdida(ticker, ops, hoy, perdida) {
    if (!perdida) return [];
    const recientes = ops.filter(o => o.ticker === ticker && o.tipo === "compra" &&
                                 mesesEntre(o.fecha, hoy) <= 2 && o.fecha <= hoy);
    return recientes.length
      ? [`Tienes compras de ${ticker} de los últimos 2 meses: vender ahora con pérdida podría hacer esa pérdida no deducible (regla de los 2 meses).`]
      : [];
  }

  // ───────────────────────── reparto de la compra ─────────────────────────

  function llenarAPartesIguales(total, hueco) {
    const claves = Object.keys(hueco);
    const asign = {};
    claves.forEach(k => (asign[k] = 0));
    let abiertos = claves.filter(k => hueco[k] > 1e-12);
    let resto = total;
    while (abiertos.length && resto > 1e-9) {
      const cuota = resto / abiertos.length;
      const cerrados = [];
      for (const k of abiertos) {
        const dar = Math.min(cuota, hueco[k] - asign[k]);
        asign[k] += dar;
        resto -= dar;
        if (hueco[k] - asign[k] <= 1e-12) cerrados.push(k);
      }
      if (!cerrados.length) break;
      abiertos = abiertos.filter(k => !cerrados.includes(k));
    }
    return asign;
  }

  /** Port de estrategia.repartir: `disponible` a partes iguales entre `idx`,
   *  sin que ninguna pase de `tope` del valor total de las acciones tras comprar
   *  (nunca menos de 1/nº de empresas). Lo que no cabe NO se fuerza: sobrante. */
  function repartir(disponible, idx, valorPos, tope) {
    tope = tope == null ? TOPE_POSICION : tope;
    if (!(disponible > 0)) return { compras: {}, sobrante: 0 };
    if (!idx.length) return { compras: {}, sobrante: disponible };
    const enCartera = Object.keys(valorPos).filter(k => valorPos[k] > 0);
    const n = new Set([...idx, ...enCartera]).size;
    const t = Math.max(tope, 1 / n);
    const acciones = Object.values(valorPos).reduce((s, v) => s + v, 0);
    let comprado = disponible;
    let compras = {};
    for (let it = 0; it < 200; it++) {
      const techo = t * (acciones + comprado);
      const hueco = {};
      idx.forEach(k => (hueco[k] = Math.max(0, techo - (valorPos[k] || 0))));
      compras = llenarAPartesIguales(disponible, hueco);
      const nuevo = Object.values(compras).reduce((s, v) => s + v, 0);
      if (Math.abs(nuevo - comprado) < 1e-9) { comprado = nuevo; break; }
      comprado = nuevo;
    }
    const out = {};
    let suma = 0;
    for (const [k, v] of Object.entries(compras)) if (v > 1e-9) { out[k] = v; suma += v; }
    return { compras: out, sobrante: Math.max(disponible - suma, 0) };
  }

  // ───────────────────────── marcador frente al S&P 500 ─────────────────────────

  function xirr(flujos) {
    if (flujos.length < 2) return null;
    const t0 = flujos[0].t;
    const npv = (r) => flujos.reduce((s, f) => s + f.v / Math.pow(1 + r, (f.t - t0) / DIA / 365), 0);
    let lo = -0.95, hi = 10, flo = npv(lo), fhi = npv(hi);
    if (!isFinite(flo) || !isFinite(fhi) || flo * fhi > 0) return null;
    for (let i = 0; i < 200; i++) {
      const mid = (lo + hi) / 2, fm = npv(mid);
      if (flo * fm <= 0) hi = mid; else { lo = mid; flo = fm; }
    }
    return (lo + hi) / 2;
  }

  function precioSpy(spy, fecha) {
    const f = spy.f;
    if (!f.length) return null;
    if (fecha < f[0]) return { precio: spy.c[0], fuera: true };
    let a = 0, b = f.length - 1;
    while (a < b) { const m = (a + b + 1) >> 1; if (f[m] <= fecha) a = m; else b = m - 1; }
    return { precio: spy.c[a], fuera: false };
  }

  /** Tu cartera mensual frente a poner EXACTAMENTE los mismos flujos de dinero,
   *  en las mismas fechas, en el S&P 500. Compra = dinero que sale; venta = entra.
   *  `hoy` es la FECHA DE VALORACIÓN: la de los precios del informe (por defecto,
   *  el último cierre del S&P 500 disponible), para valorar todo al mismo día. */
  function marcador(ops, empresas, spy, hoy) {
    hoy = hoy || (spy.f.length ? spy.f[spy.f.length - 1] : hoyISO());
    if (!ops.length) return null;
    const calc = calcular(ops);
    const flujos = [];
    for (const o of ops) {
      const bruto = o.acciones * o.precio;
      flujos.push({ fecha: o.fecha, v: o.tipo === "compra" ? -(bruto + o.comision) : bruto - o.comision });
    }
    flujos.sort((a, b) => a.fecha.localeCompare(b.fecha));

    let valorActual = 0;
    const sinValorar = [];
    for (const [t, p] of Object.entries(calc.posiciones)) {
      const e = empresas[t];
      if (e && e.p != null) valorActual += p.acciones * e.p; else sinValorar.push(t);
    }

    let unidades = 0, fuera = false;
    for (const f of flujos) {
      const s = precioSpy(spy, f.fecha);
      if (!s) return null;
      if (s.fuera) fuera = true;
      unidades += -f.v / s.precio;                   // flujo negativo (compra) → compras SPY
    }
    const spyHoy = precioSpy(spy, hoy).precio;          // al cierre de la fecha de valoración
    const valorSpy = unidades * spyHoy;

    const cf = flujos.map(f => ({ t: ms(f.fecha), v: f.v }));
    const t1 = ms(hoy);
    const dias = (t1 - cf[0].t) / DIA;
    const xU = xirr([...cf, { t: t1, v: valorActual }]);
    const xS = xirr([...cf, { t: t1, v: valorSpy }]);
    const neto = -flujos.reduce((s, f) => s + f.v, 0);          // dinero neto puesto
    return {
      dias, anualizable: dias >= 180,
      aportadoNeto: neto,
      usuario: { valor: valorActual, ganancia: valorActual - neto, xirr: xU },
      spy: { valor: valorSpy, ganancia: valorSpy - neto, xirr: xS },
      diferencia: valorActual - valorSpy,
      sinValorar, spyFueraDeRango: fuera,
      spyHasta: spy.f[spy.f.length - 1],
    };
  }

  // ───────────────────────── tarta de Trading 212 ─────────────────────────
  // Vigía no habla con Trading 212 (su API no acepta llamadas desde una página web y,
  // además, tu clave no debe salir de tu móvil). Prepara la tarta y se la pasa a un
  // atajo de la app Atajos del iPhone, que es quien la envía con tu clave.

  const NOMBRE_ATAJO_T212 = "Vigia T212";

  /** Ticker de Trading 212 de una acción de EE. UU.: AAPL → AAPL_US_EQ, BRK.B → BRK_B_US_EQ. */
  function tickerT212(t) {
    return String(t || "").trim().toUpperCase().replace(/[.\-\/ ]+/g, "_") + "_US_EQ";
  }

  /** Porcentajes de la tarta (fracciones con 4 decimales que suman exactamente 1),
   *  proporcionales a `importes` {ticker: cantidad}, sin las `excluidas` ni las de 0. */
  function pesosTarta(importes, excluidas) {
    const ex = new Set(excluidas || []);
    const ent = Object.entries(importes || {}).filter(([t, v]) => !ex.has(t) && Number(v) > 0);
    const total = ent.reduce((s, [, v]) => s + Number(v), 0);
    if (!(total > 0)) return {};
    const U = 10000;                                  // unidades de 0,01 %
    const filas = ent.map(([t, v]) => {
      const x = (Number(v) / total) * U, base = Math.floor(x + 1e-9);
      return { t, base, resto: x - base };
    });
    let falta = U - filas.reduce((s, f) => s + f.base, 0);
    [...filas].sort((a, b) => b.resto - a.resto || (a.t < b.t ? -1 : 1)).forEach((f) => { if (falta > 0) { f.base++; falta--; } });
    const out = {};
    filas.forEach((f) => { if (f.base > 0) out[f.t] = f.base / U; });
    return out;
  }

  /** Cuerpo de la petición «crear tarta» de la API de Trading 212. */
  function cuerpoTarta(nombre, pesos, dividendos, exactos) {
    // exactos: {ticker: ticker de Trading 212} que comprobó el informe; si falta, el deducido
    const reparto = {};
    Object.entries(pesos).forEach(([t, w]) => (reparto[(exactos && exactos[t]) || tickerT212(t)] = w));
    return {
      name: String(nombre || "Vigía").slice(0, 40),
      dividendCashAction: dividendos === "TO_ACCOUNT_CASH" ? "TO_ACCOUNT_CASH" : "REINVEST",
      instrumentShares: reparto,
    };
  }

  /** Enlace que abre el atajo del iPhone y le pasa la tarta como texto. */
  function enlaceAtajoT212(cuerpo, nombreAtajo) {
    return "shortcuts://run-shortcut?name=" + encodeURIComponent(nombreAtajo || NOMBRE_ATAJO_T212) +
           "&input=text&text=" + encodeURIComponent(JSON.stringify(cuerpo));
  }

  /** Compras para apuntar en la cartera a partir de la tarta: el `total` repartido con sus
   *  porcentajes, al `precios[ticker]` (el del informe). Devuelve operaciones sin normalizar. */
  function comprasDeTarta(pesos, total, precios, fecha, paq) {
    const out = [];
    Object.entries(pesos).forEach(([t, w]) => {
      const p = Number((precios || {})[t]);
      if (!(p > 0) || !(total > 0)) return;
      const acciones = Math.floor(((total * w) / p) * 10000 + 1e-9) / 10000;
      if (acciones > 0) out.push({ tipo: "compra", ticker: t, acciones, precio: p, comision: 0, fecha, paq });
    });
    return out;
  }

  // ───────────────────── compra del mes en Trading 212 (script «Vigia Compra» del iPhone) ─────────────────────
  // Vigía decide CUÁNTO (total del mes, con cambios para meses concretos) y CÓMO se reparte entre
  // secciones; el iPhone, con la lista pública del mes, reparte entre empresas con la MISMA regla
  // que «Este mes» (repartir: a partes iguales sin pasar del tope por empresa contando lo que ya
  // tienes) y compra. planCompra está copiada tal cual en docs/vigia-compra.js; una prueba
  // automática comprueba que las dos dan siempre el mismo resultado.

  const MIN_ORDEN_EUR = 1;           // órdenes más pequeñas no se envían (Trading 212 las rechaza)
  const MAX_IMPORTE_MES = 100000;    // salvaguarda: importe mensual máximo admitido

  const mesSiguiente = (mes, n = 1) => {
    const [a, m] = String(mes).split("-").map(Number);
    const d = new Date(Date.UTC(a, m - 1 + n, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  };
  const mesDe = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;

  /** Importe (€) que toca invertir en `mes`: el del mes concreto si lo hay; si no, el habitual. */
  function importeDelMes(auto, mes) {
    const m = (auto && auto.meses) || {};
    const v = Object.prototype.hasOwnProperty.call(m, mes) ? Number(m[mes]) : Number(auto && auto.total);
    return isFinite(v) && v > 0 ? Math.min(v, MAX_IMPORTE_MES) : 0;
  }

  /** Reparto entre secciones normalizado a 1 (solo las claves dadas, sin negativos). */
  function normalizarReparto(reparto, claves) {
    const out = {};
    let suma = 0;
    (claves || Object.keys(reparto || {})).forEach((k) => {
      const v = Number((reparto || {})[k]);
      if (isFinite(v) && v > 0) { out[k] = v; suma += v; }
    });
    if (!(suma > 0)) return {};
    Object.keys(out).forEach((k) => (out[k] = out[k] / suma));
    return out;
  }

  /** Plan de compra del mes: cuántas acciones de cada empresa, sección por sección.
   *  lista: la pública del mes (docs/compra/lista.json). conf: la del iPhone
   *  {total, meses, reparto, posiciones (valor en $ por empresa), fuera}. */
  function planCompra(lista, conf, mes) {
    const importe = importeDelMes(conf, mes);
    const secs = (lista && lista.secciones) || {};
    const reparto = normalizarReparto(conf && conf.reparto);
    const fx = Number(lista && lista.eurusd), margen = Number((lista && lista.margen) || 0.98);
    const tope = Number((lista && lista.tope_posicion) || TOPE_POSICION);
    const fuera = new Set(((conf && conf.fuera) || []).map((t) => String(t).toUpperCase()));
    const valorPos = {};
    Object.entries((conf && conf.posiciones) || {}).forEach(([k, v]) => { if (Number(v) > 0) valorPos[k] = Number(v); });
    const ordenes = [], secciones = {};
    let sinInvertir = 0;
    if (!(importe > 0) || !(fx > 0)) return { importe, ordenes, secciones, sinInvertir: importe, gastoEur: 0 };
    Object.keys(reparto).forEach((k) => {
      const eur = importe * reparto[k];
      const disponibles = ((secs[k] && secs[k].ordenes) || []).filter((o) => !fuera.has(String(o.empresa).toUpperCase()) && Number(o.precio_usd) > 0);
      const info = { eur, pausada: !!(secs[k] && secs[k].pausada), sinLista: !secs[k], ordenes: [], sobranteEur: 0 };
      secciones[k] = info;
      if (!disponibles.length) { info.sobranteEur = eur; sinInvertir += eur; return; }
      const usd = eur * fx * margen;
      const r = repartir(usd, disponibles.map((o) => o.empresa), valorPos, tope);
      let gastado = 0;
      disponibles.forEach((o) => {
        const dolares = r.compras[o.empresa] || 0;
        const q = Math.floor((dolares / Number(o.precio_usd)) * 1000 + 1e-9) / 1000;
        const usdOrden = q * Number(o.precio_usd);
        if (!(q > 0) || usdOrden / fx < MIN_ORDEN_EUR) return;
        const ord = { seccion: k, empresa: o.empresa, ticker: o.ticker, cantidad: q, precio_usd: Number(o.precio_usd),
                      usd: Math.round(usdOrden * 100) / 100, eur: Math.round((usdOrden / fx) * 100) / 100 };
        info.ordenes.push(ord); ordenes.push(ord);
        valorPos[o.empresa] = (valorPos[o.empresa] || 0) + usdOrden;
        gastado += usdOrden / fx;
      });
      info.sobranteEur = Math.max(0, eur - gastado);
      sinInvertir += info.sobranteEur;
    });
    const gastoEur = ordenes.reduce((s, o) => s + o.eur, 0);
    return { importe, ordenes, secciones, sinInvertir, gastoEur };
  }

  /** UTF-8 JSON ⇄ base64url (para pasar datos a Scriptable por URL y de vuelta por el portapapeles). */
  function aB64url(obj) {
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    let bin = ""; bytes.forEach((b) => (bin += String.fromCharCode(b)));
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function deB64url(txt) {
    const s = String(txt || "").trim().replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(s + "===".slice((s.length + 3) % 4));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  const PREFIJO_COMPRA = "VIGIA-COMPRA1:";
  const PREFIJO_COMPRAS = "VIGIA-COMPRAS1:";

  /** Lee lo que el iPhone copia tras comprar («VIGIA-COMPRA1:…») → {id, mes, entorno, compras}. */
  /** Lee el código que va detrás de un prefijo. El iPhone puede partir el texto en líneas (o colarse espacios
   *  al pegar): se juntan los trozos y, si detrás viene otro texto, se van quitando trozos por el final. */
  function leerCodigo(t, prefijo) {
    const i = t.indexOf(prefijo);
    if (i < 0) return null;
    const trozos = ((/^[A-Za-z0-9_\-+/=\s]+/.exec(t.slice(i + prefijo.length)) || [""])[0]).split(/\s+/).filter(Boolean);
    let d = null;
    for (let n = trozos.length; n > 0 && !d; n--) {
      try { d = deB64url(trozos.slice(0, n).join("")); } catch (e) { d = null; }
    }
    return d;
  }

  function validarCompra(d) {
    if (!d || typeof d.id !== "string" || !/^\d{4}-\d{2}$/.test(d.mes || "") || !Array.isArray(d.compras)) return null;
    const compras = d.compras.filter((c) => c && typeof c.t === "string" && Number(c.q) > 0 && Number(c.p) > 0 && typeof c.s === "string");
    const fx = Number(d.fx);
    return { id: d.id, mes: d.mes, entorno: d.entorno === "demo" ? "demo" : "live", fecha: /^\d{4}-\d{2}-\d{2}$/.test(d.fecha || "") ? d.fecha : null, compras,
             fx: fx > 0.3 && fx < 5 ? fx : null };
  }

  /** Una compra copiada en el iPhone («VIGIA-COMPRA1:…»), o null. */
  function leerCompraIphone(texto) {
    const t = String(texto || "").trim();
    if (t.includes(PREFIJO_COMPRAS)) return null;
    return validarCompra(leerCodigo(t, PREFIJO_COMPRA));
  }

  /** Una o todas las compras copiadas en el iPhone («VIGIA-COMPRA1:…» o «VIGIA-COMPRAS1:…»), o null. */
  function leerComprasIphone(texto) {
    const t = String(texto || "").trim();
    if (t.includes(PREFIJO_COMPRAS)) {
      const d = leerCodigo(t, PREFIJO_COMPRAS);
      const lista = d && Array.isArray(d.compras) ? d.compras.map(validarCompra).filter(Boolean) : [];
      return lista.length ? lista : null;
    }
    const c = leerCompraIphone(t);
    return c ? [c] : null;
  }

  /** Operaciones de la cartera a partir de la compra del iPhone. */
  function opsDeCompraIphone(compra, fechaDefecto, fxDefecto) {
    const fx = compra.fx || fxDefecto || null;              // el cambio con el que compró el iPhone (o el de la lista)
    return (compra.compras || []).map((c) => ({ tipo: "compra", ticker: String(c.t).toUpperCase(), acciones: Number(c.q),
      precio: Number(c.p), comision: 0, fecha: compra.fecha || fechaDefecto, paq: c.s, ...(fx ? { fx } : {}) }));
  }

  // ───────────────────────── en euros ─────────────────────────
  // Las acciones cotizan en dólares y las operaciones se guardan en dólares; tú pagas en euros. Cada operación
  // lleva el cambio de su día (fx = dólares por euro); las que no lo tengan usan `fxDefecto`.

  /** Las operaciones con precio y comisión en euros (al cambio de cada una). */
  function opsEnEuros(ops, fxDefecto) {
    return ops.map((o) => {
      const fx = o.fx > 0 ? o.fx : fxDefecto;
      return fx > 0 ? { ...o, precio: o.precio / fx, comision: (o.comision || 0) / fx } : null;
    }).filter(Boolean);
  }

  /** El marcador frente al S&P 500, en euros. Mismos flujos en dólares que `marcador` (poner los mismos euros el
   *  mismo día en el S&P 500 compra los mismos dólares), valor de hoy pasado a euros al cambio de hoy, y lo que
   *  pusiste, al cambio de cada día. Así la ganancia y la rentabilidad anual incluyen lo que ha movido el dólar. */
  function marcadorEnEuros(ops, empresas, spy, hoy, fxDefecto, fxHoy, dividendos) {
    const mk = marcador(ops, empresas, spy, hoy);
    if (!mk || !(fxHoy > 0)) return null;
    const opsE = opsEnEuros(ops, fxDefecto);
    if (opsE.length !== ops.length) return null;
    const flujos = opsE.map((o) => ({ fecha: o.fecha, v: o.tipo === "compra" ? -(o.acciones * o.precio + o.comision) : o.acciones * o.precio - o.comision }));
    const neto = -flujos.reduce((s, f) => s + f.v, 0);
    // Los dividendos que cobras (ya en euros) son dinero que te devuelve tu cartera: suman a tu lado.
    const divs = (dividendos || []).filter((d) => d && d.eur > 0 && /^\d{4}-\d{2}-\d{2}$/.test(d.fecha || ""));
    const cobrado = divs.reduce((s, d) => s + d.eur, 0);
    const cf = flujos.sort((a, b) => a.fecha.localeCompare(b.fecha)).map((f) => ({ t: ms(f.fecha), v: f.v }));
    const cfU = [...flujos, ...divs.map((d) => ({ fecha: d.fecha, v: d.eur }))].sort((a, b) => a.fecha.localeCompare(b.fecha)).map((f) => ({ t: ms(f.fecha), v: f.v }));
    const fin = hoy || mk.spyHasta;
    const vU = mk.usuario.valor / fxHoy, vS = mk.spy.valor / fxHoy;
    return { ...mk, aportadoNeto: neto, dividendos: cobrado,
             usuario: { valor: vU + cobrado, ganancia: vU + cobrado - neto, xirr: xirr([...cfU, { t: ms(fin), v: vU }]) },
             spy: { valor: vS, ganancia: vS - neto, xirr: xirr([...cf, { t: ms(fin), v: vS }]) },
             diferencia: vU + cobrado - vS };
  }

  /** Un dividendo cobrado: { id, fecha, ticker, eur } (en euros, lo que te llega a la cuenta), o { error }. */
  function normalizarDividendo(d) {
    if (!d || typeof d !== "object") return { error: "Dividendo vacío." };
    const ticker = String(d.ticker || "").trim().toUpperCase();
    const eur = Number(String(d.eur ?? "").replace(",", "."));
    const fecha = String(d.fecha || "");
    if (!/^[A-Z0-9.\-]{1,10}$/.test(ticker)) return { error: "Falta la empresa (su ticker, como en la lista)." };
    if (!(eur > 0) || eur > 1e6) return { error: "El importe tiene que ser un número de euros mayor que 0." };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return { error: "Falta la fecha." };
    return { div: { id: String(d.id || "d" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)), fecha, ticker, eur: Math.round(eur * 100) / 100 } };
  }

  // ───────────────────────── splits y dividendos automáticos ─────────────────────────
  // precios.json trae, de cada empresa de las listas, sus splits [[día, factor]] y sus dividendos
  // [[día de corte, dólares que pagó cada acción ese día, dólares por euro de ese día]]. Con tus operaciones
  // (que solo viven en este iPhone) se sabe cuántas acciones tenías cada día y cuánto te tocó.

  const RETENCION_EEUU = 0.15;     // lo que retiene EE. UU. de cada dividendo (con el W-8BEN que firma Trading 212)

  /** Producto de los splits de `lista` con fecha > desde y <= hasta (las acciones que había se multiplican por él). */
  function factorSplits(lista, desde, hasta) {
    return (Array.isArray(lista) ? lista : []).reduce((f, s) => (Array.isArray(s) && s[0] > desde && s[0] <= hasta && s[1] > 0 ? f * s[1] : f), 1);
  }

  /** Las operaciones pasadas a acciones de hoy: tras un split 2×1, la compra de 1 acción a 100 $ cuenta como 2 a 50 $
   *  (lo que pagaste no cambia). Sin esto, después de un split la cartera valdría la mitad (o el doble). */
  function ajustarSplits(ops, splits, hoy) {
    if (!splits) return ops;
    return ops.map((o) => {
      const f = factorSplits(splits[o.ticker], o.fecha, hoy || "9999-12-31");
      return f !== 1 ? { ...o, acciones: o.acciones * f, precio: o.precio / f } : o;
    });
  }

  /** Los dividendos que te tocan: por cada pago de cada empresa que tienes, las acciones que tenías ANTES del día de
   *  corte (las compradas ese mismo día ya no cobran) × lo que pagó cada una, menos la retención de EE. UU., al cambio
   *  de ese día. Son una estimación: Trading 212 los ingresa unas semanas después del día de corte. */
  function dividendosEstimados(ops, pagos, splits, hoy, fxDefecto, retencion = RETENCION_EEUU) {
    if (!pagos || !ops.length) return [];
    const porTicker = {};
    ops.forEach((o) => { (porTicker[o.ticker] = porTicker[o.ticker] || []).push(o); });
    const fin = hoy || hoyISO();
    const out = [];
    Object.entries(porTicker).forEach(([t, lista]) => {
      const ps = Array.isArray(pagos[t]) ? pagos[t] : [];
      const sp = splits ? splits[t] : null;
      ps.forEach((p) => {
        if (!Array.isArray(p)) return;
        const [corte, dps, fxP] = p;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(corte || "") || !(dps > 0) || corte > fin) return;
        const acciones = lista.reduce((s, o) => (o.fecha < corte ? s + (o.tipo === "compra" ? 1 : -1) * o.acciones * factorSplits(sp, o.fecha, corte) : s), 0);
        if (!(acciones > 1e-9)) return;
        const fx = fxP > 0.3 && fxP < 5 ? fxP : fxDefecto;
        if (!(fx > 0)) return;
        const eur = Math.round(acciones * dps * (1 - retencion) / fx * 100) / 100;
        if (eur > 0) out.push({ id: `auto-${t}-${corte}`, fecha: corte, ticker: t, eur, acciones, dps, auto: true });
      });
    });
    return out.sort((a, b) => a.fecha.localeCompare(b.fecha) || a.ticker.localeCompare(b.ticker));
  }

  /** Los automáticos más los que apuntaste a mano. Uno apuntado a mano de la misma empresa entre 10 días antes y
   *  75 después del día de corte es ese mismo pago (lo que de verdad te llegó): sustituye al estimado. */
  function combinarDividendos(auto, manual) {
    const usados = new Set();
    const quedan = (auto || []).filter((a) => {
      const m = (manual || []).find((d) => !usados.has(d.id) && d.ticker === a.ticker && d.fecha >= sumarDias(a.fecha, -10) && d.fecha <= sumarDias(a.fecha, 75));
      if (m) { usados.add(m.id); return false; }
      return true;
    });
    return [...quedan, ...(manual || [])].sort((x, y) => x.fecha.localeCompare(y.fecha));
  }

  const API = {
    TOPE_POSICION, MESES_REVISION, TESIS_ANTIGUA_DIAS, PAQUETES, NOMBRE_ATAJO_T212,
    ms, iso, hoyISO, sumarDias, mesesEntre,
    normalizarOperacion, calcular, valorar, revisar, resumenPorPaquete, impuestoSiVende,
    avisosDosMeses, avisosVentaConPerdida, repartir, xirr, precioSpy, marcador,
    tickerT212, pesosTarta, cuerpoTarta, enlaceAtajoT212, comprasDeTarta,
    MIN_ORDEN_EUR, MAX_IMPORTE_MES, PREFIJO_COMPRA, mesSiguiente, mesDe, importeDelMes, normalizarReparto, planCompra, aB64url, deB64url, leerCompraIphone, leerComprasIphone, opsDeCompraIphone,
    opsEnEuros, marcadorEnEuros, normalizarDividendo,
    RETENCION_EEUU, factorSplits, ajustarSplits, dividendosEstimados, combinarDividendos,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = API;
  else raiz.Mensual = API;
})(typeof window !== "undefined" ? window : globalThis);
