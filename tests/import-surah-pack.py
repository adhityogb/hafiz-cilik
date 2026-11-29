#!/usr/bin/env python3
"""Install the approved 384px art pack into the deployment working tree.

No network download, arbitrary ZIP extraction, image re-encoding, or account
data changes. The original archive must be present at the repository root.
"""
import argparse
import hashlib
import io
import json
import zipfile
from pathlib import Path
from PIL import Image

PACK = "HafizKu_37_Icons_384px.zip"
PACK_BYTES = 2379920
PACK_SHA256 = "2fd645cacb80337d178e7937537d72631627683411fbf172007318ed67c42b6c"
PREFIX = "icons/surah-unique/"
EXPECTED = {PREFIX + f"{i:03d}.webp" for i in range(78, 115)}
OLD = "20261129ui7"
NEW = "20261129ui8"

def require(ok, message):
    if not ok:
        raise ValueError(message)

def digest(data):
    return hashlib.sha256(data).hexdigest()

def install(root):
    pack = root / PACK
    require(pack.is_file(), f"Missing {PACK}")
    require(pack.stat().st_size == PACK_BYTES, "Incorrect ZIP size")
    raw = pack.read_bytes()
    require(digest(raw) == PACK_SHA256, "ZIP differs from approved pack")
    assets = {}
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        names = z.namelist()
        require(len(names) == len(set(names)), "Duplicate ZIP members")
        require({n for n in names if n.lower().endswith(".webp")} == EXPECTED,
                "Expected exactly 37 numbered WebP assets")
        for name in sorted(EXPECTED):
            info = z.getinfo(name)
            require(0 < info.file_size <= 100000, f"Unexpected size: {name}")
            data = z.read(info)
            with Image.open(io.BytesIO(data)) as im:
                require(im.format == "WEBP" and im.size == (384,384)
                        and im.mode == "RGBA", f"Invalid artwork: {name}")
                alpha = im.getchannel("A")
                b = alpha.point(lambda x: 255 if x > 30 else 0).getbbox()
                require(b is not None and min(b[0], b[1],384-b[2],384-b[3]) >= 46,
                        f"Unsafe margins: {name}")
            assets[name] = data
    hashes = {name: digest(data) for name,data in assets.items()}
    require(len(set(hashes.values())) == 37, "Duplicate artwork content")

    # Stage all source text edits before modifying the working tree.
    changes = {}
    for name in ("index.html","app.js","sw.js"):
        p = root / name
        source = p.read_text(encoding="utf-8")
        require(OLD in source or NEW in source, f"Unknown version: {name}")
        source = source.replace(OLD,NEW)
        if name == "sw.js":
            require("-sharp-icons-v7-20261129" in source or
                    "-approved-art-v8-20261129" in source, "Unknown shell cache")
            source = source.replace("-sharp-icons-v7-20261129",
                                    "-approved-art-v8-20261129")
        changes[p] = source
    for name,data in assets.items():
        p = root / name
        p.parent.mkdir(parents=True,exist_ok=True)
        p.write_bytes(data)
        require(digest(p.read_bytes()) == hashes[name], f"Write failed: {name}")
    for p,source in changes.items():
        p.write_text(source,encoding="utf-8")
    record = {"version": NEW, "archive_sha256": PACK_SHA256,
              "count": len(assets), "format": "WebP", "size": [384,384],
              "minimum_alpha_margin_px": 46, "files": hashes}
    (root / PREFIX / "pack-manifest.json").write_text(
        json.dumps(record,indent=2)+"\n",encoding="utf-8")
    print("Approved artwork installed: 37/37 exact WebP files. Cache v8 ready.")
    return record

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--root",type=Path,default=Path(__file__).resolve().parents[1])
    args = parser.parse_args()
    install(args.root)
