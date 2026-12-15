// CORS limited to the brand's own origins (ALLOWED_ORIGINS, comma separated; a "*" inside one entry
// matches one label, for Netlify deploy previews, e.g. https://deploy-preview-*--strong-pastelito-6cfe66.netlify.app).
import { env } from "./util.ts";

function matches(origin: string, pattern: string): boolean {
  if (!pattern.includes("*")) return origin === pattern;
  const re = new RegExp("^" + pattern.split("*").map((p) => p.replace(/[.+?^$(){}|[\]\\/]/g, "\\$&")).join("[a-z0-9-]+") + "$");
  return re.test(origin);
}

export function allowedOrigin(req: Request): string | null {
  const origin = req.headers.get("origin");
  if (!origin) return null;
  const list = env("ALLOWED_ORIGINS", "https://pieskirts.lv").split(",").map((s) => s.trim()).filter(Boolean);
  return list.some((p) => matches(origin, p)) ? origin : null;
}

export function corsHeaders(req: Request): Record<string, string> {
  const o = allowedOrigin(req);
  if (!o) return {};
  return {
    "Access-Control-Allow-Origin": o,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info",
    "Access-Control-Max-Age": "600",
    "Vary": "Origin",
  };
}
