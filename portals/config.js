/* Klienta portāla konfigurācija (publiska, bez noslēpumiem).
 * Šeit ir ierakstīts produkcijas projekts pieskirts-portal (https://pieskirts.lv).
 * Netlify build (tools/netlify-build.sh) pārraksta šo failu no vides mainīgajiem
 * PORTAL_SUPABASE_URL un PORTAL_SUPABASE_PUBLISHABLE_KEY. Kamēr vērtības ir paraugi,
 * portāls rāda "vēl nav pieejams" un pieteikuma forma strādā kā līdz šim (Web3Forms). */
window.PORTAL_CONFIG = {
  supabaseUrl: "https://umoxykzvjxolhsfnpxrg.supabase.co",
  publishableKey: "sb_publishable_FE3vkFCBoUXKakv7gWFgLQ_SLfLQk6S",
  infoEmail: "info@pieskirts.lv"
};
