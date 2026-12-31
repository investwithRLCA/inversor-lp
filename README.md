# Inversor LP — análisis de acciones con horizonte 3-10 años

App personal de análisis fundamental. Embudo de 3 capas para que el 85-90 % del trabajo
lo haga código gratuito y la IA solo toque lo que merece la pena.

```
       ~3.000 tickers
            │
 CAPA 1 · DATOS ─────────── SEC EDGAR (XBRL, gratis) + Finnhub (precio)
            │               caché 90 días en Supabase
            ▼
 CAPA 2 · FILTRO ────────── vetos de solvencia/calidad + score 0-100
            │               coste: 0 tokens
            ▼  ~300 tickers
 CAPA 2b · MACRO ────────── ¿el SECTOR sobrevive 10 años y quién captura el valor?
            │               cacheado por sector: ~35 llamadas, no 300
            ▼
 CAPA 3 · IA ───────────── análisis fundamental de la empresa
            │               payload ~210 tok · Gemini (nivel gratuito)
            ▼
      combine(macro, fundamental) → veredicto final → Supabase → app
```

**LLM: Gemini, nivel gratuito.** `backend/llm_gemini.py` es el único punto que habla
con la IA; `pipeline.py` y `macro_layer.py` lo usan por debajo. Clave gratuita, sin
tarjeta, en https://aistudio.google.com/apikey. El nivel gratuito tiene límites de
peticiones por minuto y por día que Google ajusta de vez en cuando — si te sale un
error 429, espera un minuto o analiza menos empresas de golpe.

## Ficheros

| Fichero | Qué es |
|---|---|
| `prompts/system_prompt_es.md` | **El system prompt definitivo.** Rol, mandato temporal, 4 pilares, vetos, escala de veredicto, formato de salida. |
| `prompts/user_payload_format.md` | Formato compacto del bloque `<DATOS>` + presupuesto de tokens. |
| `prompts/macro_prompt_es.md` | **Prompt del estratega macro.** Cinco fuerzas estructurales, captura de valor, reloj de disrupción, escala 1-10 calibrada. |
| `backend/macro_layer.py` | Capa 2b. Caché por sector, parseo y regla `combine()` macro × fundamental. |
| `db/002_macro.sql` | Migración aditiva: `macro_analyses`, veredicto final y vistas. |
| `backend/providers.py` | Capa 1. EDGAR XBRL y Finnhub normalizados a `Fundamentals`. |
| `backend/quant_filter.py` | Capa 2. Métricas derivadas, vetos, score y generador del payload. |
| `backend/llm_gemini.py` | Único punto que llama a la IA (Gemini, nivel gratuito). |
| `backend/pipeline.py` | Orquestador con caché, llamada al LLM y parseo del informe. |
| `backend/probar_ia.py` | Prueba el embudo completo **sin base de datos**. Empieza por aquí. |
| `backend/universe.py` | Capa 0. Listado completo de tickers EDGAR (~10.000, no solo S&P 500). |
| `backend/run_universo.py` | **Barrido de descubrimiento.** Recorre el universo por lotes, cribado en paralelo. |
| `backend/refrescar.py` | **Refresco de cartera.** Re-verifica lo ya analizado, por prioridad. Ver sección de abajo. |
| `backend/vigilar.py` | Vigilancia diaria de precio (sin IA) de las empresas marcadas VIGILAR. |
| `.github/workflows/` | Los tres workflows que lo hacen correr solo: `barrido.yml`, `refresco.yml`, `vigilancia.yml`. |
| `docs/index.html` | Dashboard móvil ("Vigía"), servido por GitHub Pages, lee Supabase con la clave `anon`. |
| `QUICKSTART.md` | Guía paso a paso para ponerlo en marcha en tu ordenador. |
| `db/schema.sql` | Esquema Supabase con RLS, vistas y dedupe por `data_hash`. |

## Puesta en marcha

```bash
pip install requests supabase
export SEC_USER_AGENT="TuNombre/1.0 (tu@email.com)"   # obligatorio para la SEC
export FINNHUB_API_KEY="..."
export GEMINI_API_KEY="..."                           # gratis en aistudio.google.com/apikey
export SUPABASE_URL="..." SUPABASE_SERVICE_KEY="..."

psql "$SUPABASE_DB_URL" -f db/schema.sql

python backend/quant_filter.py MSFT KO F     # solo cribado, sin IA ni base de datos
python backend/pipeline.py MSFT              # embudo completo
python backend/macro_layer.py                # demo de la regla de combinación
```

## Automatización 24/7 (GitHub Actions)

Una vez desplegado, tres workflows independientes lo mantienen vivo sin que tengas que
tocar nada:

| Workflow | Qué hace | Cuándo |
|---|---|---|
| `barrido.yml` | **Descubrimiento.** Primero las ~2.900 empresas de índices (S&P 500/400/600, Russell 2000, Nasdaq-100; repasadas cada 45 días), luego el resto del universo EDGAR (~10.000 tickers). Lotes de 400; lo que pasa el cribado y no cabe en el cupo de IA queda en cola para la siguiente ejecución. | cada 2 horas (minuto 17) |
| `refresco.yml` | **Mantenimiento.** Vuelve a pasar por el embudo a las empresas que YA tienen un análisis guardado, empezando por COMPRA_FUERTE/COMPRA/VIGILAR y por las más antiguas. Casi siempre gratis (caché). | a diario (07:23 UTC) |
| `vigilancia.yml` | Comprueba el precio de las VIGILAR y apunta en **un** Issue que se va actualizando las que están en zona de compra. Solo avisa (comentario en el Issue y notificación ntfy en el móvil) cuando **entra** una nueva; si no queda ninguna, cierra el Issue. Antes abría un Issue nuevo en cada pasada con las mismas empresas. | cada 2 horas (minuto 41) |

**Qué limita cuántas empresas se analizan (nov-2026).** No es la velocidad ni la IA: el barrido
ya había visto el 93 % de las empresas de índices, pero solo ~1 de cada 10 pasaba el cribado de
calidad. Para ampliar: el mínimo de capitalización bajó de 1.000 a **300 M$** (`quant_filter.py`,
ruleset `quant-1.3`; no invalida análisis guardados), y las **pequeñas (300–5.000 M$) que pasan el
filtro Peter Lynch** llegan a la IA aunque no pasen el cribado de calidad (`pipeline.ENTRADA_LYNCH`;
ver más abajo por qué solo las pequeñas). `python run_universo.py --estado` (o el input
`solo_estado` del workflow) muestra cómo va: universo visto, empresas de índices pendientes y cola
de IA. Las ejecuciones programadas «en punto» se las saltaba GitHub (salía ~1 de 6): por eso van en
el minuto 17. **Ojo, aun así GitHub retrasa mucho las programadas** (medido en nov-2026: las diarias
salen 7–12 h tarde y las de «cada 2 horas» unas 3 veces al día): lo que tiene que salir sí o sí
(el informe del mes) lleva varios horarios de reserva y comprueba al empezar si ya se hizo.

