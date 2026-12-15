-- ROLLBACK de 20261106000000_consume_api_quota_service_role.sql. Solo revoca el EXECUTE de service_role: la edge function `isochrone`
-- volverá a responder 503 quota_unavailable (falla cerrado). No toca datos.
revoke execute on function public.consume_api_quota(text, integer) from service_role;
