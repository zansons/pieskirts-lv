#!/usr/bin/env python3
"""portal_cli.py: one-command portal actions for the Pieskirts and Iesniegts bots (JSON out).

  portal_cli.py --brand pieskirts health
  portal_cli.py --brand pieskirts events [--after N]
  portal_cli.py --brand pieskirts intakes [--status acked]          | intake <intake_id>
  portal_cli.py --brand pieskirts cases                             | case <case_id>
  portal_cli.py --brand pieskirts promote <intake_id> --programme liaa_voucher --title "LIAA inovāciju vaučers" --template liaa_voucher [--folder DIR]
  portal_cli.py --brand pieskirts new-case --email x@y.lv --client-name "SIA X" [--reg-no 40000000000] --programme ... --title ... [--template ...] [--folder DIR]
  portal_cli.py --brand pieskirts add-contact <client_id> --email x@y.lv [--name "..."]
  portal_cli.py --brand pieskirts stage <case_id> <stage> [--note "..."] [--notify]
  portal_cli.py --brand pieskirts req set <req_id> accepted|rejected|not_needed|missing [--reason "..."] [--due YYYY-MM-DD]
  portal_cli.py --brand pieskirts req add <case_id> --code c --label "..." [--help "..."] [--kind text] [--optional]
  portal_cli.py --brand pieskirts req template <case_id> <template_code>
  portal_cli.py --brand pieskirts deadline add <case_id> YYYY-MM-DD "label" [--kind client|us|authority]
  portal_cli.py --brand pieskirts publish <case_id> <file> [--name "..."] [--requirement <req_id>]
  portal_cli.py --brand pieskirts remind <case_id>
  portal_cli.py --brand pieskirts close <case_id> [--months 12] [--liaa-decision YYYY-MM-DD]
  portal_cli.py --brand pieskirts funding <case_id> YYYY-MM-DD       (LIAA decision date: keeps the documents 10 years from it)
  portal_cli.py --brand pieskirts ai <case_id> allow|deny            (only with the client's written consent; default deny)
  portal_cli.py --brand pieskirts export-case <case_id> --out DIR
  portal_cli.py --brand pieskirts delete-case <case_id> --yes
  portal_cli.py --brand pieskirts map <case_id> <folder> [--title "..."]
  portal_cli.py --brand pieskirts suppress <email> [--reason optout]

Client-visible text (--note, --reason, --label, --title) must be Latvian, fact checked, with no em or en dashes.
"""
import argparse, hashlib, json, mimetypes, os, shutil, sys, zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from portal_api import Api, ApiError, BRANDS, STATE_DIR, atomic_write_json, check_client_text, load_json  # noqa: E402


def out(x):
    print(json.dumps(x, ensure_ascii=False, indent=2, default=str))


def set_map(case_id, folder=None, title=None, ai=None):
    p = STATE_DIR / "case_map.json"
    m = load_json(p, {})
    e = m.setdefault(case_id, {})
    if folder:
        e["folder"] = str(Path(folder).resolve())
    if title:
        e["title"] = title
    if ai is not None:
        e["ai"] = bool(ai)
    atomic_write_json(p, m)
    return e


def local_files(brand, case_id):
    idx = load_json(STATE_DIR / f"{brand}_files.json", {})
    return {d: v for d, v in idx.items() if v.get("case_id") == case_id}