**Por qué dos barridos distintos (`barrido.yml` y `refresco.yml`) en vez de uno solo.**
El descubrimiento recorre ~10.000 tickers por turnos: a una empresa ya analizada podría
no tocarle de nuevo hasta dentro de semanas, según cuántas haya por delante en la cola.
Eso vale para encontrar candidatas nuevas, pero no para mantener al día lo que ya te
interesa. `refresco.yml` es una cola aparte, mucho más corta (solo lo ya analizado) y
mucho más frecuente — así una tesis en cartera no se queda nunca "congelada" durante
semanas, y si una empresa deja de pasar el cribado cuantitativo (se ha endeudado, el
margen se ha deteriorado...) te enteras en menos de un día, no cuando le vuelva a tocar
turno en el barrido grande.

**Cómo comprobar que el aviso de `vigilancia.yml` te llega de verdad.** Pestaña
*Actions* → *Vigilancia de precio* → *Run workflow* → marca `prueba` → *Run workflow*.
Se abre un Issue de prueba al momento (sin tocar Supabase ni Finnhub), asignado a ti y
con la etiqueta `alerta-compra`. Si te llega el aviso (correo, notificación en el móvil
con la app de GitHub...), el mecanismo funciona. Si no te llega nada, revisa tu
configuración de notificaciones en https://github.com/settings/notifications — en
particular que "Issues" tenga marcado algún canal (correo y/o web/móvil) para
"Participating, @mentions" como mínimo (el Issue te menciona y te asigna, así que con
eso ya basta).

**Las claves de Gemini, de proyectos de Google Cloud DISTINTOS, no solo claves
distintas.** El límite del nivel gratuito es por *proyecto*, no por clave: si tus 3
claves salieron del mismo proyecto en Google AI Studio, en la práctica sigues teniendo
el cupo de una sola, y `GEMINI_API_KEYS` no te da ninguna velocidad extra — solo un
respaldo si una clave se queda sin cupo momentáneamente. Para que de verdad se reparta
el trabajo entre las tres, cada una tiene que venir de un proyecto distinto (en
https://aistudio.google.com/apikey, cambia de proyecto arriba antes de crear cada
clave nueva).

## Filtro por mercado en el Vigía

En la pestaña **Fichas** del Vigía (las empresas analizadas por el bot), debajo de *Todas / Comprar / Vigilar / Descartadas*, hay una
fila para filtrar por mercado: **S&P 500, Nasdaq-100, Russell 2000, S&P 400, S&P 600, bolsa
Nasdaq, bolsa NYSE** y **Fuera de índices**. Se combina con el veredicto y con la búsqueda, cada
botón muestra cuántas empresas hay, el elegido se recuerda, y cada tarjeta lleva sus etiquetas
de índice y bolsa.

- Las listas salen de `docs/mercados.json`, que el workflow `mercados.yml` actualiza **cada lunes**
  (o a mano: *Actions → Listas de mercados (filtro del Vigía) → Run workflow*). Fuentes: S&P 500
  (datasets/s-and-p-500-companies), Nasdaq-100 (Wikipedia o nasdaq.com), **Russell 2000 = posiciones
  del ETF IWM de iShares** (respaldo: VTWO de Vanguard), S&P 400 y 600 (Wikipedia), bolsa (SEC).
  Si una fuente falla, se conserva la lista anterior con su fecha.
- El log de ese workflow incluye cuántas COMPRA FUERTE / COMPRA / VIGILAR hay en cada mercado.
- **Ojo con el Russell 2000:** el cribado del bot exige más de 1.000 M$ de capitalización
  (`quant_filter.py`, `min_market_cap`), así que solo llegan a analizarse las small caps más
  grandes del índice (que va de ~150 M$ a ~5.700 M$).

## Filtro Peter Lynch

`backend/lynch.py` lleva a números las reglas de *One Up on Wall Street* (1989), con los umbrales
de dos codificaciones públicas de su método (Validea, modelo «P/E/Growth Investor»; AAII, «Lynch's
One Up on Wall Street-Inspired Screening Strategy»):

- **Categoría** por crecimiento del beneficio por acción (BPA), sin ningún año de pérdidas:
  *rápida* 20–50 %/año (más de 50 % no dura); *sólida* 10–20 % con ventas ≥ 1.000 M$; *lenta*
  < 10 % solo con ventas ≥ 1.000 M$ y dividendo ≥ 3 %. Cíclicas, *turnarounds* y *asset plays*
  necesitan juicio: no se eligen aquí.
- **PEG ≤ 1** (PER ÷ crecimiento; 0,5 = ganga). En sólidas y lentas, PER ÷ (crecimiento + dividendo).
  Una rápida ya grande, además PER ≤ 40.
- **Deuda/patrimonio ≤ 80 %**; en bancos y aseguradoras, patrimonio/activos ≥ 5 % y ROA ≥ 1 %.
- **Inventario** que no crece más que las ventas (+5 puntos como mucho).
- Puntos 0–100 para ordenar: sobre todo el PEG; luego deuda, caja neta, caja libre, recompras.
- Lo que Lynch también miraba y **no hay en datos gratuitos**: compras de directivos, % en manos
  de fondos, nº de analistas y, sobre todo, la «historia» del negocio. Eso queda para la IA y para ti.

El bot guarda la evaluación con cada cribado (`quant_screens.breakdown → lynch`). Con la
migración `db/007_lynch.sql` aplicada, el Vigía la enseña en cada ficha («✓ Pasa el filtro Lynch»
o por qué no) y añade el botón **✓ Lynch** para filtrar.

### La prueba histórica por tamaño (`prueba-lynch.yml`)

