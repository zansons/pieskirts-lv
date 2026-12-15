/* Klienta portāla konfigurācija (publiska, bez noslēpumiem).
 * Netlify build (tools/netlify-build.sh) pārraksta šo failu no vides mainīgajiem
 * PORTAL_SUPABASE_URL un PORTAL_SUPABASE_PUBLISHABLE_KEY. Kamēr vērtības ir paraugi,
 * portāls rāda "vēl nav pieejams" un pieteikuma forma strādā kā līdz šim (Web3Forms). */
window.PORTAL_CONFIG = {
  supabaseUrl: "https://YOUR-PROJECT-REF.supabase.co",
  publishableKey: "sb_publishable_REPLACE_ME",
  infoEmail: "info@pieskirts.lv"
};