def main(argv=None):
    ap = argparse.ArgumentParser(description="Client portal CLI for the bots")
    ap.add_argument("--brand", required=True, choices=sorted(BRANDS))
    sp = ap.add_subparsers(dest="cmd", required=True)
    sp.add_parser("health")
    e = sp.add_parser("events"); e.add_argument("--after", type=int, default=0); e.add_argument("--limit", type=int, default=100)
    i = sp.add_parser("intakes"); i.add_argument("--status", default="acked")
    i = sp.add_parser("intake"); i.add_argument("intake_id")
    sp.add_parser("cases")
    c = sp.add_parser("case"); c.add_argument("case_id")
    for name in ("promote", "new-case"):
        p = sp.add_parser(name)
        if name == "promote":
            p.add_argument("intake_id"); p.add_argument("--email")
        else:
            p.add_argument("--email", required=True); p.add_argument("--client-name", required=True)
        p.add_argument("--reg-no"); p.add_argument("--name")
        p.add_argument("--programme", required=True); p.add_argument("--title", required=True)
        p.add_argument("--template"); p.add_argument("--stage", default="pieteikums"); p.add_argument("--folder")
    p = sp.add_parser("add-contact"); p.add_argument("client_id"); p.add_argument("--email", required=True); p.add_argument("--name")
    p = sp.add_parser("stage"); p.add_argument("case_id"); p.add_argument("stage"); p.add_argument("--note"); p.add_argument("--notify", action="store_true")
    r = sp.add_parser("req"); rs = r.add_subparsers(dest="sub", required=True)
    x = rs.add_parser("set"); x.add_argument("req_id"); x.add_argument("status", choices=["accepted", "rejected", "not_needed", "missing", "uploaded"]); x.add_argument("--reason"); x.add_argument("--due")
    x = rs.add_parser("add"); x.add_argument("case_id"); x.add_argument("--code", required=True); x.add_argument("--label", required=True)
    x.add_argument("--help-text", "--help-lv", dest="help_text"); x.add_argument("--kind", choices=["file", "text"], default="file"); x.add_argument("--optional", action="store_true"); x.add_argument("--sort", type=int, default=100); x.add_argument("--due")
    x = rs.add_parser("template"); x.add_argument("case_id"); x.add_argument("template")
    d = sp.add_parser("deadline"); ds = d.add_subparsers(dest="sub", required=True)
    x = ds.add_parser("add"); x.add_argument("case_id"); x.add_argument("date"); x.add_argument("label"); x.add_argument("--kind", default="client", choices=["client", "us", "authority"])
    x = ds.add_parser("replace"); x.add_argument("case_id"); x.add_argument("json_file", help='[{"due_date": "...", "label_lv": "...", "kind": "client"}]')
    p = sp.add_parser("publish"); p.add_argument("case_id"); p.add_argument("file"); p.add_argument("--name"); p.add_argument("--requirement")
    p = sp.add_parser("remind"); p.add_argument("case_id")
    p = sp.add_parser("close"); p.add_argument("case_id"); p.add_argument("--months", type=int, default=12); p.add_argument("--liaa-decision")
    p = sp.add_parser("funding"); p.add_argument("case_id"); p.add_argument("decision_date")
    p = sp.add_parser("ai"); p.add_argument("case_id"); p.add_argument("mode", choices=["allow", "deny"])
    p = sp.add_parser("export-case"); p.add_argument("case_id"); p.add_argument("--out", required=True)
    p = sp.add_parser("delete-case"); p.add_argument("case_id"); p.add_argument("--yes", action="store_true")
    p = sp.add_parser("map"); p.add_argument("case_id"); p.add_argument("folder"); p.add_argument("--title")
    p = sp.add_parser("suppress"); p.add_argument("email"); p.add_argument("--reason", default="optout")
    a = ap.parse_args(argv)
    api = Api(a.brand)

    if a.cmd == "health":
        return out(api.call("GET", "/health"))
    if a.cmd == "events":
        return out(api.call("GET", "/events", params={"after": a.after, "limit": a.limit}))
    if a.cmd == "intakes":
        return out(api.call("GET", "/intakes", params={"status": a.status}))
    if a.cmd == "intake":
        return out(api.call("GET", f"/intakes/{a.intake_id}"))
    if a.cmd == "cases":
        return out(api.call("GET", "/cases"))
    if a.cmd == "case":
        return out(api.call("GET", f"/cases/{a.case_id}"))
    if a.cmd in ("promote", "new-case"):
        title = check_client_text(a.title, "--title")
        body = {"email": a.email, "full_name": a.name, "reg_no": a.reg_no, "programme": a.programme, "title": title,
                "template": a.template, "stage": a.stage}
        if a.cmd == "new-case":
            body["client_name"] = a.client_name
            res = api.call("POST", "/cases", body)
        else:
            res = api.call("POST", f"/intakes/{a.intake_id}/promote", body)
        res["case_map"] = set_map(res["case_id"], a.folder, title)
        return out(res)
    if a.cmd == "add-contact":
        return out(api.call("POST", "/contacts", {"client_id": a.client_id, "email": a.email, "full_name": a.name}))
    if a.cmd == "stage":
        body = {"stage": a.stage, "notify": bool(a.notify)}
        if a.note is not None:
            body["stage_note_lv"] = check_client_text(a.note, "--note")
        return out(api.call("PATCH", f"/cases/{a.case_id}", body))
    if a.cmd == "req" and a.sub == "set":
        body = {"status": a.status}
        if a.reason is not None:
            body["reject_reason_lv"] = check_client_text(a.reason, "--reason")
        if a.due:
            body["due_date"] = a.due
        return out(api.call("PATCH", f"/requirements/{a.req_id}", body))
    if a.cmd == "req" and a.sub == "add":
        item = {"code": a.code, "label_lv": check_client_text(a.label, "--label"), "help_lv": check_client_text(a.help_text, "--help-text"),
                "kind": a.kind, "required": not a.optional, "sort": a.sort, "due_date": a.due}
        return out(api.call("PUT", f"/cases/{a.case_id}/requirements", {"items": [item]}))
    if a.cmd == "req" and a.sub == "template":
        return out(api.call("PUT", f"/cases/{a.case_id}/requirements", {"template": a.template}))
    if a.cmd == "deadline" and a.sub == "add":
        return out(api.call("PUT", f"/cases/{a.case_id}/deadlines", {"items": [{"due_date": a.date, "label_lv": check_client_text(a.label, "label"), "kind": a.kind}]}))
    if a.cmd == "deadline" and a.sub == "replace":
        items = json.loads(Path(a.json_file).read_text())
        for it in items:
            check_client_text(it.get("label_lv"), "label_lv")
        return out(api.call("PUT", f"/cases/{a.case_id}/deadlines", {"replace": True, "items": items}))
    if a.cmd == "publish":
        f = Path(a.file)
        data = f.read_bytes()
        if len(data) > 25 * 1024 * 1024:
            raise SystemExit("max 25 MB")
        name = a.name or f.name
        mime = mimetypes.guess_type(name)[0] or "application/octet-stream"
        res = api.call("POST", f"/cases/{a.case_id}/documents", {"name": name, "requirement_id": a.requirement, "mime": mime,
                                                                  "size": len(data), "sha256": hashlib.sha256(data).hexdigest()})
        api.put_file(res["signed_url"], f, mime)
        return out(api.call("POST", f"/documents/{res['document_id']}/confirm", {}))
    if a.cmd == "remind":
        return out(api.call("POST", f"/cases/{a.case_id}/notify", {"template": "trukst_dokumenti"}))
    if a.cmd == "close":
        body = {"months": a.months}
        if a.liaa_decision:
            body["liaa_decision_date"] = a.liaa_decision
        return out(api.call("POST", f"/cases/{a.case_id}/close", body))
    if a.cmd == "funding":
        return out(api.call("PATCH", f"/cases/{a.case_id}", {"liaa_decision_date": a.decision_date}))
    if a.cmd == "ai":
        allowed = a.mode == "allow"
        res = api.call("PATCH", f"/cases/{a.case_id}", {"ai_processing_allowed": allowed})
        res["case_map"] = set_map(a.case_id, ai=allowed)
        return out(res)
    if a.cmd == "export-case":
        res = api.call("GET", f"/cases/{a.case_id}/export")
        outdir = Path(a.out)
        outdir.mkdir(parents=True, exist_ok=True)
        zpath = outdir / f"portal_export_{a.case_id}.zip"
        names = {d["id"]: d["original_name"] for d in res["case"]["documents"]}
        with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("dati.json", json.dumps({"case": res["case"], "events": res["events"]}, ensure_ascii=False, indent=2, default=str))
            for doc_id, url in res["download_urls"].items():
                tmp = outdir / (".dl-" + doc_id)
                api.download(url, tmp)
                z.write(tmp, "dokumenti/" + doc_id[:8] + "__" + names.get(doc_id, "fails"))
                tmp.unlink()
        os.chmod(zpath, 0o600)
        return out({"zip": str(zpath), "documents": len(res["download_urls"])})
    if a.cmd == "delete-case":
        if not a.yes:
            raise SystemExit("delete-case removes all portal data and files of the case; add --yes")
        res = api.call("DELETE", f"/cases/{a.case_id}")
        removed = []
        for doc_id, v in local_files(a.brand, a.case_id).items():
            pth = Path(v["path"])
            if pth.exists():
                pth.unlink()
                removed.append(str(pth))
        idx_path = STATE_DIR / f"{a.brand}_files.json"
        idx = load_json(idx_path, {})
        atomic_write_json(idx_path, {k: v for k, v in idx.items() if v.get("case_id") != a.case_id})
        inbox = STATE_DIR.parent / "inbox" / a.brand / a.case_id
        if inbox.exists():
            shutil.rmtree(inbox)
            removed.append(str(inbox))
        m = load_json(STATE_DIR / "case_map.json", {})
        m.pop(a.case_id, None)
        atomic_write_json(STATE_DIR / "case_map.json", m)
        res["local_removed"] = removed
        return out(res)
    if a.cmd == "map":
        return out(set_map(a.case_id, a.folder, check_client_text(a.title, "--title") if a.title else None))
    if a.cmd == "suppress":
        return out(api.call("POST", "/suppressions", {"email": a.email, "reason": a.reason}))


if __name__ == "__main__":
    try:
        main()
    except ApiError as e:
        print(json.dumps({"ok": False, "error": e.code, "status": e.status}), file=sys.stderr)
        sys.exit(2)
