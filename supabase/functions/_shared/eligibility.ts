// Deterministic provisional eligibility check (no AI). Pure function, unit tested in tests/eligibility_test.ts.
export type Condition = {
  field: string; op: "in" | "not_in"; value: string[];
  pass_text_lv: string; fail_text_lv: string; unknown_text_lv: string; fail_op?: "fail" | "warn";
};
export type Programme = {
  code: string; name_lv: string; status: "open" | "closed" | "unknown"; source_url: string;
  checked_on: string | null; conditions: Condition[]; facts_lv?: string;
};
export type Rules = {
  version: string; stale_after_days: number; service_map: Record<string, string[]>;
  no_programme_text_lv: string; step2: { field: string; label_lv: string; options: string[] }[];
  global_conditions: Condition[]; notes_lv: string[]; programmes: Programme[];
  verdicts_lv: { pass: string; unclear: string; fail: string };
  stale_text_lv: string; no_conditions_text_lv: string; disclaimer_lv: string;
};
export type ProgrammeResult = { code: string; name_lv: string; verdict: "pass" | "unclear" | "fail"; verdict_lv: string; reasons_lv: string[]; source_url: string; facts_lv?: string };
export type EligibilityResult = { rules_version: string; programmes: ProgrammeResult[]; notes_lv: string[]; disclaimer_lv: string };

const UNKNOWN = "Nezinu";

function daysBetween(fromIso: string, to: Date): number {
  const from = new Date(fromIso + "T00:00:00Z");
  return Math.floor((to.getTime() - from.getTime()) / 86400000);
}

function evalCondition(c: Condition, answers: Record<string, string>): { state: "pass" | "warn" | "fail" | "unknown"; text: string } {
  const v = answers[c.field];
  if (!v || v === UNKNOWN) return { state: "unknown", text: c.unknown_text_lv };
  const hit = c.value.includes(v);
  const ok = c.op === "in" ? hit : !hit;
  if (ok) return { state: "pass", text: c.pass_text_lv };
  return { state: c.fail_op === "warn" ? "warn" : "fail", text: c.fail_text_lv };
}

export function selectedProgrammes(rules: Rules, service: string): string[] {
  return rules.service_map[service] ?? rules.service_map[Object.keys(rules.service_map)[0]] ?? [];
}

export function evaluate(rules: Rules, service: string, answers: Record<string, string>, today = new Date()): EligibilityResult {
  const codes = selectedProgrammes(rules, service);
  const out: ProgrammeResult[] = [];
  for (const code of codes) {
    const p = rules.programmes.find((x) => x.code === code);
    if (!p || p.status === "closed") continue; // never show a closed programme
    const reasons: string[] = [];
    let anyFail = false, anyUnclear = false;
    for (const c of [...p.conditions, ...rules.global_conditions]) {
      const r = evalCondition(c, answers);
      reasons.push(r.text);
      if (r.state === "fail") anyFail = true;
      if (r.state === "warn" || r.state === "unknown") anyUnclear = true;
    }
    if (p.conditions.length === 0) { anyUnclear = true; reasons.unshift(rules.no_conditions_text_lv); }
    const stale = p.status !== "open" || !p.checked_on || daysBetween(p.checked_on, today) > rules.stale_after_days;
    let verdict: ProgrammeResult["verdict"] = anyFail ? "fail" : anyUnclear ? "unclear" : "pass";
    if (stale && verdict === "pass") verdict = "unclear";
    if (stale) reasons.push(rules.stale_text_lv);
    out.push({ code: p.code, name_lv: p.name_lv, verdict, verdict_lv: rules.verdicts_lv[verdict], reasons_lv: reasons, source_url: p.source_url, facts_lv: p.facts_lv });
  }
  const notes = codes.length === 0 ? [rules.no_programme_text_lv, ...rules.notes_lv] : [...rules.notes_lv];
  return { rules_version: rules.version, programmes: out, notes_lv: notes, disclaimer_lv: rules.disclaimer_lv };
}

// Only accept step 2 answers that are one of the listed options.
export function cleanAnswers(rules: Rules, raw: unknown): Record<string, string> {
  const res: Record<string, string> = {};
  if (!raw || typeof raw !== "object") return res;
  for (const q of rules.step2) {
    const v = (raw as Record<string, unknown>)[q.field];
    if (typeof v === "string" && q.options.includes(v)) res[q.field] = v;
  }
  return res;
}
