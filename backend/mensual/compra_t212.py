"""Lista de la compra del mes para Trading 212 (la lee el script «Vigia Compra» del iPhone).

Se publica UNA vez al mes: el primer día de bolsa de EE. UU. del mes, en la primera pasada
con la bolsa abierta (el workflow pasa cada hora a y 7 de 13:07 a 21:07 UTC, de lunes a
viernes), con los precios de ese momento. Después, cada hora con la bolsa abierta, se le ponen
los precios al día: MISMAS empresas, solo cambian los precios y el cambio euro/dólar, para que
compres el día que compres el reparto salga con precios de esa hora:

    docs/compra/lista.json             la última real (la que lee el iPhone)
    docs/compra/lista-<AAAA-MM>.json   archivo de cada mes
    docs/compra/lista-prueba.json      la de PRUEBA (--forzar): solo la usa la cuenta Practice

Lleva, por sección, las empresas elegidas con su ticker de Trading 212 y su precio, el
cambio euro/dólar del BCE y el tope por empresa. NO lleva importes: cuánto inviertes y
cómo lo repartes lo decides en Vigía y vive solo en tu iPhone. El script del iPhone
reparte tu total entre secciones y empresas con la misma regla que Vigía (a partes
iguales, sin pasar del tope por empresa contando lo que ya tienes) y lanza una orden de
compra a mercado por empresa. Solo compra: nunca vende.

Por qué hay dólares: tú pagas en euros y Trading 212 convierte solo, pero su API solo
admite órdenes en número de acciones (no en euros), así que el iPhone calcula cuántas
acciones son con el precio en dólares y el cambio. Se gasta el 98 % (MARGEN) para que
una subida del precio o la comisión de cambio no dejen la última orden sin saldo.

Una lista generada a mano con --forzar va a lista-prueba.json, lleva "prueba": true y nunca toca
la real: la cuenta real del iPhone ni la mira. lista.json existe siempre (aunque sea vacía) para
que el atajo del iPhone pueda leer su mes sin errores.

Solo datos públicos de empresas: nada de tu cartera ni de tus importes.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

AQUI = Path(__file__).resolve().parent
NO_DISPONIBLES = AQUI / "t212_no_disponibles.txt"   # tickers que Trading 212 no tiene
SECCIONES = ("lynch_p", "calidad_g", "lynch_g", "dividendos")
MARGEN = 0.98          # se gasta el 98 % del importe
DECIMALES = 3          # acciones con 3 decimales (Trading 212 admite hasta 4)
SCRIPT_MINIMO = 1      # versión mínima del script del iPhone que entiende esta lista
VERSION_LISTA = 2
LISTA_VACIA = {"v": VERSION_LISTA, "mes": "", "prueba": False, "secciones": {},
               "nota": "Aún no hay ninguna lista real publicada."}


def ticker_t212(t: str) -> str:
    """AAPL → AAPL_US_EQ, BRK.B → BRK_B_US_EQ (igual que tickerT212 en docs/mensual.js)."""
    s = str(t or "").strip().upper()
    for c in ".-/ ":
        s = s.replace(c, "_")
    while "__" in s:
        s = s.replace("__", "_")
    return s + "_US_EQ"


def no_disponibles() -> set[str]:
    if not NO_DISPONIBLES.exists():
        return set()
    out = set()
    for linea in NO_DISPONIBLES.read_text(encoding="utf-8").splitlines():
        linea = linea.split("#", 1)[0].strip().upper()
        if linea:
            out.add(linea)
    return out


def eurusd() -> float:
    """Dólares por euro (BCE vía Frankfurter; si falla, el XML diario del BCE)."""
    errores = []
    try:
        with urllib.request.urlopen("https://api.frankfurter.app/latest?from=EUR&to=USD", timeout=20) as r:
            v = float(json.load(r)["rates"]["USD"])
            if 0.5 < v < 2.5:
                return v
    except Exception as e:  # noqa: BLE001
        errores.append(f"frankfurter: {e}")
    try:
        with urllib.request.urlopen("https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml", timeout=20) as r:
            xml = r.read().decode("utf-8", "replace")
        i = xml.index("currency='USD'")
        j = xml.index("rate='", i) + 6
        v = float(xml[j:xml.index("'", j)])
        if 0.5 < v < 2.5:
            return v
    except Exception as e:  # noqa: BLE001
        errores.append(f"bce: {e}")
    raise RuntimeError("No se pudo obtener el cambio euro/dólar: " + "; ".join(errores))


def secciones_de(inf: dict) -> dict[str, dict]:
    """Candidatas de cada sección. Las que la autocorrección tiene en pausa salen vacías y marcadas."""
    paqs = dict(inf.get("paquetes") or {})
    activos = set(inf.get("paquetes_activos") or paqs.keys())
    out: dict[str, dict] = {}
    for k in SECCIONES:
        if k == "dividendos":
            d = inf.get("dividendos")
            if isinstance(d, dict):
                out[k] = {"cands": list(d.get("candidatas") or []), "pausada": False}
            continue
        if k in paqs:
            activa = k in activos
            out[k] = {"cands": list((paqs[k] or {}).get("candidatas") or []) if activa else [], "pausada": not activa}
    return out


def precio_fiable(vivo: float | None, del_informe: float) -> float:
    """El precio en vivo, salvo que se aleje más de un 35 % del informe (sería un símbolo
    equivocado o un dato roto): entonces, el del informe."""
    if vivo and vivo > 0 and abs(vivo / del_informe - 1) <= 0.35:
        return float(vivo)
    return float(del_informe)


def ordenes_de(cands: list[dict], fuera: set[str], vivos: dict[str, float] | None = None) -> tuple[list[dict], list[str]]:
    """Empresas de una sección con su ticker de Trading 212 y su precio (sin las que no tiene)."""
    vivos = vivos or {}
    vistas, out, quitadas = set(), [], []
    for c in cands:
        t = str(c.get("ticker") or "").upper()
        p = c.get("precio")
        if not t or t in vistas:
            continue
        vistas.add(t)
        if t in fuera:
            quitadas.append(t)
            continue
        if not isinstance(p, (int, float)) or p <= 0:
            continue
        # el ticker exacto que comprobó el informe en Trading 212 («t212»); si no lo trae, el deducido
        out.append({"empresa": t, "ticker": str(c.get("t212") or ticker_t212(t)),
                    "precio_usd": round(precio_fiable(vivos.get(t), float(p)), 4)})
    return out, sorted(quitadas)


def lista_mes(inf: dict, fx: float, fuera: set[str], vivos: dict[str, float] | None = None,
              precios_de: str | None = None, prueba: bool = False) -> dict:
    secs = {}
    for clave, s in secciones_de(inf).items():
        ordenes, quitadas = ordenes_de(s["cands"], fuera, vivos)
        secs[clave] = {"ordenes": ordenes, "pausada": s["pausada"], "quitadas_no_en_trading212": quitadas}
    tope = ((inf.get("parametros") or {}).get("tope_posicion"))
    t2 = inf.get("t212") or {}
    return {
        "v": VERSION_LISTA,
        "script_minimo": SCRIPT_MINIMO,
        "mes": inf.get("mes"),                  # el iPhone solo compra si coincide con el mes actual
        "prueba": bool(prueba),                 # true = generada a mano: nunca se compra con dinero real
        "datos_a": inf.get("datos_a"),
        "generado": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        # «AAAA-MM-DD …» al principio: el iPhone calcula con eso cuántos días tienen los precios
        "precios_de": precios_de or f"{inf.get('datos_a')} (precios del informe)",
        "eurusd": fx,
        "margen": MARGEN,
        "decimales": DECIMALES,
        "tope_posicion": float(tope) if isinstance(tope, (int, float)) and tope > 0 else 0.25,
        "t212_comprobado": bool(t2.get("comprobado")),   # el informe comprobó que todas están en Trading 212
        "secciones": secs,
    }


def informe_de_supabase() -> dict | None:
    """El último informe mensual guardado (tabla mensual_informes)."""
    from pipeline import Repo
    res = (Repo().db.table("mensual_informes").select("creado_el,mes,informe")
           .order("creado_el", desc=True).limit(1).execute())
    return res.data[0]["informe"] if res.data else None


def en_horario_de_bolsa(ahora: datetime) -> bool:
    """Lunes a viernes entre 15:00 y 19:30 UTC: la bolsa de EE. UU. está abierta tanto en horario
    de verano (13:30-20:00 UTC) como de invierno (14:30-21:00 UTC). No sabe de festivos."""
    m = ahora.hour * 60 + ahora.minute
    return ahora.weekday() < 5 and 15 * 60 <= m <= 19 * 60 + 30


def mercado_abierto(fh, ahora: datetime | None = None) -> bool:
    """¿Está abierta ahora la bolsa de EE. UU.? Mira la hora de la última operación del SPY:
    si es de hace menos de 20 minutos, sí (cubre fines de semana y festivos). Si Finnhub no
    responde, decide por el horario (un festivo raro solo haría que la orden espere a la apertura)."""
    ahora = ahora or datetime.now(timezone.utc)
    try:
        d = fh._get("quote", symbol="SPY")
        t = float(d.get("t") or 0)
    except Exception as e:  # noqa: BLE001
        print(f"Finnhub no responde ({e}): se decide por el horario de la bolsa.")
        return en_horario_de_bolsa(ahora)
    return bool(t) and (ahora.timestamp() - t) < 20 * 60


def precios_vivos(fh, tickers: list[str]) -> dict[str, float]:
    out = {}
    for t in tickers:
        try:
            p = fh.quote(t)
            if not p and "-" in t:                       # BRK-B (SEC) → BRK.B (Finnhub)
                p = fh.quote(t.replace("-", "."))
            if p and p > 0:
                out[t] = float(p)
        except Exception as e:  # noqa: BLE001
            print(f"  sin precio en vivo para {t} ({e}): se usa el del informe")
    return out


AVISO_SIN_LISTA = (3, 10)       # del día 3 al 10, si aún no hay informe del mes: aviso al móvil
                                # (avisos.py no lo repite si ya salió en las últimas 12 horas)


def toca_avisar_sin_lista(ahora: datetime) -> bool:
    return AVISO_SIN_LISTA[0] <= ahora.day <= AVISO_SIN_LISTA[1]


def refrescar(lista: dict, vivos: dict[str, float], fx: float | None, precios_de: str,
              ahora: datetime | None = None) -> tuple[dict, int]:
    """La MISMA lista (mismas empresas, mismo mes) con los precios de ahora. Un precio que se aleje
    más de un 35 % del anterior se ignora (sería un dato roto) y se deja el que había. Devuelve la
    lista nueva y cuántas empresas traían precio en vivo."""
    nueva = json.loads(json.dumps(lista))
    con_precio = 0
    for s in (nueva.get("secciones") or {}).values():
        for o in s.get("ordenes") or []:
            t = str(o.get("empresa") or "").upper()
            if t in vivos:
                con_precio += 1
            o["precio_usd"] = round(precio_fiable(vivos.get(t), float(o["precio_usd"])), 4)
    if fx:
        nueva["eurusd"] = fx
    nueva["precios_de"] = precios_de
    nueva["actualizado"] = (ahora or datetime.now(timezone.utc)).isoformat(timespec="seconds")
    return nueva, con_precio


MAX_PRECIOS = 400               # empresas de listas anteriores cuyo precio se pone al día cada hora


def tickers_de_listas(sal: Path) -> list[str]:
    """Todas las empresas que han salido en alguna lista mensual (las de prueba no), de la más reciente a la
    más antigua. Son públicas: así la web puede valorar tu cartera al día sin saber qué tienes."""
    vistos: list[str] = []
    for f in sorted(sal.glob("lista-*.json"), reverse=True):
        if f.stem == "lista-prueba":
            continue
        try:
            lista = json.loads(f.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            continue
        for sec in (lista.get("secciones") or {}).values():
            for o in sec.get("ordenes") or []:
                t = str(o.get("empresa") or "").upper()
                if t and t not in vistos:
                    vistos.append(t)
    return vistos[:MAX_PRECIOS]


def rangos_52s(fh, tickers: list[str], previo: dict, ahora: datetime) -> tuple[dict, str | None]:
    """Mínimo y máximo de las últimas 52 semanas de cada empresa (Finnhub), una vez al día: con eso la web enseña
    si una empresa está cerca de su mínimo del año (barata) o de su máximo. Si Finnhub falla, se quedan los de ayer."""
    rangos = {t: v for t, v in (previo.get("rangos") or {}).items() if t in tickers}
    hoy = f"{ahora:%Y-%m-%d}"
    if previo.get("rangos_de") == hoy and all(t in rangos for t in tickers):
        return rangos, hoy
    nuevos = 0
    for t in tickers:
        try:
            m = (fh._get("stock/metric", symbol=t.replace("-", "."), metric="all") or {}).get("metric") or {}
            lo, hi = float(m.get("52WeekLow") or 0), float(m.get("52WeekHigh") or 0)
            if 0 < lo < hi:
                rangos[t] = [round(lo, 4), round(hi, 4)]
                nuevos += 1
        except Exception as e:  # noqa: BLE001
            print(f"  sin mínimo/máximo de 52 semanas para {t} ({type(e).__name__})")
    return rangos, (hoy if nuevos else previo.get("rangos_de"))


DIAS_DIVIDENDOS = 400           # cuántos días atrás se piden a Yahoo (lo anterior ya está guardado en precios.json)


def _fecha_txt(d) -> str:
    return f"{d:%Y-%m-%d}"


def dividendos_pagados(tickers: list[str], previo: dict, ahora: datetime, fx: float | None,
                       descargar=None) -> tuple[dict, dict, str | None]:
    """Dividendos por acción de cada empresa de las listas (Yahoo), una vez al día, para que la web calcule los
    tuyos con las acciones que tenías el día de corte (sin saber qué tienes: esto es público).

    · dividendos: {ticker: [[día de corte, dólares por acción, dólares por euro de ese día], ...]}. El importe es lo
      que pagó DE VERDAD cada acción ese día (Yahoo los da rebajados por los splits de después: se deshacen).
    · splits: {ticker: [[día, factor], ...]} (2 = cada acción pasa a ser 2).
    Lo de hace más de DIAS_DIVIDENDOS se conserva del precios.json anterior. Si Yahoo falla, se queda lo de ayer
    y se vuelve a probar en la pasada siguiente."""
    hoy = _fecha_txt(ahora)
    divs = {t: v for t, v in (previo.get("dividendos") or {}).items() if t in tickers}
    spl = {t: v for t, v in (previo.get("splits") or {}).items() if t in tickers}
    if previo.get("dividendos_de") == hoy or not tickers:
        return divs, spl, previo.get("dividendos_de")
    import pandas as pd
    from .dividendos import descargar_dividendos
    from .pit import factor_splits
    desde_txt = _fecha_txt(ahora - timedelta(days=DIAS_DIVIDENDOS))
    try:
        datos = (descargar or descargar_dividendos)(tickers, desde_txt)
    except Exception as e:  # noqa: BLE001
        print(f"Yahoo no ha dado los dividendos ({type(e).__name__}): se quedan los de la última vez.")
        return divs, spl, previo.get("dividendos_de")
    if not datos:
        print("Yahoo no ha dado los dividendos de ninguna empresa: se quedan los de la última vez.")
        return divs, spl, previo.get("dividendos_de")
    for t, d in datos.items():
        if t not in tickers:
            continue
        s_spl = d.get("splits")
        s_spl = s_spl if s_spl is not None else pd.Series(dtype=float)
        nuevos_spl = {_fecha_txt(i): round(float(x), 6) for i, x in s_spl.items() if x and float(x) > 0 and float(x) != 1}
        viejos_spl = {f: x for f, x in (spl.get(t) or []) if f < desde_txt}
        todos_spl = {**viejos_spl, **nuevos_spl}
        # Los splits guardados de antes de la ventana también rebajan los dividendos de Yahoo: van todos.
        serie_spl = pd.Series({pd.Timestamp(f): x for f, x in todos_spl.items()}, dtype=float)
        fx_de = {v[0]: v[2] for v in (divs.get(t) or []) if len(v) > 2 and v[2]}   # el cambio del día en que se vio
        nuevos = {}
        ultimo = None
        for i, x in (d.get("div") if d.get("div") is not None else pd.Series(dtype=float)).sort_index().items():
            x = float(x)
            if not (x > 0):
                continue
            if ultimo is not None and (i - ultimo[0]).days < 10 and abs(x - ultimo[1]) <= 0.01 * ultimo[1]:
                continue                                   # el mismo pago repetido (fallo típico de Yahoo)
            ultimo = (i, x)
            f = _fecha_txt(i)
            real = x * factor_splits(serie_spl, i)
            nuevos[f] = [f, round(real, 6), fx_de.get(f) or (round(fx, 4) if fx else None)]
        viejos = {v[0]: v for v in (divs.get(t) or []) if v and v[0] < desde_txt}
        todos = sorted({**viejos, **nuevos}.values(), key=lambda v: v[0])
        if todos:
            divs[t] = [v if v[2] else v[:2] for v in todos]
        if todos_spl:
            spl[t] = sorted([[f, x] for f, x in todos_spl.items()])
    print(f"Dividendos de Yahoo: {len(datos)} de {len(tickers)} empresas con datos, {len(divs)} pagan dividendo.")
    return divs, spl, hoy


def escribir_precios(sal: Path, ahora: datetime, fh, vivos: dict[str, float], fx: float | None) -> dict:
    """docs/compra/precios.json: precio de ahora de todas las empresas de las listas, más el S&P 500 (SPY), el
    cambio euro/dólar, su mínimo y máximo del año y sus dividendos por acción (estos dos, una vez al día). Solo
    datos públicos. Reutiliza los precios ya pedidos para la lista del mes."""
    previo = {}
    try:
        previo = json.loads((sal / "precios.json").read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        previo = {}
    tickers = tickers_de_listas(sal)
    faltan = [t for t in tickers if t not in vivos]
    nuevos = {**vivos, **precios_vivos(fh, faltan + ["SPY"])}
    antes = previo.get("precios") or {}
    precios = {}
    for t in tickers:
        p = nuevos.get(t)
        if p and antes.get(t):
            p = precio_fiable(p, float(antes[t]))
        if p or antes.get(t):
            precios[t] = round(float(p or antes[t]), 4)
    rangos, rangos_de = rangos_52s(fh, tickers, previo, ahora)
    for t, p in precios.items():                     # el precio de ahora puede ser un mínimo o un máximo nuevo
        if t in rangos:
            lo, hi = rangos[t]
            rangos[t] = [round(min(lo, p), 4), round(max(hi, p), 4)]
    try:
        dividendos, splits, dividendos_de = dividendos_pagados(tickers, previo, ahora, fx or previo.get("eurusd"))
    except Exception as e:  # noqa: BLE001
        print(f"Sin dividendos nuevos ({type(e).__name__}: {e}): se quedan los de la última vez.")
        dividendos, splits, dividendos_de = previo.get("dividendos") or {}, previo.get("splits") or {}, previo.get("dividendos_de")
    doc = {"actualizado": ahora.isoformat(timespec="seconds"), "precios_de": f"{ahora:%Y-%m-%d %H:%M} UTC",
           "eurusd": fx or previo.get("eurusd"), "spy": round(nuevos["SPY"], 4) if nuevos.get("SPY") else previo.get("spy"),
           "precios": precios, "rangos": rangos, "rangos_de": rangos_de,
           "dividendos": dividendos, "splits": splits, "dividendos_de": dividendos_de}
    (sal / "precios.json").write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"Precios al día de {len([t for t in tickers if t in nuevos])} de {len(tickers)} empresas de las listas"
          f"{' y del S&P 500' if nuevos.get('SPY') else ''}.")
    return doc


def salida(clave: str, valor: str) -> None:
    """Deja un dato para los pasos siguientes del workflow (el del aviso al móvil)."""
    ruta = os.getenv("GITHUB_OUTPUT")
    if ruta:
        with open(ruta, "a", encoding="utf-8") as f:
            f.write(f"{clave}={valor}\n")


def refrescar_publicada(archivo: Path, sal: Path, ahora: datetime, en_vivo: bool, fx_fijo: float | None = None,
                        fh=None) -> int:
    """Precios al día de la lista ya publicada de este mes. Solo con la bolsa abierta y si llega algún precio;
    si no, no se toca nada (y no hay commit)."""
    if not en_vivo:
        print(f"La lista de {archivo.stem[6:]} ya está publicada (sin --precios-vivos no se actualizan precios).")
        return 0
    if fh is None:
        from providers import FinnhubProvider
        fh = FinnhubProvider()
    if not mercado_abierto(fh, ahora):
        print("La bolsa de EE. UU. está cerrada: los precios de la lista se quedan como están.")
        return 0
    lista = json.loads(archivo.read_text(encoding="utf-8"))
    tickers = sorted({str(o.get("empresa") or "").upper() for s in (lista.get("secciones") or {}).values()
                      for o in s.get("ordenes") or []} - {""})
    vivos = precios_vivos(fh, tickers)
    if not vivos:
        print("Finnhub no ha dado ningún precio: la lista se queda como está.")
        return 0
    try:
        fx = fx_fijo or eurusd()
    except Exception as e:  # noqa: BLE001
        print(f"Sin cambio euro/dólar nuevo ({e}): se deja el de la lista.")
        fx = None
    nueva, n = refrescar(lista, vivos, fx, f"{ahora:%Y-%m-%d %H:%M} UTC ({len(vivos)} de {len(tickers)} en vivo)", ahora)
    texto = json.dumps(nueva, ensure_ascii=False, indent=1)
    archivo.write_text(texto, encoding="utf-8")
    (sal / "lista.json").write_text(texto, encoding="utf-8")
    try:
        escribir_precios(sal, ahora, fh, vivos, fx)
    except Exception as e:  # noqa: BLE001
        print(f"No se pudieron poner al día los precios de la cartera ({e}): la lista sí está al día.")
    salida("refrescada", nueva.get("mes") or "")
    print(f"Precios de la lista de {nueva.get('mes')} al día: {n} de {len(tickers)} en vivo · 1 € = {nueva['eurusd']:.4f} $")
    return 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--informe", help="informe en JSON (si no, el último de Supabase)")
    ap.add_argument("--salida", required=True, help="carpeta docs/compra")
    ap.add_argument("--eurusd", type=float, help="solo pruebas: cambio fijo")
    ap.add_argument("--precios-vivos", action="store_true",
                    help="precios de este momento (Finnhub) y solo con la bolsa de EE. UU. abierta")
    ap.add_argument("--forzar", action="store_true",
                    help="solo pruebas: genera ya una lista de PRUEBA (nunca se compra con dinero real)")
    a = ap.parse_args(argv)
    ahora = datetime.now(timezone.utc)
    sal = Path(a.salida)
    # La lista de este mes ya está: se le ponen los precios de ahora (mismas empresas). Cada hora con la bolsa abierta.
    ya = sal / f"lista-{ahora:%Y-%m}.json"
    if not a.forzar and ya.exists():
        return refrescar_publicada(ya, sal, ahora, a.precios_vivos, a.eurusd)
    inf = json.loads(Path(a.informe).read_text(encoding="utf-8")) if a.informe else informe_de_supabase()
    mes = (inf or {}).get("mes")
    if not mes:
        print("No hay informe (o no trae «mes»): no se escribe la lista de la compra.")
        if not a.forzar and toca_avisar_sin_lista(ahora):
            salida("sin_lista", f"{ahora:%Y-%m}")
        return 1
    archivo = sal / f"lista-{mes}.json"
    if not a.forzar:
        if archivo.exists():
            print(f"La lista real de {mes} ya está publicada: no se toca (el iPhone ya puede haber comprado).")
            return 0
        if mes != f"{ahora:%Y-%m}":
            print(f"El último informe es de {mes}, no de este mes: no se publica lista (no se compra nada).")
            if toca_avisar_sin_lista(ahora):
                salida("sin_lista", f"{ahora:%Y-%m}")
            return 0
    vivos, precios_de = {}, None
    if a.precios_vivos:
        from providers import FinnhubProvider
        fh = FinnhubProvider()
        if not a.forzar and not mercado_abierto(fh):
            print("La bolsa de EE. UU. está cerrada ahora (fin de semana o festivo): se intenta el próximo día.")
            return 0
        tickers = sorted({str(c.get("ticker") or "").upper() for s in secciones_de(inf).values() for c in s["cands"]} - {""})
        vivos = precios_vivos(fh, tickers)
        precios_de = f"{ahora:%Y-%m-%d %H:%M} UTC ({len(vivos)} de {len(tickers)} en vivo)"
        print(f"Precios en vivo: {len(vivos)} de {len(tickers)}")
    fx = a.eurusd or eurusd()
    doc = lista_mes(inf, fx, no_disponibles(), vivos, precios_de, prueba=a.forzar)
    sal.mkdir(parents=True, exist_ok=True)
    texto = json.dumps(doc, ensure_ascii=False, indent=1)
    if a.forzar:
        (sal / "lista-prueba.json").write_text(texto, encoding="utf-8")
        if not (sal / "lista.json").exists():
            (sal / "lista.json").write_text(json.dumps(LISTA_VACIA, ensure_ascii=False), encoding="utf-8")
    else:
        archivo.write_text(texto, encoding="utf-8")
        (sal / "lista.json").write_text(texto, encoding="utf-8")
    salida("prueba" if a.forzar else "publicada", mes)
    print(f"Lista de la compra {mes}{' (PRUEBA: solo para la cuenta Practice)' if a.forzar else ''} · 1 € = {fx:.4f} $")
    for k, s in doc["secciones"].items():
        extra = " (en pausa)" if s["pausada"] else ""
        if s["quitadas_no_en_trading212"]:
            extra += f" (quitadas, no están en Trading 212: {', '.join(s['quitadas_no_en_trading212'])})"
        print(f"  {k}: {len(s['ordenes'])} empresas{extra}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