Cada fin de mes desde 2015, con las cuentas **tal como se conocían** (SEC) y ~2.900 empresas (las
de los índices de hoy), se eligen las 15 con más puntos (máx. 3 por sector) en dos grupos según su
tamaño ese día: **grandes** (> 5.000 M$, frente al S&P 500) y **pequeñas** (300–5.000 M$, frente al
Russell 2000). Misma regla fijada de antemano que los paquetes: vale solo si a 12 y 24 meses bate al
índice y a elegir sin criterio en el mismo grupo. Se probaron cinco filtros, fijados antes de ver
resultados: Lynch, Lynch + cribado de calidad, cribado de calidad (las 15 de mejor nota), calidad +
más baratas (EBIT / valor de empresa) y la «fórmula mágica» de Greenblatt (ROIC + EBIT / valor de
empresa). Si en un grupo aprueban varios, se queda el de mayor exceso frente al índice a 24 meses.

| Variante | Grupo | Exceso vs índice (12 / 24 m) | Exceso vs grupo (12 / 24 m) | Aciertan* (12 / 24 / 36 m) | Veredicto |
|---|---|---|---|---|---|
| Lynch | Pequeñas | +6,0 / +13,6 pp | +1,8 / +3,9 pp | 53 / 56 / 55 % (sin criterio 48 / 47 / 47 %) | ✅ |
| **Lynch + cribado de calidad** | **Pequeñas** | **+5,9 / +14,9 pp** | **+1,7 / +5,3 pp** | **54 / 58 / 60 %** | ✅ **activo** |
| Cribado de calidad | Pequeñas | +4,7 / +8,8 pp | +0,5 / −0,9 pp | 52 / 55 / 53 % | ❌ |
| **Cribado de calidad (15 de mejor nota)** | **Grandes** | **+2,4 / +6,3 pp** | **+3,9 / +9,8 pp** | **48 / 46 / 43 %** (sin criterio 44 / 41 / 38 %) | ✅ **activo** |
| Lynch | Grandes | −0,7 / −2,3 pp | +0,7 / +1,2 pp | 43 / 42 / 36 % | ❌ |
| Lynch + cribado de calidad | Grandes | −3,7 / −8,9 pp | −2,2 / −5,4 pp | 39 / 38 / 35 % | ❌ |
| Calidad + más baratas | Grandes | −2,3 / −5,0 pp | −0,8 / −1,4 pp | 43 / 37 / 34 % | ❌ |
| Fórmula mágica | Grandes | −1,0 / −6,4 pp | +0,4 / −2,8 pp | 43 / 37 / 33 % | ❌ |

\* % de compras que batieron a su índice en ese plazo («si eres bueno, aciertas seis de cada diez», Lynch).

- En pequeñas, «Lynch + cribado» a 3 años: el 22 % de las compras duplicó (sin criterio, 18 %) y solo
  el 2 % perdió más de la mitad (sin criterio, 10 %). Por épocas a 12 m: 2015-19 9,5 % (Russell 7,1 %,
  grupo 9,7 %), 2020-22 24,7 % (12,2 / 23,1 %), 2023+ 22,2 % (16,9 / 17,2 %).
- Entre las dos variantes que aprobaron en pequeñas se activa «Lynch + cribado»: mismos excesos,
  algo más de acierto y la mitad de desastres. Es una elección hecha viendo los resultados: el
  seguimiento en vivo dirá si se sostiene.
- En grandes, el cribado de calidad (15 de mejor nota) bate al S&P 500 con intervalos de confianza por
  encima de cero (+2,4 [+0,1, +4,9] pp a 12 m; +6,3 [+2,3, +10,2] a 24 m; +5,7 [+1,8, +8,9] a 36 m) y a
  las grandes a partes iguales. Ventaja modesta: 2015-19 empatado (12,1 % frente a 11,8 %), 2020-22
  19,5 % frente a 13,9 %, 2023+ 24,1 % frente a 21,3 %; sin AMAT, +1,8 pp a 12 m. A 3 años duplicó
  el 20 % de las compras (sin criterio, 14 %).
- Los intervalos de confianza del exceso **frente al grupo** a 12 m incluyen el cero: el filtro bate
  con claridad al Russell 2000, pero su ventaja sobre elegir sin criterio entre pequeñas de calidad
  es modesta. Faltan además las que quebraron (sesgo a favor).
- **Fallo corregido (nov-2026):** el «Close» de Yahoo viene ajustado por splits posteriores; las
  cuentas de la SEC usan las acciones de entonces. Sin corregir, una empresa que luego hizo un split
  de 10:1 parecía 10 veces más pequeña y barata (sesgo hacia las futuras ganadoras). La primera
  versión de esta prueba daba aprobado también en grandes; corregida (`pit.factor_splits`), no.

## Módulo mensual de oportunidades (experimental)

**Las dos pestañas del Vigía.** *Este mes* (la que se abre por defecto) es la de tu aportación
mensual: qué comprar en cada sección, cuánto de cada una con tu importe, tus operaciones («Mi
cartera»), el marcador frente al S&P 500 y el seguimiento. *Fichas* es la consulta: cada empresa que
el bot ha analizado con IA (veredicto, informe, rango de valor, filtro Lynch, mercado). Lo que manda
para comprar es *Este mes* (lo que aprobó la prueba histórica); las fichas sirven para entender la
empresa antes de comprarla. Los veredictos de la IA no se pueden probar en el pasado.

Complemento del bot de largo plazo, pensado para ir **mes a mes**: tú decides cuánto dinero
metes (a mano, en tu bróker) y la herramienta te dice **en qué acciones**. Es un modelo
**solo de acciones**: sin ETF de relleno; si un mes nada cumple, el dinero espera. Se organiza
**por tamaño de empresa** (no por años: todo es para largo plazo), con el filtro que aprobó la
prueba histórica en cada tamaño:

| Sección | Qué busca | Estado |
|---|---|---|
| **Pequeñas** · Peter Lynch + calidad | 300–5.000 M$ que pasan el filtro Lynch **y** el cribado de calidad del bot, con el PEG recalculado al precio del día. Hasta 15, máx. 3 por sector. Frente al Russell 2000. | **Activo, en prueba** |
| **Grandes** · calidad | > 5.000 M$ que pasan el cribado de calidad: las 15 de mejor nota, máx. 3 por sector. Frente al S&P 500. | **Activo, en prueba** |
| **Dividendos** · small caps | Small caps del Russell 2000 (posiciones de IWM; si iShares falla, S&P 600 + 400) que pagan dividendo regular **sin recortarlo** (≥ 5 años pagando), con caja que lo cubre, poca deuda y sin diluir. Hasta 8, 2 por sector; frente al Russell 2000. | **Activo.** No se ha podido probar en el pasado. |
| ~~1–3 / 3–5 / 5+ años~~ | Paquetes por horizonte (descuento, calidad a precio razonable, compounders). | Retirados |
| ~~Lynch grandes~~ | El filtro Lynch en > 5.000 M$. | Retirado (no bate al S&P 500) |

