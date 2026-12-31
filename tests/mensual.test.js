// Pruebas de las cuentas de Vigía (docs/mensual.js): reparto de la compra, euros, dividendos y lo que copia el
// iPhone. Se lanzan solas en cada cambio (workflow «Pruebas») y a mano con:  node --test tests/*.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("../docs/mensual.js");

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const compra = (id, mes, extra = {}) => ({ id, mes, entorno: "live", fecha: `${mes}-03`, fx: 1.09,
  compras: [{ t: "YELP", q: 0.5, p: 20, s: "lynch_p" }, { t: "ADBE", q: 0.05, p: 300, s: "calidad_g" }], ...extra });

const orden = (t, p) => ({ empresa: t, ticker: `${t}_US_EQ`, precio_usd: p });

test("planCompra: no gasta más del 98 % y reparte con 3 decimales", () => {
  const lista = { mes: "2026-12", eurusd: 1.1, margen: 0.98, tope_posicion: 0.25, secciones: {
    lynch_p: { ordenes: [orden("AAA", 10), orden("BBB", 33.3), orden("DDD", 7.77)] },
    calidad_g: { ordenes: [orden("CCC", 250), orden("EEE", 81.5), orden("FFF", 140)] } } };
  const plan = M.planCompra(lista, { total: 400, reparto: { lynch_p: 50, calidad_g: 50 } }, "2026-12");
  assert.equal(plan.importe, 400);
  assert.ok(plan.gastoEur <= 400 * 0.98 + 0.01, `gasta ${plan.gastoEur}`);
  assert.ok(plan.gastoEur > 380, `gasta muy poco: ${plan.gastoEur}`);
  plan.ordenes.forEach((o) => {
    assert.ok(o.cantidad > 0);
    assert.ok(Math.abs(o.cantidad * 1000 - Math.round(o.cantidad * 1000)) < 1e-6, "cantidades con 3 decimales como mucho");
    assert.ok(o.eur >= M.MIN_ORDEN_EUR);
  });
});

test("planCompra: ninguna empresa pasa del 25 % de la cartera (lo que no cabe se queda en la cuenta)", () => {
  const lista = { mes: "2026-12", eurusd: 1.1, margen: 0.98, tope_posicion: 0.25, secciones: {
    lynch_p: { ordenes: [orden("AAA", 10), orden("BBB", 33.3)] }, calidad_g: { ordenes: [orden("CCC", 250)] } } };
  const plan = M.planCompra(lista, { total: 400, reparto: { lynch_p: 50, calidad_g: 50 } }, "2026-12");
  const total = plan.ordenes.reduce((s, o) => s + o.eur, 0) + plan.sinInvertir;
  plan.ordenes.forEach((o) => assert.ok(o.eur <= 0.25 * 400 + 0.01, `${o.empresa}: ${o.eur} €`));
  assert.ok(plan.sinInvertir > 90, "con 3 empresas, una cuarta parte se queda sin invertir");
  assert.ok(Math.abs(total - 400) < 15);
});

test("planCompra: sin importe o sin cambio euro/dólar no compra nada", () => {
  assert.equal(M.planCompra({ eurusd: 1.1, secciones: {} }, { total: 0 }, "2026-12").ordenes.length, 0);
  assert.equal(M.planCompra({ secciones: { lynch_p: { ordenes: [{ empresa: "A", precio_usd: 1 }] } } }, { total: 100 }, "2026-12").ordenes.length, 0);
});

