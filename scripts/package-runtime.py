"""Create a private, relocatable prebuilt distribution from a trusted Atlas build."""
import argparse
import hashlib
import json
from pathlib import Path
import zipfile

ROOT = Path(__file__).resolve().parent.parent
PACKAGES = ("apps/cli", "apps/server", "apps/web", "packages/contracts",
            "packages/core", "packages/query", "packages/graph-store", "packages/analyzer-ts")
def build(destination):
    files = {}
    def add(relative):
        path = ROOT / relative
        if not path.is_file() or path.is_symlink() or path.resolve() != path:
            raise ValueError("Missing or redirected runtime input: " + str(relative))
        files[relative.as_posix()] = path.read_bytes()
    for name in ("package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml",
                 "README.md", "CHANGELOG.md", "workers/python/analyzer.py",
                 "apps/launcher/launcher.py", "apps/launcher/Atlas.pyw", "apps/launcher/atlas-gui.sh", "apps/launcher/requirements.txt"):
        add(Path(name))
    for package in PACKAGES:
        base = Path(package)
        add(base / "package.json")
        if package == "apps/web":
            add(base / "dist/index.html")
            assets = sorted((ROOT / base / "dist/assets").iterdir())
            if not assets:
                raise ValueError("Missing browser assets")
            for asset in assets:
                if asset.suffix in (".js", ".css"):
                    add(asset.relative_to(ROOT))
        else:
            add(base / "dist/index.js" if package != "apps/cli" else base / "dist/main.js")
            for path in sorted((ROOT / base / "dist").glob("*.js")):
                if not path.name.endswith(".test.js"):
                    add(path.relative_to(ROOT))
    for p in sorted((ROOT / "fixtures/mixed").rglob("*")):
        if p.is_file():
            add(p.relative_to(ROOT))
    for name in ("docs/10-static-index-preview.md", "docs/15-snapshot-cache.md",
                 "docs/21-browser-ui.md", "docs/26-distribution.md", "docs/28-progress.md"):
        add(Path(name))
    files["codeflow.cmd"] = b'@echo off\r\nnode "%~dp0apps\\cli\\dist\\main.js" %*\r\nexit /b %errorlevel%\r\n'
    files["codeflow"] = b'#!/bin/sh\nset -eu\nbase=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\nexec node "$base/apps/cli/dist/main.js" "$@"\n'
    files["install.cmd"] = b'@echo off\r\npushd "%~dp0" || exit /b 1\r\ncall npx --yes pnpm@10.20.0 install --prod --frozen-lockfile --ignore-scripts\r\nif errorlevel 1 (popd & exit /b 1)\r\npython -m pip install --disable-pip-version-check --only-binary=:all: --no-deps --require-hashes --upgrade --target apps\\launcher\\_vendor -r apps\\launcher\\requirements.txt\r\nif errorlevel 1 (popd & exit /b 1)\r\nnode apps\\cli\\dist\\main.js doctor --json\r\nset "result=%errorlevel%"\r\npopd\r\nexit /b %result%\r\n'
    files["install.sh"] = b'#!/bin/sh\nset -eu\ncd -- "$(dirname -- "$0")"\nnpx --yes pnpm@10.20.0 install --prod --frozen-lockfile --ignore-scripts\npython3 -m pip install --disable-pip-version-check --only-binary=:all: --no-deps --require-hashes --upgrade --target apps/launcher/_vendor -r apps/launcher/requirements.txt\nnode apps/cli/dist/main.js doctor --json\n'
    files["Atlas.pyw"] = b'import runpy, sys\nfrom pathlib import Path\nbase = Path(__file__).resolve().parent / "apps/launcher"\nsys.path.insert(0, str(base))\nrunpy.run_path(str(base / "Atlas.pyw"), run_name="__main__")\n'
    files["atlas-gui"] = b'#!/bin/sh\nset -eu\nbase=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\nexec python3 "$base/apps/launcher/launcher.py"\n'
    files["MANIFEST.json"] = (json.dumps({"format": 1, "files": {
        name: hashlib.sha256(data).hexdigest() for name, data in sorted(files.items())}},
        indent=2) + "\n").encode()
    with zipfile.ZipFile(destination, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for name, data in sorted(files.items()):
            info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = (0o100755 if name in ("codeflow", "install.sh", "atlas-gui", "apps/launcher/atlas-gui.sh") else 0o100644) << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, data)
    print(json.dumps({"archive": str(destination), "files": len(files),
                      "bytes": destination.stat().st_size,
                      "sha256": hashlib.sha256(destination.read_bytes()).hexdigest()}))

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="New ZIP path (will not overwrite)")
    args = parser.parse_args()
    build(args.output.resolve())