En las tres, los frenos solo quitan: la IA no la ha descartado, el precio no supera el rango de
valor de su tesis y el último trimestre no se ha hundido. Los paquetes retirados siguen codificados
(`backend/mensual/paquetes.py`, se reactivan añadiéndolos a `ACTIVOS`); las operaciones que ya
tengas anotadas con ellos se conservan, marcadas «retirado». En «Mi cartera», una compra de Pequeñas
avisa si deja de cumplir las reglas de Lynch por algo que no es el precio o si ya está cara (PEG > 1).

### La prueba histórica de los paquetes (point-in-time) y su veredicto

`prueba-paquetes.yml` reconstruye cada fin de mes desde 2015 lo que habría elegido cada paquete con
las cuentas **tal como se conocían en esa fecha** y el mismo código del bot (S&P 500 de hoy). Regla
fijada antes de ver los resultados: un paquete se mantiene solo si a 12 **y** 24 meses supera al
S&P 500 **y** al listado a partes iguales. Resultado **con el precio corregido por splits**:

| Horizonte | S&P 500 | Listado a partes iguales | Solo las que pasan el cribado |
|---|---:|---:|---:|
| 12 m | 14,9 % | 18,6 % | 16,7 % |
| 24 m | 32,0 % | 40,1 % | 36,5 % |
| 36 m | 50,1 % | 63,1 % | 59,1 % |

| Paquete | Exceso vs S&P 500 (12 / 24 / 36 m) | Exceso vs listado (12 / 24 / 36 m) | Veredicto |
|---|---|---|---|
| 1–3 años | +6,5 / +0,6 / +11,6 pp | +2,4 / **−8,4** / −3,1 pp | ❌ |
| 3–5 años | +2,0 / +5,2 / +2,2 pp | **−1,7** / **−2,9** / −10,8 pp | ❌ (antes del arreglo, aprobaba por poco) |
| 5+ años | +3,4 / +11,0 / +14,1 pp | **−0,3** / +2,9 / +1,1 pp | ❌ |

El propio cribado de calidad rindió **menos** que el listado entero (−1,8 / −3,6 / −4,0 pp), aunque
batió al S&P 500. Ojo: esta prueba mezcla todas las del cribado a partes iguales dentro del S&P 500 de
hoy; la prueba por tamaño (arriba), con las 15 de mejor nota entre todas las grandes, sí bate al S&P 500.

### Qué dijo la prueba anterior (precio, 2012-2026)

Con 504 empresas del S&P 500 (impuestos y comisiones incluidos), la regla de precio del antiguo
paquete de 1–3 años **no pasó** los criterios fijados antes de ver los resultados:

| | Rentab. anual tras impuestos |
|---|---:|
| Comprar el bajón y **vender cuando está cara** | 11,3 % |
| Aportar solo al S&P 500 | 12,7 % |
| Aportar a partes iguales a todas las empresas del universo (control de supervivencia) | 15,4 % |
| Misma estrategia eligiendo al azar (mediana) | 12,1 % |

- **Las tres reglas de venta por precio pierden** frente al S&P 500. Por eso el módulo **no manda
  vender por precio**: solo marca «muy cara» a título informativo. Se vende, si acaso, por tesis rota.
- La única variante que ganaba de largo («no vender nunca», 27,5 %) depende de **una sola empresa
  (AMD: 72 % de todas las ganancias)**. Sin ella baja a 16,0 %, prácticamente lo mismo que el control
  de supervivencia (15,4 %). Es sesgo de supervivencia, no una ventaja demostrada.
- Conclusión honesta: **no hay evidencia de que las reglas de compra batan al índice.** El módulo trae un
  **marcador** que compara tu resultado real con poner exactamente los mismos flujos de dinero en el
  S&P 500. Es el juez: dale 12-24 meses con importes que puedas permitirte, y si no gana, abandónalo.

### Cómo funciona cada mes

1. `mensual.yml` (día 1 de cada mes, o a mano) ejecuta `python -m mensual.recomendador --sin-ia`.
   Está programado seis veces el día 1 y dos el día 2 porque GitHub retrasa o se salta ejecuciones; la
   primera que entra lo hace y las demás ven en Supabase que el informe del mes ya está y no hacen nada.
   Al terminar publica la lista de la compra del mes (con los precios del informe) y te avisa en el móvil.
   Ya **no usa Gemini ni Finnhub** (la IA solo servía al paquete de 1–3 años).
2. Carga el universo desde Supabase (último cribado de cada empresa, con sus métricas y su evaluación
   Lynch) y descarga sus precios (Yahoo, gratis).
3. **Pequeñas:** rehace el PEG con el precio del día (`lynch.con_precio`), se queda con las de
   300–5.000 M$ que además pasan el cribado de calidad y ordena por puntos; máx. 15, 3 por sector.
   **Grandes:** las que pasan el cribado y valen > 5.000 M$ al precio del día, por nota; máx. 15, 3 por sector.
   **Dividendos** (`con_dividendos`, activado por defecto): módulo aparte sobre small caps (ver arriba).
4. **Frenos que solo pueden quitar o avisar, nunca añadir:** precio por encima del rango de valor de la
   tesis; chequeo del último trimestre publicado en la SEC (ingresos y margen interanuales). Las
   empresas que el bot de largo plazo ya descartó (NO_INVERTIBLE, DESCARTE) no entran.
5. **Seguimiento automático** (solo paquetes activos): calcula cuánto habrían rendido las elecciones de
   los informes anteriores (el primero de cada mes, para que no se pueda repetir hasta que salga uno
   bonito) frente al S&P 500 y frente al «resto del universo» (todas las elegibles de ese mes a partes
   iguales); Pequeñas y Dividendos, frente al Russell 2000; Grandes, frente al S&P 500.
6. Guarda el informe en Supabase (`mensual_informes`) y abre un Issue con las elegidas.
7. La pestaña **Este mes** del Vigía (la que se abre por defecto) lee ese informe: eliges paquete, escribes cuánto vas a invertir y
   reparte a partes iguales con tope por empresa (lo que no cabe NO se fuerza: se guarda para el mes
   siguiente). Las compras se etiquetan con su paquete y ves el resultado por horizonte.

> **Honestidad sobre «encontrar ganadoras».** Lo que ha aprobado la prueba histórica es Lynch +
> calidad en pequeñas y la calidad en grandes (esta, por poco), y la prueba tiene sesgo a favor
> (faltan las que quebraron). Se mantienen **en prueba**: el juez es el seguimiento en vivo (12–24 meses de cohortes mensuales) y tu marcador
> frente al S&P 500. Si no gana, el índice es la respuesta.