test("leerComprasIphone: una compra, todas, partidas en líneas y basura", () => {
  const una = "VIGIA-COMPRA1:" + b64(compra("live:2026-12", "2026-12"));
  assert.equal(M.leerComprasIphone(una).length, 1);
  assert.equal(M.leerCompraIphone(una).fx, 1.09);
  const partida = "VIGIA-COMPRA1:" + b64(compra("live:2026-12", "2026-12")).match(/.{1,64}/g).join("\r\n") + "\n\nOK";
  assert.equal(M.leerComprasIphone(partida)[0].compras.length, 2);
  const todas = "VIGIA-COMPRAS1:" + b64({ version: 1, compras: [compra("live:2026-11", "2026-11"), compra("live:2026-12", "2026-12")] });
  assert.deepEqual(M.leerComprasIphone(todas).map((c) => c.id), ["live:2026-11", "live:2026-12"]);
  assert.equal(M.leerCompraIphone(todas), null, "la de una sola no lee el código de todas");
  assert.equal(M.leerComprasIphone("hola"), null);
  assert.equal(M.leerComprasIphone("VIGIA-COMPRA1:" + "x".repeat(40)), null);
});

test("opsDeCompraIphone: guarda el cambio de la compra o, si no lo trae, el que se le da", () => {
  const c = M.leerCompraIphone("VIGIA-COMPRA1:" + b64(compra("live:2026-12", "2026-12")));
  assert.ok(M.opsDeCompraIphone(c, "2026-12-30", 1.05).every((o) => o.fx === 1.09));
  assert.ok(M.opsDeCompraIphone({ ...c, fx: null }, "2026-12-30", 1.05).every((o) => o.fx === 1.05));
});

test("en euros: lo puesto al cambio de cada compra y la ganancia incluye los dividendos", () => {
  const ops = [{ id: "a", tipo: "compra", ticker: "AAA", acciones: 10, precio: 109, comision: 0, fecha: "2026-01-03", fx: 1.09 }]
    .map((o) => M.normalizarOperacion(o).op);
  assert.equal(ops[0].fx, 1.09);
  const e = M.opsEnEuros(ops, 1.2);
  assert.equal(Math.round(e[0].precio * 100) / 100, 100);
  assert.ok(Math.abs(M.calcular(e).posiciones.AAA.coste - 1000) < 1e-6);
  const spy = { f: ["2026-01-01", "2026-12-01"], c: [100, 110] }, emp = { AAA: { p: 120 } };
  const sin = M.marcadorEnEuros(ops, emp, spy, "2026-12-01", 1.09, 1.09);
  const con = M.marcadorEnEuros(ops, emp, spy, "2026-12-01", 1.09, 1.09, [{ fecha: "2026-06-01", eur: 20 }]);
  assert.ok(Math.abs(con.diferencia - sin.diferencia - 20) < 1e-9);
  assert.equal(con.dividendos, 20);
  assert.ok(con.usuario.xirr > sin.usuario.xirr);
});

test("normalizarDividendo: acepta comas y rechaza lo que falta", () => {
  assert.equal(M.normalizarDividendo({ ticker: "rdn", eur: "3,25", fecha: "2026-12-15" }).div.eur, 3.25);
  assert.ok(M.normalizarDividendo({ ticker: "", eur: 1, fecha: "2026-12-15" }).error);
  assert.ok(M.normalizarDividendo({ ticker: "RDN", eur: 0, fecha: "2026-12-15" }).error);
  assert.ok(M.normalizarDividendo({ ticker: "RDN", eur: 1, fecha: "ayer" }).error);
});

test("calcular: una venta saca primero las acciones más antiguas (FIFO)", () => {
  const ops = [
    { id: "1", tipo: "compra", ticker: "X", acciones: 1, precio: 10, comision: 0, fecha: "2026-01-01" },
    { id: "2", tipo: "compra", ticker: "X", acciones: 1, precio: 20, comision: 0, fecha: "2026-02-01" },
    { id: "3", tipo: "venta", ticker: "X", acciones: 1, precio: 30, comision: 0, fecha: "2026-03-01" },
  ].map((o) => M.normalizarOperacion(o).op);
  const p = M.calcular(ops).posiciones.X;
  assert.equal(p.acciones, 1);
  assert.equal(p.coste, 20);
});

