#!/usr/bin/env python3
"""Create the exact static HafizKu release, without source ZIPs or tests."""
from pathlib import Path
import hashlib
import json
import re
import runpy
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "dist"
FILES = ("index.html","app.css","ui-v4.css","app.js","data.js","sw.js","manifest.webmanifest")
for name in ("app.js","data.js","sw.js"):
    subprocess.run(["node","--check",str(ROOT/name)],check=True)
subprocess.run(["node","tests/check-stability.cjs"],cwd=ROOT,check=True)
with tempfile.TemporaryDirectory(prefix="hafizku-static-") as tmp:
    stage=Path(tmp)
    for name in FILES:
        shutil.copy2(ROOT/name,stage/name)
    shutil.copytree(ROOT/"icons",stage/"icons")
    shutil.copy2(ROOT/"HafizKu_37_Icons_384px.zip",stage/"HafizKu_37_Icons_384px.zip")
    importer=runpy.run_path(str(ROOT/"tests/import-surah-pack.py"))
    record=importer["install"](stage)
    assert record["count"]==37
    for path,expected in record["files"].items():
        assert hashlib.sha256((stage/path).read_bytes()).hexdigest()==expected
    (stage/"HafizKu_37_Icons_384px.zip").unlink()
    sw=(stage/"sw.js").read_text()
    # Every explicit service worker shell file must be present.
    for match in re.findall(r"'(\./[^']+)'",sw.split("// Do not skipWaiting")[0]):
        path=match.split("?")[0]
        if path not in ("./", "./icons/surah-unique/"):
            assert (stage/path).is_file(), f"Missing shell asset: {path}"
    assert (stage/"icons/surah-unique/001.svg").is_file()
    (stage/"_headers").write_text("""/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
/
  Cache-Control: no-cache
/index.html
  Cache-Control: no-cache
/sw.js
  Cache-Control: no-cache, must-revalidate
/data.js
  Cache-Control: no-cache
/manifest.webmanifest
  Cache-Control: no-cache
""",encoding="utf-8")
    (stage/"release.json").write_text(json.dumps({"release":"v14","surahs":38,"artwork":record["archive_sha256"]},indent=2)+"\n",encoding="utf-8")
    if OUT.exists(): shutil.rmtree(OUT)
    shutil.copytree(stage,OUT)
print("Static release ready:", len(list(OUT.rglob("*"))), "entries")
