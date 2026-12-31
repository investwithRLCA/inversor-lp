// Vigía sin cobertura: guarda en el iPhone la página y lo último que se leyó (informe, lista, precios), para que se
// abra al instante y funcione aunque no haya conexión. Tu cartera no pasa por aquí: vive en el almacenamiento de
// la página, como siempre. Al cambiar VERSION se borra lo guardado de la versión anterior.
const VERSION = "vigia-26";
const PIEZAS = ["./", "./index.html", "./mensual.js?v=16", "./mensual-ui.js?v=26", "./icon.svg", "./manifest.webmanifest"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(PIEZAS)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Los datos se guardan sin el «?t=…» que se añade para no leer copias viejas.
function claveDe(req) {
  const u = new URL(req.url);
  if (req.mode === "navigate" || u.pathname.includes("/compra/")) return u.origin + u.pathname;
  return req.url;
}

function guardar(clave, resp) {
  if (resp && (resp.ok || resp.type === "opaque")) {
    const copia = resp.clone();
    caches.open(VERSION).then((c) => c.put(clave, copia)).catch(() => { /* lleno o privado: da igual */ });
  }
  return resp;
}

// Red primero (con un límite de espera) y, si no hay conexión, lo último guardado.
function redPrimero(req, espera) {
  const clave = claveDe(req);
  return new Promise((resolver) => {
    let hecho = false;
    const deCache = () => caches.match(clave).then((r) => r || (req.mode === "navigate" ? caches.match("./index.html") : null));
    const t = espera ? setTimeout(() => deCache().then((r) => { if (r && !hecho) { hecho = true; resolver(r); } }), espera) : null;
    fetch(req).then((r) => { guardar(clave, r); if (!hecho) { hecho = true; clearTimeout(t); resolver(r); } })
      .catch(() => deCache().then((r) => { if (!hecho) { hecho = true; clearTimeout(t); resolver(r || Response.error()); } }));
  });
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const u = new URL(req.url);
  const propia = u.origin === self.location.origin;
  if (req.mode === "navigate") { e.respondWith(redPrimero(req, 3000)); return; }
  // Datos que cambian (lista y precios de cada hora, informe, fichas, script del iPhone): siempre de la red si hay.
  if ((propia && (u.pathname.includes("/compra/") || /\/(mercados\.json|vigia-compra\.js)$/.test(u.pathname))) || u.hostname.endsWith(".supabase.co")) {
    e.respondWith(redPrimero(req, 0));
    return;
  }
  // Piezas con versión (?v=…), icono, fuentes y el lector de informes: lo guardado al instante.
  if (propia || /fonts\.(googleapis|gstatic)\.com|cdn\.jsdelivr\.net/.test(u.hostname)) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((r) => guardar(req, r))));
  }
});
