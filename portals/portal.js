/* Klienta portāls v1 (teksti pārbaudīti 16.12.2026). Vanilla JS, bez iekļautiem skriptiem; lietotāja dati tikai caur textContent. */
(function () {
  "use strict";
  var CFG = window.PORTAL_CONFIG || {};
  var INFO = CFG.infoEmail || "info@pieskirts.lv";
  var BUCKET = "case-files";
  var MAX_BYTES = 25 * 1024 * 1024;
  var EXT = ["pdf", "doc", "docx", "xls", "xlsx", "csv", "jpg", "jpeg", "png", "txt", "edoc", "asice", "asics"];
  var T = {
    loginSent: "Ja šī adrese ir reģistrēta pie mums, esam nosūtījuši 6 ciparu kodu. Kods derīgs 15 minūtes.",
    badEmail: "Lūdzu, ievadiet derīgu e-pasta adresi.",
    badCode: "Kods nav derīgs vai tam beidzies termiņš. Pieprasiet jaunu kodu.",
    linkBad: "Saite nav derīga vai tai beidzies termiņš. Ievadiet e-pasta adresi, lai saņemtu jaunu kodu.",
    netErr: "Neizdevās sazināties ar portālu. Mēģiniet vēlreiz.",
    empty: "Šobrīd jums nav aktīvu pieteikumu. Ja gaidāt piekļuvi, rakstiet uz " + INFO + ".",
    badType: "Šāda veida failu nevar augšupielādēt.",
    tooBig: "Fails ir par lielu (maksimums 25 MB).",
    upFail: "Augšupielāde neizdevās. Mēģiniet vēlreiz vai nosūtiet failu uz " + INFO + ".",
    upOk: "Fails saņemts. Paldies!",
    saved: "Saglabāts. Paldies!",
    deleted: "Fails dzēsts.",
    loading: "Ielādējam…",
    sending: "Sūtām…",
    chips: { missing: "Trūkst", uploaded: "Augšupielādēts", accepted: "Pieņemts", rejected: "Jālabo", not_needed: "Nav vajadzīgs" },
    docStatus: { "new": "Jauns", seen: "Saņemts", accepted: "Pieņemts", rejected: "Jālabo" },
    kinds: { client: "Jums", us: "Mums", authority: "Iestādes termiņš" },
    reportsPrice: "Atskaites un maksājuma pieprasījumi nav iekļauti fiksētajā maksā vai veiksmes maksā: katra atskaite vai maksājuma pieprasījums maksā 100 līdz 200 EUR, cenu saskaņojam pirms darba.",
    aiNo: "Jūsu dokumentu saturu apstrādā tikai cilvēks. Mākslīgā intelekta rīkus tiem neizmantojam bez jūsu rakstiskas piekrišanas.",
    aiYes: "Ar jūsu rakstisku piekrišanu dokumentu pārbaudē izmantojam mākslīgā intelekta rīkus. Tie jūsu datus neizmanto modeļu apmācībai."
  };

  var $ = function (id) { return document.getElementById(id); };
  var msg = $("msg");
  function say(text, kind) { msg.className = "status" + (kind ? " " + kind : ""); msg.textContent = text || ""; }
  function el(tag, attrs, children) {
    var n = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      if (k === "text") n.textContent = attrs[k];
      else if (k === "class") n.className = attrs[k];
      else if (k.slice(0, 2) === "on") n.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] !== null && attrs[k] !== undefined && attrs[k] !== false) n.setAttribute(k, attrs[k] === true ? "" : attrs[k]);
    }
    (children || []).forEach(function (c) { if (c) n.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return n;
  }
  function show(id) {
    ["v-off", "v-login", "v-link", "v-list", "v-case"].forEach(function (v) { $(v).hidden = v !== id; });
  }
  var fmtDate = new Intl.DateTimeFormat("lv-LV", { timeZone: "Europe/Riga", year: "numeric", month: "2-digit", day: "2-digit" });
  function dateLv(d) { if (!d) return ""; var x = typeof d === "string" && d.length === 10 ? new Date(d + "T12:00:00Z") : new Date(d); return fmtDate.format(x); }
  function todayIso() { return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Riga" }).format(new Date()); }
  function sizeLv(b) { if (!b && b !== 0) return ""; return b > 1048576 ? (b / 1048576).toFixed(1).replace(".", ",") + " MB" : Math.max(1, Math.round(b / 1024)) + " KB"; }
  function extOf(name) { var m = /\.([A-Za-z0-9]+)$/.exec(name || ""); return m ? m[1].toLowerCase() : ""; }
  function safeName(name) {
    var base = (name || "fails").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+/, "");
    return (base || "fails").slice(-120);
  }
  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    var b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var h = Array.prototype.map.call(b, function (x) { return (x + 256).toString(16).slice(1); }).join("");
    return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
  }
  async function sha256(file) {
    var buf = await file.arrayBuffer();
    var d = await crypto.subtle.digest("SHA-256", buf);
    return Array.prototype.map.call(new Uint8Array(d), function (x) { return (x + 256).toString(16).slice(1); }).join("");
  }

  Array.prototype.forEach.call(document.querySelectorAll(".info-mail"), function (a) { a.href = "mailto:" + INFO; a.textContent = INFO; });

  var configured = CFG.supabaseUrl && CFG.publishableKey && !/YOUR-PROJECT-REF|REPLACE_ME/.test(CFG.supabaseUrl + CFG.publishableKey) && window.supabase;
  if (!configured) { show("v-off"); return; }

  var sb = window.supabase.createClient(CFG.supabaseUrl, CFG.publishableKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: "pieskirts-portal-auth" }
  });
  var state = { email: "", me: null, stages: [], seq: 0 };

  async function requestCode(email) {
    var r = await fetch(CFG.supabaseUrl + "/functions/v1/request-login", {
      method: "POST", headers: { "Content-Type": "application/json", apikey: CFG.publishableKey },
      body: JSON.stringify({ email: email })
    });
    if (!r.ok) throw new Error("http " + r.status);
  }

  $("f-email").addEventListener("submit", async function (e) {
    e.preventDefault();
    var email = $("i-email").value.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { say(T.badEmail, "err"); $("i-email").focus(); return; }
    say(T.sending);
    try { await requestCode(email); } catch (_) { say(T.netErr, "err"); return; }
    state.email = email;
    say("");
    $("code-sent").textContent = T.loginSent;
    $("f-email").hidden = true; $("f-code").hidden = false; $("i-code").focus();
  });
  $("b-restart").addEventListener("click", function () { $("f-code").hidden = true; $("f-email").hidden = false; $("i-code").value = ""; say(""); $("i-email").focus(); });
  $("f-code").addEventListener("submit", async function (e) {
    e.preventDefault();
    var code = $("i-code").value.replace(/\s+/g, "");
    if (!/^[0-9]{6}$/.test(code)) { say(T.badCode, "err"); return; }
    say(T.loading);
    var res = await sb.auth.verifyOtp({ email: state.email, token: code, type: "email" });
    if (res.error) { say(T.badCode, "err"); return; }
    say(""); await afterLogin();
  });
  $("b-link").addEventListener("click", async function () {
    var p = new URLSearchParams(location.search);
    say(T.loading);
    var res = await sb.auth.verifyOtp({ token_hash: p.get("token_hash") || "", type: "email" });
    history.replaceState(null, "", location.pathname);
    if (res.error) { say(T.linkBad, "err"); show("v-login"); return; }
    say(""); await afterLogin();
  });
  $("logout").addEventListener("click", async function () {
    await sb.auth.signOut({ scope: "global" });
    $("logout").hidden = true; location.hash = ""; say(""); show("v-login");
  });

  async function afterLogin() {
    await sb.rpc("portal_touch_login");
    if (location.hash === "#/") await route(); else location.hash = "#/"; // the hashchange listener renders
  }

  async function loadMe() {
    var c = await sb.from("contacts").select("id, client_id, email, full_name").maybeSingle();
    if (c.error || !c.data) return null;
    var cl = await sb.from("clients").select("id, name").eq("id", c.data.client_id).maybeSingle();
    var st = await sb.from("stages").select("code, label_lv, sort, side").order("sort");
    state.stages = st.data || [];
    return { contact: c.data, client: cl.data };
  }
  function stageLabel(code) { var s = state.stages.find(function (x) { return x.code === code; }); return s ? s.label_lv : code; }

  async function renderList() {
    show("v-list"); say(T.loading);
    $("who").textContent = state.me.client ? state.me.client.name : "";
    var box = $("cases"); box.textContent = "";
    var seq = ++state.seq;
    var cs = await sb.from("cases").select("id, title, stage, authority_deadline, closed_at, updated_at").order("updated_at", { ascending: false });
    if (cs.error) { say(T.netErr, "err"); return; }
    var ids = cs.data.map(function (c) { return c.id; });
    var reqs = ids.length ? await sb.from("case_requirements").select("case_id, status, required").in("case_id", ids) : { data: [] };
    var dls = ids.length ? await sb.from("case_deadlines").select("case_id, due_date, done").in("case_id", ids).eq("done", false).gte("due_date", todayIso()).order("due_date") : { data: [] };
    if (seq !== state.seq) return; // a newer render started meanwhile
    say("");
    if (!cs.data.length) { box.appendChild(el("p", { "class": "note", text: T.empty })); return; }
    cs.data.forEach(function (c) {
      var missing = (reqs.data || []).filter(function (r) { return r.case_id === c.id && r.required && (r.status === "missing" || r.status === "rejected"); }).length;
      var next = (dls.data || []).filter(function (d) { return d.case_id === c.id; })[0];
      var nextDate = next ? next.due_date : c.authority_deadline;
      box.appendChild(el("a", { "class": "card case-card", href: "#/lieta/" + c.id }, [
        el("h2", { text: c.title }),
        el("p", null, [el("span", { "class": "chip", text: stageLabel(c.stage) })]),
        nextDate ? el("p", { text: "Nākamais termiņš: " + dateLv(nextDate) }) : null,
        el("p", { text: "Trūkst dokumentu: " + missing })
      ]));
    });
  }

  async function renderCase(id, done) { // done: success message to show after the reload
    show("v-case"); say(T.loading);
    var body = $("case-body"); body.textContent = "";
    var c = await sb.from("cases").select("id, client_id, title, stage, stage_note_lv, authority_deadline, closed_at, ai_processing_allowed").eq("id", id).maybeSingle();
    if (c.error || !c.data) { say(""); $("h-case").textContent = "Pieteikums nav atrasts"; return; }
    var k = c.data;
    var r = await Promise.all([
      sb.from("case_requirements").select("id, code, label_lv, help_lv, kind, required, status, answer_text, reject_reason_lv, due_date, sort").eq("case_id", id).order("sort"),
      sb.from("case_deadlines").select("id, due_date, label_lv, kind, done").eq("case_id", id).order("due_date"),
      sb.from("documents").select("id, requirement_id, direction, original_name, size_bytes, status, created_at, uploaded_by_contact").eq("case_id", id).order("created_at", { ascending: false })
    ]);
    if (r[0].error || r[1].error || r[2].error) { say(T.netErr, "err"); return; }
    say(done || "", done ? "ok" : "");
    $("h-case").textContent = k.title;
    var reqs = r[0].data, dls = r[1].data, docs = r[2].data;

    // 1. Statuss
    body.appendChild(el("h2", { "class": "psec", text: "Statuss" }));
    var cur = state.stages.find(function (s) { return s.code === k.stage; });
    var main = state.stages.filter(function (s) { return !s.side; });
    if (cur && cur.side) body.appendChild(el("p", { "class": "side-state" }, [el("span", { "class": "chip missing", text: cur.label_lv })]));
    var ol = el("ol", { "class": "tracker", "aria-label": "Pieteikuma posmi" });
    main.forEach(function (s) {
      var cls = cur && !cur.side ? (s.sort < cur.sort ? "done" : s.sort === cur.sort ? "current" : "") : "";
      ol.appendChild(el("li", { "class": cls, "aria-current": cls === "current" ? "step" : null, text: s.label_lv }));
    });
    body.appendChild(ol);
    if (k.stage_note_lv) body.appendChild(el("p", { "class": "stage-note", text: k.stage_note_lv }));
    if (["lemums", "atskaites", "pabeigts"].indexOf(k.stage) >= 0) body.appendChild(el("p", { "class": "meta", text: T.reportsPrice }));

    // 2. Termiņi
    var items = dls.map(function (d) { return { date: d.due_date, label: d.label_lv, kind: d.kind, done: d.done }; });
    if (k.authority_deadline) items.push({ date: k.authority_deadline, label: "Iesniegšanas termiņš", kind: "authority", done: false });
    items.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    body.appendChild(el("h2", { "class": "psec", text: "Termiņi" }));
    if (!items.length) body.appendChild(el("p", { "class": "meta", text: "Termiņu pagaidām nav." }));
    else {
      var ul = el("ul", { "class": "plist" }), today = todayIso();
      items.forEach(function (d) {
        var over = !d.done && d.date < today;
        ul.appendChild(el("li", null, [
          el("strong", { "class": over ? "overdue" : null, text: dateLv(d.date) + (over ? " (nokavēts)" : "") }), " ",
          d.label, " ", el("span", { "class": "meta", text: "(" + (T.kinds[d.kind] || "") + (d.done ? ", izpildīts" : "") + ")" })
        ]));
      });
      body.appendChild(ul);
    }

    // 3. Dokumenti un informācija
    body.appendChild(el("h2", { "class": "psec", text: "Dokumenti un informācija" }));
    var rl = el("ul", { "class": "plist" });
    reqs.filter(function (q) { return q.status !== "not_needed"; }).forEach(function (q) {
      var li = el("li", null, [
        el("div", { "class": "req-head" }, [
          el("strong", { text: q.label_lv + (q.required ? "" : " (ja attiecas)") }),
          el("span", { "class": "chip " + q.status, text: T.chips[q.status] || q.status })
        ]),
        q.help_lv ? el("p", { "class": "req-help", text: q.help_lv }) : null,
        q.due_date ? el("p", { "class": "req-help", text: "Līdz " + dateLv(q.due_date) }) : null,
        q.status === "rejected" && q.reject_reason_lv ? el("p", { "class": "req-reason", text: "Jālabo: " + q.reject_reason_lv }) : null
      ]);
      if (!k.closed_at && q.status !== "accepted") li.appendChild(q.kind === "text" ? textBox(q, id) : uploadBox(k, q.id));
      if (q.kind === "text" && q.status === "accepted") li.appendChild(el("p", { "class": "req-help", text: q.answer_text || "" }));
      rl.appendChild(li);
    });
    body.appendChild(rl);
    if (!k.closed_at) {
      body.appendChild(el("p", { "class": "meta", text: "Citu dokumentu varat pievienot šeit:" }));
      body.appendChild(uploadBox(k, null));
    }

    // 4. Ko mēs jums sagatavojām
    var ours = docs.filter(function (d) { return d.direction === "to_client"; });
    body.appendChild(el("h2", { "class": "psec", text: "Ko mēs jums sagatavojām" }));
    if (!ours.length) body.appendChild(el("p", { "class": "meta", text: "Pagaidām nekā nav." }));
    else {
      var ol2 = el("ul", { "class": "plist" });
      ours.forEach(function (d) {
        ol2.appendChild(el("li", null, [
          el("strong", { text: d.original_name }), " ", el("span", { "class": "meta", text: dateLv(d.created_at) + ", " + sizeLv(d.size_bytes) }), " ",
          el("button", { "class": "linkbtn", type: "button", text: "Lejupielādēt", onclick: function () { download(d); } })
        ]));
      });
      body.appendChild(ol2);
    }

    // 5. Jūsu augšupielādētie faili
    var mine = docs.filter(function (d) { return d.direction === "from_client"; });
    body.appendChild(el("h2", { "class": "psec", text: "Jūsu augšupielādētie faili" }));
    body.appendChild(el("p", { "class": "meta", text: k.ai_processing_allowed ? T.aiYes : T.aiNo }));
    if (!mine.length) body.appendChild(el("p", { "class": "meta", text: "Vēl neesat augšupielādējuši nevienu failu." }));
    else {
      var ul3 = el("ul", { "class": "plist" });
      mine.forEach(function (d) {
        var req = reqs.find(function (q) { return q.id === d.requirement_id; });
        ul3.appendChild(el("li", null, [
          el("div", { "class": "req-head" }, [el("strong", { text: d.original_name }), el("span", { "class": "chip", text: T.docStatus[d.status] || d.status })]),
          el("p", { "class": "req-help", text: dateLv(d.created_at) + ", " + sizeLv(d.size_bytes) + (req ? ", " + req.label_lv : "") }),
          d.status === "new" && state.me && d.uploaded_by_contact === state.me.contact.id ?
            el("div", { "class": "req-actions" }, [el("button", { "class": "btn ghost", type: "button", text: "Dzēst failu", onclick: function () { delDoc(d, id); } })]) : null
        ]));
      });
      body.appendChild(ul3);
    }
  }

  function uploadBox(k, reqId) {
    var inputId = "up-" + (reqId || "other");
    var input = el("input", { type: "file", id: inputId, "class": "visually-hidden", accept: EXT.map(function (e) { return "." + e; }).join(",") });
    var label = el("label", { "for": inputId, "class": "btn filebtn", tabindex: "0", role: "button", text: "Augšupielādēt failu" });
    label.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } });
    var st = el("span", { "class": "status", role: "status", "aria-live": "polite" });
    input.addEventListener("change", async function () {
      var f = input.files && input.files[0]; if (!f) return;
      st.className = "status"; st.textContent = T.sending;
      var ok = await upload(k, reqId, f, st);
      input.value = "";
      if (ok) await renderCase(k.id, T.upOk);
    });
    return el("div", { "class": "req-actions" }, [input, label, st]);
  }

  async function upload(k, reqId, f, st) {
    var ext = extOf(f.name);
    if (EXT.indexOf(ext) < 0) { st.className = "status err"; st.textContent = T.badType; return false; }
    if (f.size > MAX_BYTES) { st.className = "status err"; st.textContent = T.tooBig; return false; }
    try {
      var hash = await sha256(f);
      var name = safeName(f.name);
      if (extOf(name) !== ext) name = name + "." + ext;
      var path = k.client_id + "/" + k.id + "/" + uuid() + "__" + name;
      var up = await sb.storage.from(BUCKET).upload(path, f, { contentType: f.type || "application/octet-stream", upsert: false });
      if (up.error) throw up.error;
      var reg = await sb.rpc("register_upload", { p_case: k.id, p_requirement: reqId, p_path: path, p_name: f.name.slice(-255), p_size: f.size, p_sha256: hash, p_mime: f.type || null });
      if (reg.error) throw reg.error;
      st.textContent = "";
      return true;
    } catch (e) {
      st.className = "status err";
      st.textContent = e && /too_large/.test(e.message || "") ? T.tooBig : e && /bad_type/.test(e.message || "") ? T.badType : T.upFail;
      return false;
    }
  }

  function textBox(q, caseId) {
    var inputId = "tx-" + q.id;
    var input = el("input", { type: "text", id: inputId, maxlength: "500", value: q.answer_text || "" });
    var st = el("span", { "class": "status", role: "status", "aria-live": "polite" });
    var form = el("form", { "class": "req-actions" }, [el("label", { "for": inputId, "class": "visually-hidden", text: q.label_lv }), input, el("button", { "class": "btn", type: "submit", text: "Saglabāt" }), st]);
    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      var v = input.value.trim(); if (!v) return;
      var res = await sb.rpc("save_answer", { p_requirement: q.id, p_text: v });
      if (res.error) { st.className = "status err"; st.textContent = T.netErr; return; }
      await renderCase(caseId, T.saved);
    });
    return form;
  }

  async function download(d) {
    var p = await sb.rpc("document_download_path", { p_document: d.id });
    if (p.error || !p.data) { say(T.netErr, "err"); return; }
    var s = await sb.storage.from(BUCKET).createSignedUrl(p.data, 300, { download: d.original_name });
    if (s.error) { say(T.netErr, "err"); return; }
    location.assign(s.data.signedUrl);
  }

  async function delDoc(d, caseId) {
    if (!window.confirm("Dzēst failu " + d.original_name + "?")) return;
    var res = await sb.rpc("delete_my_document", { p_document: d.id });
    if (res.error) { say(T.netErr, "err"); return; }
    await renderCase(caseId, T.deleted);
  }

  async function route() {
    var sess = (await sb.auth.getSession()).data.session;
    var qs = new URLSearchParams(location.search);
    if (!sess && qs.get("token_hash")) { show("v-link"); $("b-link").focus(); return; }
    if (!sess) { $("logout").hidden = true; show("v-login"); return; }
    $("logout").hidden = false;
    if (!state.me) state.me = await loadMe();
    if (!state.me) { say(T.empty, "err"); show("v-list"); return; }
    var m = /^#\/lieta\/([0-9a-f-]{36})$/.exec(location.hash);
    if (m) await renderCase(m[1]); else await renderList();
    var h = document.querySelector(".pview:not([hidden]) h1"); if (h) { h.setAttribute("tabindex", "-1"); h.focus(); }
  }
  window.addEventListener("hashchange", function () { say(""); route(); });
  route();
})();
