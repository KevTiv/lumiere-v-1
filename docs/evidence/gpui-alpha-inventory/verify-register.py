"""Verify the frozen web inventory against the supplied #507 release checkout."""
import csv
import json
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import unquote

root = Path(sys.argv[1]).resolve()
sha = "42913d3f075de06cff8c3348b28e1e77a5225ee3"
head = subprocess.check_output(["git", "-C", root, "rev-parse", "HEAD"], text=True).strip()
assert head == sha, f"Expected {sha}, got {head}"
with Path(__file__).with_name("web-alpha-register.csv").open(newline="") as stream:
    rows = list(csv.DictReader(stream))

ids = [r["id"] for r in rows]
assert len(ids) == len(set(ids)) == 692
prefix = "https://github.com/KevTiv/lumiere-v-1/blob/42913d3/"
for r in rows:
    url = r["pinned_source"]
    assert url.startswith(prefix), r["id"]
    path, line = unquote(url[len(prefix):]).rsplit("#L", 1)
    source = (root / path).read_text().splitlines()
    assert 1 <= int(line) <= len(source), r["id"]
    if r["kind"] == "existing test case":
        line_text = " ".join(source[int(line) - 1:int(line) + 2])
        assert r["action_or_assertion"] in line_text, r["id"]

profile = (root / "frontend/packages/ui/src/lib/workspace-profile.ts").read_text()
def declared_ids(name):
    match = re.search(r"const " + name + r" = new Set\(\[(.*?)\]\)", profile, re.S)
    assert match, name
    return set(re.findall(r'"([\w-]+)"', match[1]))

surfaces = set.union(*(declared_ids(key) for key in ("FINANCE_MODULES", "ALPHA_MODULES", "FINANCE_SUPPORT")))
assert {r["surface"] for r in rows} == surfaces | {"shell", "identity", "messages", "workflows"}
targets = {r["action_or_assertion"] for r in rows if r["kind"] == "import discovery"}
assert targets == declared_ids("FINANCE_IMPORT_TARGETS")
module_root = root / "frontend/web/app/(modules)"
routes = {"/" + str(p.parent.relative_to(module_root))
          for surface in (surfaces - {"ai-assistant"}) | {"messages", "workflows"}
          for p in (module_root / surface).rglob("page.tsx")}
assert routes == {r["entry_or_fixture"] for r in rows if r["kind"] == "route"}

fixture = json.loads((root / "frontend/web/fixtures/first-org-fixture.v1.json").read_text())
for action, expected in [
    ("Sign in and resolve seeded organization", {p["key"] for p in fixture["personas"]}),
    ("Attempt role administration", {p["key"] for p in fixture["personas"] if p["managed_role"]}),
]:
    observed = {r["walkthrough_persona"] for r in rows if r["kind"] == "persona control"
                and r["action_or_assertion"] == action}
    assert observed == expected, action

print(f"{len(rows)} unique rows and source anchors; {len(surfaces)} profile surfaces; "
      f"{len(routes)} module route templates; {len(targets)} import targets; "
      f"{len(fixture['personas'])} fixture personas.")
