import { supabase } from "@/integrations/supabase/client";
import type { Feature, FeatureCollection, Polygon, MultiPolygon } from "geojson";
import type { IsoMode } from "@/types/isochrones";

export interface IsochroneRequest {
  mode: IsoMode;
  lat: number;
  lng: number;
  minutes: number[];
}

/**
 * supabase-js solo da «Edge Function returned a non-2xx status code» ante un error HTTP: el motivo real viene en el
 * cuerpo de la respuesta (`error.context`). Lo extrae para mostrarlo (cuota agotada, sin permiso, ORS caído…).
 */
/** Traduce el rechazo de OpenRouteService (status + cuerpo) a algo accionable, conservando el texto original de ORS. */
function orsFailureMessage(status?: number, details?: string): string {
  let orsMsg = "";
  try {
    const d = JSON.parse(details ?? "") as { error?: { message?: string; code?: number } | string };
    orsMsg = typeof d.error === "string" ? d.error : d.error?.message ?? "";
  } catch {
    orsMsg = (details ?? "").slice(0, 200);
  }
  const hint =
    status === 401 || status === 403 ? "ORS rechazó la API key (inválida, vencida o sin permiso)"
    : status === 404 ? "ORS no encontró una vía cercana al punto (¿está lejos de una calle?)"
    : status === 400 ? "ORS rechazó los parámetros (¿minutos fuera del límite del plan?)"
    : status && status >= 500 ? "ORS no responde"
    : "ORS rechazó la consulta";
  return `${hint}${status ? ` [ORS ${status}]` : ""}${orsMsg ? `: ${orsMsg}` : ""}`;
}

export async function edgeFunctionErrorMessage(error: unknown): Promise<string> {
  const fallback = error instanceof Error ? error.message : String(error);
  const res = (error as { context?: unknown } | null)?.context;
  if (!(res instanceof Response)) return fallback;
  try {
    const body = (await res.clone().json()) as {
      error?: string; details?: string; status?: number; used?: number; limit?: number;
    };
    const code = body?.error;
    if (code === "ORS request failed") return `${orsFailureMessage(body.status, body.details)} (HTTP ${res.status})`;
    if (!code) return `${fallback} (HTTP ${res.status})`;
    const hint: Record<string, string> = {
      unauthorized: "sesión no válida, vuelve a iniciar sesión",
      forbidden: "tu usuario no tiene permiso en la sección Isócronas",
      quota_exhausted: `cuota mensual de ORS agotada${body.limit ? ` (${body.used}/${body.limit})` : ""}`,
      quota_unavailable: "no se pudo verificar la cuota de ORS (revisar la migración de api_quota y sus permisos)",
      service_unavailable: "no se pudo verificar tu sesión o permisos, reintenta",
    };
    const msg = hint[code] ?? code;
    return `${msg} (HTTP ${res.status})`;
  } catch {
    return `${fallback} (HTTP ${res.status})`;
  }
}

export async function fetchIsochrone(
  req: IsochroneRequest,
): Promise<Feature<Polygon | MultiPolygon, { value: number }>[]> {
  const { data, error } = await supabase.functions.invoke<FeatureCollection | string>(
    "isochrone",
    { body: req },
  );
  if (error) throw new Error(await edgeFunctionErrorMessage(error));
  let parsed: FeatureCollection | null = null;
  if (typeof data === "string") {
    try {
      parsed = JSON.parse(data) as FeatureCollection;
    } catch {
      parsed = null;
    }
  } else if (data && typeof data === "object") {
    parsed = data as FeatureCollection;
  }
  if (!parsed || !Array.isArray(parsed.features)) {
    console.error("Isochrone invalid payload:", data);
    throw new Error("Respuesta inválida del servicio de isócronas");
  }
  const feats = parsed.features as Feature<Polygon | MultiPolygon, { value: number }>[];
  return [...feats].sort(
    (a, b) => (b.properties?.value ?? 0) - (a.properties?.value ?? 0),
  );
}