// ── dividendos automáticos y splits ──
const op = (fecha, acciones, precio, ticker = "KO", tipo = "compra") => ({ id: fecha + ticker + tipo, fecha, ticker, tipo, acciones, precio, comision: 0 });

test("dividendosEstimados: acciones de antes del día de corte × lo pagado, menos el 15 %, al cambio de ese día", () => {
  const ops = [op("2026-01-10", 2, 60), op("2026-03-14", 1, 62), op("2026-05-01", 0.5, 64, "KO", "venta")];
  const pagos = { KO: [["2025-12-01", 0.5, 1.1], ["2026-03-14", 0.51, 1.1], ["2026-06-13", 0.51, 1.2], ["2027-01-01", 0.6, 1.1]] };
  const d = M.dividendosEstimados(ops, pagos, null, "2026-12-31", 1.15);
  // dic-2025: aún no tenía; 14-mar: la compra de ese día no cobra (2 acciones); jun: 2 + 1 − 0,5; 2027: aún no ha llegado
  assert.equal(d.length, 2);
  assert.deepEqual(d.map((x) => x.fecha), ["2026-03-14", "2026-06-13"]);
  assert.equal(d[0].acciones, 2);
  assert.equal(d[0].eur, Math.round(2 * 0.51 * 0.85 / 1.1 * 100) / 100);
  assert.equal(d[1].acciones, 2.5);
  assert.equal(d[1].eur, Math.round(2.5 * 0.51 * 0.85 / 1.2 * 100) / 100);
  assert.ok(d.every((x) => x.auto && x.ticker === "KO"));
  // sin cambio guardado en el pago, usa el de hoy
  const sinFx = M.dividendosEstimados([op("2026-01-10", 10, 60)], { KO: [["2026-02-01", 1]] }, null, "2026-12-31", 1.25);
  assert.equal(sinFx[0].eur, 6.8);
});

test("dividendosEstimados y ajustarSplits: tras un split 2×1 tienes el doble de acciones, con el mismo dinero puesto", () => {
  const ops = [op("2026-01-10", 3, 100, "NVX")];
  const splits = { NVX: [["2026-06-01", 2]] };
  const pagos = { NVX: [["2026-03-01", 0.4, 1], ["2026-09-01", 0.2, 1]] };   // lo que pagó cada acción ESE día
  const d = M.dividendosEstimados(ops, pagos, splits, "2026-12-31", 1);
  assert.deepEqual(d.map((x) => x.acciones), [3, 6]);
  assert.deepEqual(d.map((x) => x.eur), [1.02, 1.02]);
  const aj = M.ajustarSplits(ops, splits, "2026-12-31");
  assert.equal(aj[0].acciones, 6);
  assert.equal(aj[0].precio, 50);
  assert.equal(M.calcular(aj).posiciones.NVX.coste, 300);
  assert.equal(M.ajustarSplits(ops, splits, "2026-05-31")[0].acciones, 3, "un split que aún no ha pasado no cuenta");
  assert.equal(M.ajustarSplits(ops, null, "2026-12-31"), ops);
});

test("combinarDividendos: el apuntado a mano sustituye al estimado del mismo pago y suma los demás", () => {
  const auto = [{ id: "auto-KO-2026-03-14", fecha: "2026-03-14", ticker: "KO", eur: 0.79, auto: true },
                { id: "auto-KO-2026-06-13", fecha: "2026-06-13", ticker: "KO", eur: 0.9, auto: true }];
  const manual = [{ id: "d1", fecha: "2026-04-01", ticker: "KO", eur: 0.8 }, { id: "d2", fecha: "2026-04-02", ticker: "PEP", eur: 2 }];
  const t = M.combinarDividendos(auto, manual);
  assert.deepEqual(t.map((x) => x.id), ["d1", "d2", "auto-KO-2026-06-13"]);
  assert.ok(Math.abs(t.reduce((s, x) => s + x.eur, 0) - 3.7) < 1e-9);
});
