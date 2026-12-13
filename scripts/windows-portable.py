"""Generate relocatable Windows full and CLI-only ZIPs from verified staged files."""
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import zipfile

from importlib.machinery import SourceFileLoader
smoke = SourceFileLoader("windows_smoke", str(Path(__file__).with_name("windows-smoke.py"))).load_module()

def main(payload, release, version):
    for desktop in (False, True):
        groups = [payload / "core"]
        if desktop:
            groups.append(payload / "desktop")
        mode = "desktop" if desktop else "cli"
        archive = release / f"CodeFlowAtlas-{version}-win-x64-{mode}.zip"
        manifest = {}
        with zipfile.ZipFile(archive, "x", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
            for group in groups:
                for p in sorted(group.rglob("*")):
                    if p.is_symlink() or p.is_junction():
                        raise ValueError("Redirected payload input: " + str(p))
                    if not p.is_file():
                        continue
                    name = p.relative_to(group).as_posix()
                    if name == "path-helper.exe":
                        continue
                    if name in manifest:
                        raise ValueError("Duplicate portable entry: " + name)
                    data = p.read_bytes()
                    z.writestr(name, data)
                    manifest[name] = hashlib.sha256(data).hexdigest()
            z.writestr("PORTABLE-MANIFEST.json", json.dumps(manifest, indent=2) + "\n")
        with tempfile.TemporaryDirectory(prefix="atlas portable ") as tmp:
            base = Path(tmp)
            app = base / "Atlas portable"
            app.mkdir()
            with zipfile.ZipFile(archive) as z:
                assert set(z.namelist()) == set(manifest) | {"PORTABLE-MANIFEST.json"}
                for name, digest in manifest.items():
                    data = z.read(name)
                    assert hashlib.sha256(data).hexdigest() == digest
                    p = app / name
                    assert p.resolve().is_relative_to(app.resolve())
                    p.parent.mkdir(parents=True, exist_ok=True)
                    p.write_bytes(data)
            smoke.check(app, base, desktop)
        print(json.dumps({"portable":archive.name,"bytes":archive.stat().st_size,"files":len(manifest)}), flush=True)

if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve(), sys.argv[3])
