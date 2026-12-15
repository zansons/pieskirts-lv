#!/usr/bin/env python3
"""Fail if client facing files contain an em dash or en dash (house style: none in Latvian copy)."""
import pathlib, sys
ROOT = pathlib.Path(__file__).resolve().parent.parent
# index.html is not listed: its approved price ranges (e.g. 490–990) predate this rule; new portal text there is checked in review.
FILES = ["form.js", "portals/index.html", "portals/portal.js", "supabase/templates/login_code.html",
         "supabase/functions/_shared/templates.ts", "supabase/functions/_shared/rules/pieskirts.json",
         "supabase/migrations/20261216000300_brand_pieskirts.sql", "PORTAL.md"]
bad = []
for f in FILES:
    for n, line in enumerate((ROOT / f).read_text(encoding="utf-8").splitlines(), 1):
        if "\u2014" in line or "\u2013" in line:
            bad.append(f"{f}:{n}: {line.strip()[:120]}")
print("\n".join(bad) if bad else "no em/en dashes in client facing files")
sys.exit(1 if bad else 0)
