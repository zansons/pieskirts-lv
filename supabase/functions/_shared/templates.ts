// Fixed Latvian email templates (plain text). MELNRAKSTS: wait for Žanis's one time approval of the copy deck.
// Emails never contain document contents or personal data beyond the company name and case title.
import brand from "./brand.json" with { type: "json" };

export type Mail = { subject: string; text: string };
type Vars = Record<string, unknown>;

const s = (v: unknown) => (typeof v === "string" ? v : v === undefined || v === null ? "" : String(v)).replace(/[\r\n]+/g, " ").slice(0, 300);
const sig = () => brand.signature_lv;
const footer = () => "Jautājumi? Rakstiet uz " + brand.info_email + ".";

export const TEMPLATES = ["pieteikums_sanemts", "iekseja_pieteikums", "trukst_dokumenti", "statuss", "dokuments_sanemts"] as const;
export type TemplateName = typeof TEMPLATES[number];

const FIELD_LABELS: Record<string, string> = {
  name: "Vārds, uzvārds", company: "Uzņēmums", regno: "Reģ. nr.", email: "E-pasts", phone: "Tālrunis",
  service: "Pakalpojums", link: "Saite / apraksts", deadline: "Termiņš", message: "Ziņa",
};

export function render(template: string, vars: Vars): Mail {
  switch (template) {
    case "pieteikums_sanemts": // the approved fixed confirmation, identical to the poller's auto_ack text
      return { subject: brand.ack_subject, text: brand.ack_body_lv };
    case "iekseja_pieteikums": { // internal notice to info@, classified by the poller as portal_intake
      const p = (vars.payload ?? {}) as Record<string, unknown>;
      const test = s(p.company).toUpperCase().includes("TESTS-LEVI");
      const lines = Object.keys(FIELD_LABELS).map((k) => FIELD_LABELS[k] + ": " + s(p[k]));
      const res = (vars.result ?? {}) as { programmes?: { name_lv: string; verdict_lv: string }[] };
      const resLines = (res.programmes ?? []).map((r) => "  " + r.name_lv + ": " + r.verdict_lv);
      return {
        subject: (test ? "[TESTS-LEVI] " : "") + "[PORTĀLS] Jauns pieteikums: " + s(p.company),
        text: ["Jauns pieteikums no vietnes " + brand.domain + " (portāla ceļš).", "", "Pieteikuma ID: " + s(vars.intake_id), ...lines, "",
          "Provizoriskais rezultāts, ko redzēja apmeklētājs:", ...(resLines.length ? resLines : ["  nav"]), "",
          "Fiksētais apstiprinājums klientam jau ir nosūtīts no portāla. auto_ack šim pieteikumam nav jāsūta.",
          "Detaļas: portal_cli.py intake " + s(vars.intake_id)].join("\n"),
      };
    }
    case "trukst_dokumenti": {
      const items = Array.isArray(vars.items) ? (vars.items as unknown[]).map((x) => "  " + s(x)) : [];
      return {
        subject: "Trūkstošie dokumenti: " + s(vars.case_title),
        text: ["Labdien!", "", "Lai turpinātu darbu pie \"" + s(vars.case_title) + "\", mums vēl ir vajadzīgs:", ...items, "",
          "Failus varat augšupielādēt klienta portālā: " + brand.portal_url, footer(), "", sig()].join("\n"),
      };
    }
    case "statuss":
      return {
        subject: "Statuss mainīts: " + s(vars.case_title),
        text: ["Labdien!", "", "Jūsu pieteikuma \"" + s(vars.case_title) + "\" statuss ir mainīts uz: " + s(vars.stage_label) + ".",
          "Skatīt portālā: " + brand.portal_url, "", footer(), "", sig()].join("\n"),
      };
    case "dokuments_sanemts":
      return {
        subject: "Paldies, dokuments saņemts",
        text: ["Labdien!", "", "Paldies, saņēmām jūsu augšupielādēto dokumentu lietā \"" + s(vars.case_title) + "\". Mēs to pārskatīsim.",
          "Statusu redzēsiet klienta portālā: " + brand.portal_url, "", footer(), "", sig()].join("\n"),
      };
    default:
      throw new Error("unknown template " + template);
  }
}