### Autocorrección: el sistema se ajusta solo, con reglas fijadas de antemano

El módulo mensual se corrige a sí mismo según se acumulan datos (`backend/mensual/autocorreccion.py`).
Las reglas se escribieron **antes** de ver resultados y no se tocan a la vista de ellos; cada ajuste
exige un mínimo de datos y una diferencia clara (intervalo de confianza al 90 % por *bootstrap* de
bloques de 12 meses, porque las cohortes mensuales a un año se solapan), para no dar bandazos por
una racha de dos meses:

| Mecanismo | Cuándo actúa | Qué hace | Cuándo se deshace |
|---|---|---|---|
| **1 · Revalidación histórica** | Cada mes: `prueba-lynch.yml` se lanza sola entre el 24 y el 28 (antes del informe del día 1), vuelve a bajar de la SEC las cuentas con más de 25 días y guarda su veredicto en `backend/mensual/autocorreccion.json` | Por tamaño: si el filtro en uso deja de batir al índice **y** al grupo a 12 y 24 meses, cambia al mejor de los probados que sí lo haga; si ninguno, la sección queda **en pausa**; si el en uso sigue aprobando, solo cambia si otro le saca ≥ 2 puntos a 24 meses | Al mes siguiente que algún filtro vuelva a aprobar |
| **2 · Freno por resultados reales** | Con ≥ 12 cohortes del seguimiento con más de un año | Si la sección rinde menos que su índice y todo el intervalo está por debajo de 0 → **en pausa** | Cuando el exceso medio vuelve a ser ≥ 0 |
| **3 · ¿Hacer caso a la IA?** | Con ≥ 24 cohortes con más de un año | Mide VIGILAR (y «sin IA aún») frente a las COMPRA de la misma sección; si rinden menos con claridad, **dejan de recibir dinero** (salen como «frenadas») | Cuando la diferencia vuelve a ser ≥ 0 |

Los filtros entre los que puede elegir son los de la prueba histórica: en pequeñas, Lynch + calidad o
Lynch solo; en grandes, calidad, calidad + más baratas, fórmula mágica o Lynch. Los mecanismos 2 y 3
necesitan años de historia real: hasta entonces la tarjeta **Autocorrección** de *Este mes* dice
cuánto falta (p. ej. «5 de 12»). Todo cambio queda en el historial de `autocorreccion.json` y en la
tarjeta. Las pausas y exclusiones se arrastran de un informe al siguiente (bloque `autocorreccion`
del informe guardado). Solo usa datos públicos de empresas.

**Cambios de veredicto en color.** Si una empresa pasa de VIGILAR a COMPRA (o al revés) en el último
mes, su tarjeta en *Este mes* y en *Fichas* se rellena de verde (sube) o rojo (baja) con la etiqueta
«↑ Sube: de VIGILAR a COMPRA · fecha» durante 35 días. Necesita la migración `db/008_cambios_veredicto.sql`
(añade a la vista el veredicto anterior y la fecha del cambio); sin ella todo funciona igual, sin colores.

### La web (Vigía): cuatro pestañas

Abajo, como en una app: **Este mes** (la compra del mes en tres pasos: lista publicada → «Comprar ahora» →
«Pegar compra del iPhone», con el estado de cada uno), **Empresas** (las elegidas del mes por sección, cada una se
abre para ver sus cifras; y «Todas las fichas» del bot con sus filtros), **Cartera** (valor, resultado, por sección,
frente al S&P 500, lo que hay que revisar y, plegado, el resto; todo en euros: lo puesto, al cambio euro/dólar de
cada compra —el script del iPhone lo apunta desde la v11— y lo que vale, al cambio de hoy de la lista del mes) y **Más** (preparar el iPhone, cómo funciona la compra,
seguimiento, autocorrección, reglas y ajustes). Lo detallado está siempre plegado. `#mes`, `#empresas`, `#fichas`,
`#cartera` y `#mas` abren cada pestaña (`#mensual`, el del aviso del móvil, abre «Este mes»).

### Privacidad: tu cartera nunca sale de tu móvil

Este repositorio es público, así que el informe, el Issue y los logs contienen **solo datos de
empresas**. Tus compras, importes y posiciones se guardan únicamente en el `localStorage` de tu
navegador (pestaña Cartera; «Copia de seguridad» para exportar/importar) y, las compras que hace el iPhone, también en
tu iCloud Drive (copia de Scriptable). Allí
mismo se calculan, sin enviar nada: el reparto de tu importe, el estado de cada posición (tesis
rota, peso, revisión a los 24 meses), el impuesto estimado de vender (FIFO, aproximado), el aviso de
la regla de los 2 meses y el marcador frente al S&P 500.

### Más visual, más fiable y sin cobertura (31-dic-2026)

- **Cartera en euros y al día:** lo puesto va al cambio euro/dólar de cada compra y lo que vale, a los precios de
  cada hora (con la bolsa abierta) de `docs/compra/precios.json`, que el refresco horario de «Compra del mes» escribe
  con todas las empresas que han salido en alguna lista, el S&P 500 (SPY), el cambio y, una vez al día, el mínimo y
  el máximo de 52 semanas de cada una (Finnhub). Son datos públicos: la web valora tu cartera sin que nadie sepa qué
  tienes.
- **Gráficos:** en Cartera, tu cartera frente al mismo dinero en el S&P 500 y frente a lo que has puesto (la línea de
  tu cartera se dibuja con un punto por día que abres Vigía, guardado solo en el iPhone) y una barra del reparto por
  sección. En Empresas, una barra de dónde está cada precio entre su mínimo y su máximo del año.
- **Dividendos, solos:** una vez al día, `precios.json` trae de Yahoo los dividendos por acción (día de corte, lo que
  pagó de verdad cada acción, deshaciendo los splits de después, y el cambio euro/dólar de ese día) y los splits de
  cada empresa de las listas. Vigía calcula en el iPhone los tuyos: acciones que tenías antes del día de corte × lo
  pagado − 15 % de retención de EE. UU., en euros. Cuentan en el resultado, por sección y en el marcador. Si Trading
  212 te ingresa otra cifra, se apunta a mano y sustituye a la estimada (misma empresa, de 10 días antes a 75 después
  del corte). Los splits también ajustan las acciones de tu cartera (tras un 2×1, el doble a la mitad de precio).
