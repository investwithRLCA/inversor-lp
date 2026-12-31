-- =========================================================================
-- MIGRACIÓN 011 — Cerrar permisos sobrantes y versión nueva de la API de GitHub
--
-- 1) Las 4 funciones de la caché solo las usa el backend (con la clave de servicio, «service_role»). Hasta ahora
--    se podían llamar con la clave pública de la web (fallaban por falta de permiso sobre las tablas, pero no hay
--    por qué dejarlas abiertas). Además se les fija el search_path (aviso del asesor de seguridad de Supabase).
-- 2) vigia_privado.lanzar() pasa a la versión 2026-03-10 de la API de GitHub (la 2022-11-28 deja de funcionar en
--    marzo de 2028). Con ella, lanzar un workflow responde 200 con los datos de la ejecución (antes, 204 vacío).
--
-- Aplicada el 31-dic-2026. Idempotente.
-- =========================================================================

revoke execute on function public.invalidar_macro(text, text) from public, anon, authenticated;
revoke execute on function public.limpiar_caches() from public, anon, authenticated;
revoke execute on function public.macro_vigente(text, text, text) from public, anon, authenticated;
revoke execute on function public.necesita_analisis(text, text, text, text) from public, anon, authenticated;
grant execute on function public.invalidar_macro(text, text) to service_role;
grant execute on function public.limpiar_caches() to service_role;
grant execute on function public.macro_vigente(text, text, text) to service_role;
grant execute on function public.necesita_analisis(text, text, text, text) to service_role;

alter function public.invalidar_macro(text, text) set search_path = public, pg_temp;
alter function public.limpiar_caches() set search_path = public, pg_temp;
alter function public.macro_vigente(text, text, text) set search_path = public, pg_temp;
alter function public.necesita_analisis(text, text, text, text) set search_path = public, pg_temp;

create or replace function vigia_privado.lanzar(flujo text, entradas jsonb default '{}'::jsonb)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tok text;
  v_id  bigint;
begin
  select decrypted_secret into v_tok
    from vault.decrypted_secrets
   where name = 'vigia_github_token'
   limit 1;
  if v_tok is null then
    raise exception 'Falta el secreto «vigia_github_token» en Vault (Integrations → Vault)';
  end if;
  select net.http_post(
    url     := 'https://api.github.com/repos/investwithRLCA/inversor-lp/actions/workflows/' || flujo || '/dispatches',
    body    := jsonb_build_object('ref', 'main', 'inputs', entradas),
    headers := jsonb_build_object(
                 'Authorization', 'Bearer ' || v_tok,
                 'Accept', 'application/vnd.github+json',
                 'X-GitHub-Api-Version', '2026-03-10',
                 'User-Agent', 'vigia-reloj-supabase',
                 'Content-Type', 'application/json'),
    timeout_milliseconds := 20000
  ) into v_id;
  return v_id;
end;
$$;
revoke all on function vigia_privado.lanzar(text, jsonb) from public, anon, authenticated;

-- Comprobar después (200 = lanzado bien; 401/403/404 = el token no vale o le falta el permiso):
--   select id, status_code, created from net._http_response order by id desc limit 5;
