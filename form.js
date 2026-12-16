/* Pieteikuma forma.
 * 1) Primārais ceļš: klienta portāla backend (Supabase Edge Function submit-intake), ja /portals/config.js ir konfigurēts.
 *    Pēc tam LV lapā rāda provizorisku atbilstības rezultātu un neobligātus papildjautājumus (2. solis).
 * 2) Ja backend nav konfigurēts vai atbild ar kļūdu, taimautu vai tīkla kļūdu: tāpat kā līdz šim Web3Forms
 *    (https://api.web3forms.com/submit). Panākumu rāda tikai tad, ja Web3Forms atbild ar success: true.
 * 3) Citādi rāda kļūdu un mailto saiti uz FALLBACK_EMAIL; ievadītie dati paliek formā. */
const FALLBACK_EMAIL = "info@pieskirts.lv";
const FORM_ENDPOINT = "https://api.web3forms.com/submit";
const W3F_ACCESS_KEY = "009d43c1-ed5f-4152-947e-ed27e5c118a8";
const TIMEOUT_MS = 15000;
const PORTAL_TIMEOUT_MS = 10000;

(function () {
  const form = document.getElementById("order-form");
  if (!form) return;
  const loadedAt = Date.now();
  const status = document.getElementById("form-status");
  const resultBox = document.getElementById("intake-result");
  const submitBtn = form.querySelector('button[type="submit"]');
  const T = (k) => (form.dataset[k] || "");
  const LANGS = {
    lv: {labels: {name:"Vārds, uzvārds", company:"Uzņēmums", regno:"Reģ. nr.", email:"E-pasts", phone:"Tālrunis",
      service:"Pakalpojums", link:"Saite / apraksts", deadline:"Termiņš", message:"Ziņa"},
      consent: "Esmu iepazinies ar privātuma politiku: jā",
      fallbackPrefix: "Vai rakstiet uz "},
    en: {labels: {name:"Full name", company:"Company", regno:"Reg. no.", email:"Email", phone:"Phone",
      service:"Service", link:"Link / description", deadline:"Deadline", message:"Message"},
      consent: "I have read the privacy policy: yes",
      fallbackPrefix: "Or write to "},
    ru: {labels: {name:"Имя, фамилия", company:"Компания", regno:"Рег. номер", email:"E-mail", phone:"Телефон",
      service:"Услуга", link:"Ссылка / описание", deadline:"Срок", message:"Сообщение"},
      consent: "Я ознакомился(-ась) с политикой конфиденциальности: да",
      fallbackPrefix: "Или напишите на "}
  };
  const lang = (document.documentElement.lang || "lv").slice(0, 2).toLowerCase();
  const L = LANGS[lang] || LANGS.lv;
  const val = (fd, k) => (fd.get(k) || "").toString().trim();
  const CFG = window.PORTAL_CONFIG || {};
  const portalReady = !!(CFG.supabaseUrl && CFG.publishableKey && !/YOUR-PROJECT-REF|REPLACE_ME/.test(CFG.supabaseUrl + CFG.publishableKey));

  function buildMailto(fd) {
    let body = "";
    for (const k in L.labels) { const v = val(fd, k); if (v) body += L.labels[k] + ": " + v + "\n"; }
    body += "\n" + L.consent + "\n";
    const subj = T("subject") + " - " + (val(fd, "company") || val(fd, "name"));
    return "mailto:" + FALLBACK_EMAIL + "?subject=" + encodeURIComponent(subj) + "&body=" + encodeURIComponent(body);
  }

  function showError(fd) {
    status.className = "status err";
    status.textContent = "";
    status.appendChild(document.createTextNode(T("errMsg") + " "));
    const a = document.createElement("a");
    a.href = buildMailto(fd);
    a.textContent = L.fallbackPrefix + FALLBACK_EMAIL;
    status.appendChild(a);
  }

  async function postJson(url, payload, timeoutMs, headers) {
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const r = await fetch(url, {
        method: "POST",
        headers: Object.assign({ "Content-Type": "application/json", "Accept": "application/json" }, headers || {}),
        body: JSON.stringify(payload),
        signal: ctrl ? ctrl.signal : undefined
      });
      let data = null;
      try { data = await r.json(); } catch (_) { data = null; }
      return { ok: r.ok, status: r.status, data };
    } finally { if (timer) clearTimeout(timer); }
  }

  // Primary path. Returns: {ok:true, data} | {ok:false, fallback:boolean}
  async function sendPortal(fd) {
    if (!portalReady) return { ok: false, fallback: true };
    const payload = { action: "submit", elapsed_ms: Date.now() - loadedAt, website: val(fd, "website"),
      name: val(fd, "name"), company: val(fd, "company"), regno: val(fd, "regno"), email: val(fd, "email"), phone: val(fd, "phone"),
      service: val(fd, "service"), link: val(fd, "link"), deadline: val(fd, "deadline"), message: val(fd, "message"),
      consent: val(fd, "consent"), page_language: lang };
    try {
      const r = await postJson(CFG.supabaseUrl + "/functions/v1/submit-intake", payload, PORTAL_TIMEOUT_MS, { apikey: CFG.publishableKey });
      if (r.ok && r.data && r.data.ok === true) return { ok: true, data: r.data };
      return { ok: false, fallback: !(r.data && r.data.fallback === false) };
    } catch (_) { return { ok: false, fallback: true }; }
  }

  async function sendWeb3Forms(fd) {
    const company = val(fd, "company") || val(fd, "name");
    const payload = {
      access_key: W3F_ACCESS_KEY,
      subject: T("subject") + " - " + company,
      from_name: company || "Vietnes pieteikums",
      replyto: val(fd, "email"),
      name: val(fd, "name"), company: val(fd, "company"), regno: val(fd, "regno"),
      email: val(fd, "email"), phone: val(fd, "phone"), service: val(fd, "service"),
      link: val(fd, "link"), deadline: val(fd, "deadline"), message: val(fd, "message"),
      consent: val(fd, "consent"),
      page_language: lang
    };
    const r = await postJson(FORM_ENDPOINT, payload, TIMEOUT_MS);
    if (!r.ok || !r.data || r.data.success !== true) throw new Error("not confirmed");
  }

  // ---- provisional result and step 2 (LV page only) ----
  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; }
  function renderResult(res) {
    if (!resultBox || !res || lang !== "lv") return;
    const r = res.result;
    resultBox.textContent = "";
    resultBox.hidden = false;
    resultBox.appendChild(el("h3", null, "Provizorisks atbilstības rezultāts"));
    (r.programmes || []).forEach((p) => {
      const block = el("div", "card");
      const h = el("p"); h.appendChild(el("strong", null, p.name_lv + ": "));
      h.appendChild(el("span", "verdict " + p.verdict, p.verdict_lv)); block.appendChild(h);
      const ul = el("ul"); (p.reasons_lv || []).forEach((t) => ul.appendChild(el("li", null, t))); block.appendChild(ul);
      if (p.facts_lv) block.appendChild(el("p", "hint", p.facts_lv));
      const a = el("a", null, "Programmas avots"); a.href = p.source_url; a.rel = "noopener"; a.target = "_blank"; block.appendChild(a);
      resultBox.appendChild(block);
    });
    (r.notes_lv || []).forEach((t) => resultBox.appendChild(el("p", "hint", t)));
    resultBox.appendChild(el("p", "note", r.disclaimer_lv));
  }
  function renderStep2(res) {
    if (!resultBox || lang !== "lv" || !res.questions || !res.questions.length || !res.step2_token) return;
    const f = el("form", "order step2");
    f.appendChild(el("p", "full", "Neobligāti: atbildiet uz dažiem jautājumiem, lai rezultāts būtu precīzāks. Ja nezināt, atstājiet \"Nezinu\"."));
    res.questions.forEach((q, i) => {
      const d = el("div"); const id = "s2-" + i;
      const lab = el("label", null, q.label_lv); lab.htmlFor = id;
      const sel = el("select"); sel.id = id; sel.name = q.field;
      q.options.forEach((o) => { const op = el("option", null, o); op.value = o; if (o === "Nezinu") op.selected = true; sel.appendChild(op); });
      d.appendChild(lab); d.appendChild(sel); f.appendChild(d);
    });
    const row = el("div", "full"); const b = el("button", "btn", "Saglabāt atbildes"); b.type = "submit";
    const st = el("div", "status"); st.setAttribute("role", "status"); st.setAttribute("aria-live", "polite");
    row.appendChild(b); row.appendChild(st); f.appendChild(row);
    f.addEventListener("submit", async (e) => {
      e.preventDefault(); b.disabled = true; st.className = "status"; st.textContent = T("sendingMsg");
      const answers = {}; new FormData(f).forEach((v, k) => { answers[k] = String(v); });
      try {
        const r = await postJson(CFG.supabaseUrl + "/functions/v1/submit-intake", { action: "step2", id: res.id, token: res.step2_token, answers }, PORTAL_TIMEOUT_MS, { apikey: CFG.publishableKey });
        if (!r.ok || !r.data || !r.data.ok) throw new Error("x");
        renderResult({ result: r.data.result });
        st.className = "status ok"; st.textContent = "Paldies, atbildes saglabātas. Rezultāts atjaunināts.";
        resultBox.appendChild(st);
      } catch (_) { st.className = "status err"; st.textContent = "Neizdevās saglabāt. Atbildes varat nosūtīt arī uz " + FALLBACK_EMAIL + "."; b.disabled = false; }
    });
    resultBox.appendChild(f);
  }

  let sending = false;
  form.addEventListener("submit", async function (e) {
    e.preventDefault();
    if (sending) return;
    if (!form.checkValidity()) { form.reportValidity(); return; }
    const fd = new FormData(form);
    // Honeypots: a filled hidden field or a ticked hidden botcheck means a bot. Pretend nothing happened.
    if (val(fd, "website") !== "" || fd.get("botcheck")) return;

    sending = true;
    status.className = "status";
    status.textContent = T("sendingMsg");
    if (submitBtn) { submitBtn.disabled = true; submitBtn.setAttribute("aria-busy", "true"); }
    try {
      const p = await sendPortal(fd);
      if (p.ok) {
        form.reset();
        status.className = "status ok";
        status.textContent = T("okMsg");
        if (p.data && p.data.result) { renderResult(p.data); renderStep2(p.data); }
        return;
      }
      if (!p.fallback) { showError(fd); return; }
      await sendWeb3Forms(fd);
      form.reset();
      status.className = "status ok";
      status.textContent = T("okMsg");
    } catch (err) {
      showError(fd);
    } finally {
      sending = false;
      if (submitBtn) { submitBtn.disabled = false; submitBtn.removeAttribute("aria-busy"); }
    }
  });
})();