- **Copia de tus compras en iCloud (script v12):** cada compra con la cuenta real queda también en iCloud Drive
  (Scriptable → `vigia-compras.json`). «Copiar todas las compras para Vigía» + «Pegar compra del iPhone» recupera la
  cartera si se borra (o en un iPhone nuevo), sin repetir lo que ya está. Si abres Vigía en Safari y no desde el icono
  de la pantalla de inicio, avisa: ahí iOS puede borrar lo guardado tras 7 días sin entrar.
- **Sin cobertura y más ligera:** `docs/sw.js` guarda la página y lo último leído (se abre aunque no haya conexión).
  Las vistas públicas de Supabase se leen con su API REST directamente (fuera la librería de Supabase) y el lector de
  informes (marked) solo se descarga al abrir un «informe completo».
- **Pruebas:** `node --test tests/*.test.js` (reparto, euros, dividendos, lo que copia el iPhone) y el workflow «Pruebas», que
  además comprueba que el script del iPhone lleva el mismo reparto que la web.
- **Reloj de Supabase:** lanza también la vigilancia de precio (cada 2 h) y el refresco diario (`db/010`), y usa la
  versión 2026-03-10 de la API de GitHub (`db/011`, que además cierra 4 funciones que la clave pública podía llamar).

### ¿Está en Trading 212? (último paso del análisis mensual)

Al final del informe mensual se comprueba cada empresa elegida contra el catálogo de Trading 212
(`backend/mensual/trading212.py`, API `metadata/instruments`). Una empresa que lo cumple todo pero que
Trading 212 no tiene **no ocupa plaza** (la ocupa la siguiente mejor) y pasa a la lista «Buenas, pero no
están en Trading 212»: sale en el Issue y en «Este mes», pero no se invierte (ni a mano, ni en la tarta, ni
en la compra automática). Las que sí están llevan su ticker exacto de Trading 212. `t212_no_disponibles.txt`
bloquea además las que tú quieras, siempre.

Necesita una clave de Trading 212 con **solo** el permiso «Metadata» (lee el catálogo; no ve tu cuenta ni
puede operar), guardada en GitHub → Settings → Secrets and variables → Actions como `T212_METADATA_KEY` y
`T212_METADATA_SECRET`. Para probarla: Actions → «Comprobar Trading 212». La última lista buena se guarda en
`backend/mensual/t212_instrumentos.json` y se usa si un mes la API falla (hasta 60 días). Sin ninguna lista,
el informe lo avisa y solo se quitan las de la lista a mano.

### Compra del mes en Trading 212 (botón en Vigía + iPhone)

**Qué decides tú, en Vigía** (pestaña «Este mes», paso 2): cuánto inviertes en esta compra y, en «Cambiar cuenta o
reparto», el reparto entre secciones (%) y la cuenta (real o Practice). Pulsas **«Comprar ahora»** y Vigía abre el script del
iPhone con eso y con lo que ya tienes en cartera (`scriptable:///run?scriptName=Vigia%20Compra&accion=compra&datos=…`).
Todo eso vive solo en tu móvil: nunca pasa por GitHub ni por Supabase. La página no puede comprar sola: siempre
confirmas en el iPhone. Con la cuenta real el botón solo se activa cuando ya está la lista de este mes.

**Qué publica Vigía.** La lista de la compra del mes, `docs/compra/lista.json` (y el archivo
`lista-AAAA-MM.json`): las empresas de cada sección con su ticker de Trading 212 y su precio, el cambio euro/dólar
del BCE y el tope por empresa. Sin importes. Se quitan las de `backend/mensual/t212_no_disponibles.txt`.
- **Cuándo sale:** el día 1, en cuanto termina el informe del mes (`mensual.yml` la publica al final, con los
  precios del informe: «precios del cierre del …»). Si eso fallara, la publica `compra.yml` en su siguiente pasada.
- **Precios al día** (`compra.yml`, cada media hora de 13:07 a 21:37 UTC de lunes a viernes; GitHub se salta
  muchas, por eso hay tantas): si la bolsa de EE. UU. está abierta (lo mira con el SPY; si Finnhub no responde,
  por el horario) le pone los precios de ese momento. Las MISMAS empresas: solo cambian los precios (si uno se
  aleja más de un 35 % del anterior, se ignora: sería un dato roto) y el cambio. Compres el día que compres, el
  reparto sale con precios de esa hora. Sin aviso al móvil y sin cambiar nunca las empresas del mes. Con la bolsa
  cerrada la pasada acaba en medio minuto sin tocar nada.
- A mano, «forzar» crea una lista de PRUEBA en `docs/compra/lista-prueba.json`, aparte: solo la usa la cuenta
  Practice (la real ni la mira). `lista.json` existe siempre, aunque sea vacía.

**Reloj de Supabase** (`db/009_reloj_github.sql`): GitHub retrasa o se salta muchas ejecuciones programadas (el
27-nov no lanzó ni una de las ~18 de «Compra del mes»), así que el programador de tareas de Postgres (pg_cron) de
tu Supabase lanza los workflows con la API de GitHub a su hora: el informe el día 1 a las 00:17 UTC (con reservas
a las 06:17, 12:17 y el día 2; van con «solo_si_falta», así que si el informe ya está no se repite) y «Compra del
mes» cada hora a y 7 de 13:07 a 21:07 UTC de lunes a viernes. Usa un token de GitHub «fine-grained» solo de este
repositorio y solo con el permiso «Actions: Read and write», guardado en el Vault de Supabase con el nombre
`vigia_github_token` (nunca en el repositorio). La función que llama a GitHub está en un esquema privado que la
API de Supabase no publica. Las programaciones de GitHub siguen de reserva.

**Aviso al móvil** (`backend/mensual/avisos.py`, app gratuita ntfy): cuando la lista ya se ve en la web, te llega
«Vigía · compra de diciembre 2026»; al tocarlo se abre Vigía. También avisa si del día 3 al 10 aún no hay informe
del mes, si el informe mensual falla y cuando una vigilada entra en zona de compra. Cada aviso sale una sola vez
aunque GitHub repita el workflow (antes de mandarlo mira en ntfy si ya salió en las últimas 12 horas). El tema de
ntfy es el secreto de GitHub `NTFY_TOPIC` (sin él no se manda nada). Para comprobarlo: Actions → «Probar avisos al
móvil (ntfy)». Los avisos no llevan nada de tu cartera.

