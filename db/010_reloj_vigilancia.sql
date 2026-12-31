-- =========================================================================
-- MIGRACIÓN 010 — El reloj de Supabase también lanza la vigilancia y el refresco
--
-- En diciembre de 2026 GitHub solo ejecutó 58 de las ~360 vigilancias de precio
-- programadas (cada 2 horas) y se saltó 3 días del refresco diario. El reloj de
-- Supabase (migración 009) lanzó a su hora las 180 compras de ese mes, así que
-- ahora lanza también estas dos. Las programaciones de GitHub siguen de reserva
-- (si coinciden dos, la segunda no hace daño: la vigilancia solo avisa de lo
-- nuevo y el refresco reutiliza la caché).
--
-- El barrido de descubrimiento NO se mueve: hace hasta 60 análisis de IA por
-- pasada y con ~1-2 al día basta (es lo que GitHub ya le da).
--
-- Usa vigia_privado.lanzar() de la migración 009 (el token de GitHub sigue solo
-- en Vault). Aplicada el 31-dic-2026. Idempotente.
-- =========================================================================

select cron.schedule('vigia-vigilancia-cada-2h', '41 */2 * * *',
  $$ select vigia_privado.lanzar('vigilancia.yml') $$);
select cron.schedule('vigia-refresco-diario', '23 7 * * *',
  $$ select vigia_privado.lanzar('refresco.yml') $$);

select jobname as tarea, schedule as cuando_utc, active as activa
  from cron.job where jobname like 'vigia-%' order by jobname;
