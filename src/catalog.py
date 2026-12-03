"""Snapshot of News Admin's NFL template rules, for the Review tab and its judges.

The rules live in the private scraper repo (resources/prompts/nfl_catalog.md, plus the older
code templates in app/Services/Nfl/*Template.php, listed in rotowire-news
data/templates/nfl-x-post-templates.csv). CI can't read that repo, so this script runs on
Nick's Mac after a template change and commits an ENCRYPTED snapshot (the repo is public):

  python -m src.catalog [--scraper ~/Code/rotowire/breaking-news-scraper]

Writes data/nfl/template_catalog.enc.json. The pipeline decrypts it with REVIEW_PASSWORD.
"""
from __future__ import annotations

import argparse
import csv
import json
import re
from pathlib import Path

from . import review_crypto
from .config import DATA_DIR

OUT = "template_catalog.enc.json"
SCRAPER = Path.home() / "Code/rotowire/breaking-news-scraper"
LEGACY_CSV = Path.home() / "Code/rotowire-news/data/templates/nfl-x-post-templates.csv"
LEGACY_NAMES = {"Practice report": "practice_report", "Game day": "game_day", "Transaction": "transaction"}
TYPE_RX = re.compile(r"^\* ((?:[a-z_]+/[a-z_]+)(?: / [a-z_]+/[a-z_]+)?|FREEFORM)(?: \([^)]*\))?:\s*(.*)$")


def parse(md: str) -> dict:
    lines = md.splitlines()
    out = {"version": None, "types": [], "rules": [], "precedence": []}
    m = re.match(r"catalog_version:\s*(\S+)", lines[0] if lines else "")
    out["version"] = m.group(1) if m else None
    section, block, cur = None, None, None
    for raw in lines:
        line = raw.rstrip()
        if not line.strip():
            continue
        t = TYPE_RX.match(line)
        if t:
            for name in t.group(1).split(" / "):
                cur = {"type": name.strip(), "section": section, "wording": t.group(2).strip(), "notes": []}
                out["types"].append(cur)
            block = "types"
            continue
        if line.startswith("   ") and cur is not None and block == "types":
            cur["notes"].append(line.strip().lstrip("* ").strip())
            continue
        head = line.strip()
        if head == "Writing rules":
            block, cur = "rules", None
            continue
        if head.startswith("Precedence when two types fit"):
            block, cur = "precedence", None
            continue
        if block == "rules" and (re.match(r"^\d+\.", head) or line.startswith("   ")):
            out["rules"].append(head)
            continue
        if block == "precedence" and (re.match(r"^\d+\.", head) or line.startswith("   ")):
            out["precedence"].append(head)
            continue
        # Anything else that is short and not a sentence is a section heading for the types below it.
        if not head.startswith("*") and len(head) < 70 and not head.endswith("."):
            section, block, cur = head, None, None
    return out


def prompt_version(changelog: str) -> str | None:
    m = re.search(r"`(nfl_catalog_v\d+_\d{4}_\d{2}_\d{2})`", changelog)
    return m.group(1) if m else None


def legacy(path: Path) -> list[dict]:
    if not path.exists():
        return []
    out = []
    for r in csv.DictReader(path.open()):
        name = LEGACY_NAMES.get(r["Template"])
        if name:
            out.append({"template": name, "variant": r["Variant"], "wording": r["Wording"],
                        "when": r["When it fires"], "falls_back": r.get("Falls back to the AI's own wording when", "")})
    return out


def snapshot(scraper: Path) -> dict:
    md = (scraper / "resources/prompts/nfl_catalog.md").read_text()
    cl = scraper / "resources/prompts/PROMPT_CHANGELOG.md"
    cat = parse(md)
    cat["prompt_version"] = prompt_version(cl.read_text()) if cl.exists() else None
    cat["legacy"] = legacy(LEGACY_CSV)
    return cat


def load(data_dir: Path) -> dict | None:
    p = data_dir / OUT
    pw = review_crypto.password()
    if not p.exists() or not pw:
        return None
    return review_crypto.decrypt(json.loads(p.read_text()), pw)


def type_list(cat: dict) -> str:
    """Compact list of catalog types for a judge prompt."""
    return "\n".join(f"- {t['type']}: {t['wording'][:220]}" for t in cat["types"] if t["type"] != "FREEFORM")


def rule_for(cat: dict | None, template: str | None, case: str | None) -> str:
    if not cat:
        return ""
    if template == "catalog":
        t = next((t for t in cat["types"] if t["type"] == case), None)
        if not t:
            return ""
        return f"{t['type']}: {t['wording']}" + "".join("\n  " + n for n in t["notes"])
    rows = [x for x in cat.get("legacy", []) if x["template"] == template]
    return "\n".join(f"{x['variant']}: {x['wording']}" for x in rows[:8])


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--scraper", type=Path, default=SCRAPER)
    a = ap.parse_args()
    pw = review_crypto.password()
    if not pw:
        raise SystemExit("No REVIEW_PASSWORD and no Keychain item pst-review-password")
    cat = snapshot(a.scraper)
    (DATA_DIR / "nfl" / OUT).write_text(json.dumps(review_crypto.encrypt(cat, pw)) + "\n")
    print(f"catalog {cat['version']} / {cat['prompt_version']}: {len(cat['types'])} types, "
          f"{len(cat['rules'])} rule lines, {len(cat['precedence'])} precedence lines, {len(cat['legacy'])} legacy variants")


if __name__ == "__main__":
    main()