**Qué hace el iPhone** (`docs/vigia-compra.js`, en la app Scriptable): baja la lista del mes, pide a Yahoo Finance
(sin clave) los precios y el cambio euro/dólar **de ese momento** —si no contestan, usa los de la lista; un precio que
se aleje más de un 35 % del de la lista o un cambio que se mueva más de un 5 % se ignoran—, reparte tu importe
entre secciones (tus %) y empresas con la MISMA regla que «Este mes» (`planCompra`: a partes iguales, sin pasar del
tope por empresa contando lo que ya tienes; una sección en pausa no se invierte), te enseña el resumen y, si pulsas
«Comprar», lanza una orden de compra a mercado por empresa. **Solo compra: nunca vende.** Gasta el 98 % (margen
para subidas y la comisión de cambio), acciones con 3 decimales, nada por debajo de 1 €; si no hay precios de ese
momento y la lista tiene más de 3 días, lo advierte. Al terminar enseña el resultado (y el motivo de Trading 212 si alguna orden falla) y deja la
compra copiada: en Vigía, «Pegar compra del iPhone» (paso 3 de «Este mes», o en Cartera) la guarda en la cartera (sin
duplicar; las de prueba no se apuntan; acepta el texto aunque llegue partido en líneas). La clave de Trading 212 está en el llavero del iPhone: permiso «Orders: execute» y, recomendado, los de
solo lectura «Orders: read» e «History: orders». Con ellos, si Trading 212 no contesta a una orden (cobertura, móvil
bloqueado), el iPhone la busca en las órdenes pendientes y en el historial —dos veces, con 10 s entre medias— y
solo la vuelve a mandar si de verdad no está; si no se puede saber, te pregunta. Nunca la repite a ciegas. Se pide en dos
pasos (API key y luego API secret), cada uno con un botón «Pegar» que lee lo copiado, y se comprueba al momento
sin comprar nada: se manda a Trading 212 una orden vacía (sin empresa ni cantidad), que siempre rechaza; si la
rechaza por la orden (400) la clave vale, si es por la clave (401/403) avisa.
Salvaguardas: una compra por mes y cuenta (si pulsas otra vez, pregunta; la segunda lleva otro id para que
Vigía no la tome por la misma), la marca se guarda antes de enviar (si algo se corta, no repite), candado contra
dos ejecuciones a la vez, corta si Trading 212 rechaza la clave, reintenta una vez si pide esperar, no repite una
orden sin respuesta (ni un error 408/5xx de Trading 212, que también puede haberla creado: se comprueba igual), y
si se quedan **tres seguidas sin respuesta** deja de mandar (se ha caído la conexión o el iPhone ha parado
Scriptable): las que faltan quedan «no enviadas» y, al volver a pulsar «Comprar ahora», ofrece **«Comprar solo las
que faltan»** (cada una con lo que le tocaba). Si Trading 212 admite menos decimales en una acción (p. ej. BUKS, 2),
recorta la cantidad hacia abajo, reintenta y lo recuerda. Si aún te queda el antiguo atajo «Compra Vigia» con sus
automatizaciones, ya no compra: el script está en modo manual (se pueden borrar).

Por qué hay dólares: tú pagas en euros y Trading 212 convierte solo, pero su API solo admite órdenes en número
de acciones, así que el iPhone calcula cuántas son con el precio en dólares y el cambio.

`planCompra` (y `repartir`) está copiada tal cual en el script: `python -m mensual.sincronizar_script_iphone`
(desde `backend/`) la vuelve a copiar si cambia, y las pruebas comprueban que las dos copias son idénticas.

### Ficheros

| Fichero | Qué es |
|---|---|
| `backend/mensual/estrategia.py` | Las reglas (señales, candidatas, reparto, venta) como funciones puras; las usan el backtest y el recomendador. |
| `backend/mensual/backtest.py` | Motor del backtest, controles (S&P 500, supervivencia, azar), veredicto, anexo de robustez. |
| `backend/mensual/precios.py` | Descarga de precios (Yahoo Finance, gratis) y universo S&P 500 con su sector. |
| `backend/mensual/recomendador.py` | El informe mensual (universo, paquetes activos, frenos, seguimiento) y el Markdown del Issue. |
| `backend/mensual/paquetes.py` | Reglas, puntuación y textos de los paquetes; `ACTIVOS` dice cuáles se ofrecen (hoy Pequeñas · Lynch + calidad y Grandes · calidad). Funciones puras, sin red. |
| `backend/mensual/pit.py` | Cuentas de la SEC «tal como se conocían» en cada fecha (point-in-time) para probar los paquetes en el pasado. |
| `backend/mensual/prueba_calidad.py` | La prueba histórica de los paquetes y su veredicto (regla fijada de antemano). |
| `backend/mensual/dividendos.py` | Sección de small caps con dividendo constante (S&P 600 + S&P 400) y su seguimiento frente al Russell 2000. |
| `backend/mensual/seguimiento.py` | Seguimiento: cuánto habrían rendido las elecciones pasadas frente al S&P 500 y al universo. |
| `backend/mensual/salud.py` | Chequeo del último trimestre (EDGAR, gratis). |
| `backend/mensual/explicacion.py` | «¿Por qué ha caído?»: titulares + Gemini (solo lo usaba el paquete 1–3 años, hoy retirado). |
| `db/006_mensual.sql` | Tabla del informe y vista pública de solo lectura (aplicar en el SQL Editor de Supabase). |
| `docs/mensual.js`, `docs/mensual-ui.js` | Lógica pura y pantalla de la pestaña Este mes. |
| `.github/workflows/mensual.yml` | Informe mensual (día 1, con horarios de reserva) o a mano; publica la lista de la compra y avisa; si falla, aviso al móvil. |
| `.github/workflows/compra.yml` · `backend/mensual/compra_t212.py` | Lista de la compra del mes para Trading 212 (primer día de bolsa) y aviso al móvil. |
| `db/009_reloj_github.sql` | Reloj de Supabase (pg_cron): lanza a su hora el informe del día 1 y «Compra del mes» con la API de GitHub. |
| `backend/mensual/avisos.py` · `.github/workflows/avisos.yml` | Avisos al móvil con ntfy (secreto `NTFY_TOPIC`) y su prueba a mano. |
| `docs/vigia-compra.js` | Script del iPhone (Scriptable) que compra en Trading 212 al pulsar «Comprar ahora». |
| `.github/workflows/prueba-paquetes.yml` | Prueba histórica de los paquetes con cuentas de cada fecha (a mano; informe en *Summary*). |
| `backend/lynch.py` | Filtro Peter Lynch (puro, sin red): categoría, PEG, deuda, inventario, puntos; `con_precio` lo rehace con el precio de hoy. |
| `backend/mensual/prueba_lynch.py` | Prueba histórica del filtro Lynch (grandes vs S&P 500, pequeñas vs Russell 2000, % de aciertos). |
| `.github/workflows/prueba-lynch.yml` | Lanza esa prueba a mano (informe en *Summary*). |
| `db/007_lynch.sql` | Añade la evaluación Lynch a la vista pública del Vigía (aplicar en el SQL Editor de Supabase). |
| `db/008_cambios_veredicto.sql` | Añade a la vista el veredicto anterior y la fecha del cambio (colores de «sube / baja» en el Vigía). |
| `backend/mensual/autocorreccion.py` · `autocorreccion.json` | Reglas de autocorrección y último veredicto de la revalidación mensual. |
| `backend/mensual/mercados.py` | Listas de índices y bolsas para el filtro por mercado del Vigía (`docs/mercados.json`). |
| `.github/workflows/mercados.yml` | Actualiza esas listas cada lunes. |
| `.github/workflows/dividendos.yml` | Sección de dividendos suelta (a mano), con opción de depurar empresas concretas. |
| `.github/workflows/backtest-mensual.yml` | Repite la prueba histórica a mano (informe en *Summary*; zip en *Artifacts*). |

**Para activarlo:** (1) pega `db/006_mensual.sql` en Supabase → SQL Editor → Run; (2) pestaña
*Actions* → *Recomendador mensual* → *Run workflow*; (3) abre el Vigía → *Este mes*.

**Fuente de precios.** Yahoo Finance vía `yfinance`: gratis y con ~20 años de histórico, pero no es
oficial y a veces bloquea las IPs de GitHub Actions. Si pasa, no se genera informe y el log lo dice
(no sigue con datos a medias). Funcionó bien en la prueba del 2-nov-2026.

**Límites que conviene recordar.** Precios y cifras en dólares (sin cambio a euros); impuesto con tipo
único del 21 % (editable en la pestaña); la regla de los 2 meses solo avisa. Información automática,
no asesoramiento financiero ni fiscal.

## Seis decisiones de diseño que conviene entender

**1. El `data_hash` excluye el precio.** Una tesis a 10 años no cambia porque la acción
suba un 5 %: solo cambia cuando la empresa publica cuentas nuevas. Por eso el hash se
calcula sobre las métricas sin múltiplos, y un análisis vale hasta el siguiente 10-K.
Es lo que evita repetir llamadas caras.

**2. El system prompt va cacheado, el payload no.** Los ~2.100 tokens del rol son
idénticos en todas las llamadas → prompt caching. Los ~210 del bloque `<DATOS>` cambian
y se pagan enteros. De ahí el formato con `|` en lugar de tablas o JSON.

**3. El precio pesa poco en el score cuantitativo (15 %).** El filtro decide *si merece
la pena mirar la empresa*, no *si está barata*. La valoración fina la hace la IA, que
puede razonar sobre normalización de beneficios y calidad del crecimiento.

**4. Las empresas financieras se marcan, no se vetan.** Deuda/Patrimonio y ROIC no
significan lo mismo en un banco. `is_financial` desactiva esos vetos y añade un aviso
para que la IA sepa que necesita otro marco.

**5. El macro se cachea por sector, no por empresa.** IAG, Lufthansa y Air France
comparten veredicto macro. Y el macro **acota** al fundamental en vez de sumarse:
a 10 años el sector explica más dispersión de retorno que la calidad relativa de una
empresa dentro de él. Una empresa excelente en un sector en contracción acaba siendo
mediocre.

**6. Los umbrales están versionados.** `RULESET_VERSION` y `PROMPT_VERSION` se guardan
con cada resultado. Si cambias un criterio, sabes exactamente qué análisis quedaron
obsoletos sin tener que borrar la base de datos.

## Limitaciones conocidas

- La serie de ROIC usa el capital invertido actual para todos los años. Sirve para ver
  la tendencia, no como cifra histórica exacta. Si quieres precisión, extrae balance por
  año fiscal en `SecEdgarProvider._annual_series(kind="stock")` y calcúlalo año a año.
- EBITDA se aproxima como EBIT × 1,25 (no hay D&A explícita en todos los `companyfacts`).
  Para deuda neta/EBITDA fina, añade `DepreciationDepletionAndAmortization`.
- Solo cubre emisores estadounidenses (EDGAR). Para Europa harían falta datos de otra
  fuente; el resto de la arquitectura no cambia.
- Las etiquetas XBRL varían entre empresas. `CONCEPTS` prueba varias por concepto, pero
  para casos raros tendrás que añadir la etiqueta a la lista.
- **Ingresos de sectores especiales** (`providers.py`): los bancos, financieras de crédito y
  REIT hipotecarios no publican «ventas»; sus ingresos se calculan como margen de intereses +
  ingresos no financieros (o «ingresos netos de intereses», como Goldman). Eléctricas y REIT
  de alquiler usan sus etiquetas propias, solo dentro de su sector. En aseguradoras, si
  «contratos con clientes» es solo una parte, manda el total. Si una empresa dejó de usar una
  etiqueta, cada año sale de la que sí lo tenga. Las reorganizadas con CIK nuevo (XOM tras su
  traslado a Texas, NAVI, DMRC, XPRO) suman la historia del CIK anterior (`PREDECESORAS`).
  Siguen fuera, con un mensaje claro: las que no tienen ventas (biotecnológicas en fase
  clínica, mineras en desarrollo), las que aún no han presentado un 10-K (salidas a bolsa o
  escisiones recientes), las extranjeras en IFRS y unas pocas que publican sus ingresos con
  etiquetas propias de la empresa (p. ej. MTH, APA), que la API de la SEC no ofrece.
  `diag_ingresos.py` (workflow «Diagnóstico de ingresos») revisa qué etiquetas tiene cada
  empresa; el barrido tiene la opción «reintentar» para repasar ya las que fallaron.
- (Corregido) `SecEdgarProvider` creaba una instancia nueva por ticker y volvía a
  descargar el listado completo de EDGAR (varios MB) en cada una — un barrido de 100
  tickers lo descargaba 100 veces. Ahora hay una caché a nivel de proceso compartida por
  todas las instancias (ver `providers.py`), protegida con un lock porque el cribado
  ahora corre en paralelo.

## Nota

Esto es una herramienta de análisis, no asesoramiento financiero. El informe que produce
la IA es una hipótesis estructurada, no una recomendación: los supuestos de valoración
son suyos y pueden estar equivocados. Las decisiones son tuyas.
