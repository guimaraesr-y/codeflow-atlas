"""Build Linux x86_64 offline-runtime distributions from a trusted checkout.

The build downloads pinned artifacts if no verified input cache is supplied.
The resulting applications never install runtime dependencies at launch.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parent.parent
PYTHON_NAME = "cpython-3.13.11+20251217-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz"
INPUTS = {
    PYTHON_NAME: (
        "https://github.com/astral-sh/python-build-standalone/releases/download/20251217/cpython-3.13.11%2B20251217-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz",
        "f1377f34f94c043b64b0dc1fed592619e36b0dbd737c1e733467826e4698d9d3"),
    "appimagetool-x86_64.AppImage": (
        "https://github.com/AppImage/appimagetool/releases/download/1.9.1/appimagetool-x86_64.AppImage",
        "ed4ce84f0d9caff66f50bcca6ff6f35aae54ce8135408b3fa33abfc3cb384eb0"),
    "runtime-x86_64": (
        "https://github.com/AppImage/type2-runtime/releases/download/20251108/runtime-x86_64",
        "2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d"),
}
PACKAGES = {
    "contracts": "packages/contracts", "core": "packages/core",
    "query": "packages/query", "graph-store": "packages/graph-store",
    "analyzer-ts": "packages/analyzer-ts", "server": "apps/server",
}
SKIP = {"__pycache__", "site-packages", "test", "tests", "ensurepip",
        "idlelib", "turtledemo", "venv", ".DS_Store"}

def digest(p):
    with p.open("rb") as f:
        h = hashlib.sha256()
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
        return h.hexdigest()

def run(argv, cwd=ROOT, env=None, timeout=600):
    print("RUN " + str(argv[0]), flush=True)
    subprocess.run([str(x) for x in argv], cwd=cwd, env=env, timeout=timeout, check=True)

def acquire(cache, name):
    url, expected = INPUTS[name]
    path = cache / name
    if not path.exists():
        temp = cache / (name + ".download")
        with urllib.request.urlopen(url, timeout=120) as response, temp.open("xb") as f:
            shutil.copyfileobj(response, f)
        if digest(temp) != expected:
            raise ValueError("Runtime/tool checksum mismatch: " + name)
        temp.rename(path)
    if digest(path) != expected:
        raise ValueError("Runtime/tool checksum mismatch: " + name)
    return path

def copy(source, destination, skip=frozenset()):
    if source.is_symlink():
        raise ValueError("Unexpected linked staging input: " + str(source))
    if source.is_dir():
        destination.mkdir(parents=True, exist_ok=True)
        for child in sorted(source.iterdir()):
            if child.name not in skip and child.suffix not in {".pyc", ".pyo"}:
                copy(child, destination / child.name, skip)
    elif source.is_file():
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, destination)
    else:
        raise ValueError("Missing staging input: " + str(source))

def extract_trusted_python(archive, output):
    # Archive bytes are checked against a pinned upstream digest first.
    # Also reject absolute/traversal names and links outside the Python tree.
    from posixpath import normpath, dirname
    with tarfile.open(archive) as tf:
        for member in tf:
            name = normpath(member.name)
            if name != "python" and not name.startswith("python/"):
                raise ValueError("Unsafe runtime archive member: " + member.name)
            if member.issym() or member.islnk():
                target = normpath(member.linkname if member.islnk() else
                                  dirname(name) + "/" + member.linkname)
                if member.linkname.startswith("/") or not target.startswith("python/"):
                    raise ValueError("Unsafe runtime archive link: " + member.name)
            if not (member.isfile() or member.isdir() or member.issym() or member.islnk()):
                raise ValueError("Unexpected runtime archive member")
    output.mkdir()
    run(["tar", "-xzf", archive, "-C", output])

def stage_runtime(stage, core, desktop, python):
    manifest = json.loads((stage / "MANIFEST.json").read_text(encoding="utf-8"))
    for name, expected in manifest["files"].items():
        path = stage / name
        if digest(path) != expected:
            raise ValueError("Modified prebuilt file: " + name)
        if name.startswith("apps/launcher/") and name.endswith(("launcher.py", "requirements.txt")):
            copy(path, desktop / name)
        elif not name.startswith("apps/launcher/") and name not in {
            "Atlas.pyw", "install.cmd", "install.sh", "codeflow", "codeflow.cmd", "atlas-gui"
        }:
            copy(path, core / name)
    # Production-only hoisted dependencies; workspace junction/symlink
    # aliases are replaced by forwarders to original package locations.
    for child in (stage / "node_modules").iterdir():
        if not child.name.startswith(".") and child.name != "@codeflow":
            copy(child, core / "node_modules" / child.name)
    for base in ("apps", "packages"):
        for project in (stage / base).iterdir():
            local = project / "node_modules"
            if local.is_dir():
                for child in local.iterdir():
                    if child.name not in {".bin", "@codeflow"}:
                        raise ValueError("Unexpected nested dependency: " + str(child))
    for name, relative in PACKAGES.items():
        target = core / "node_modules/@codeflow" / name
        target.mkdir(parents=True)
        (target / "package.json").write_text(json.dumps({
            "name": "@codeflow/" + name, "private": True, "type": "module",
            "exports": "./index.js"}), encoding="utf-8")
        (target / "index.js").write_text(
            'export * from "../../../' + relative + '/dist/index.js";\n', encoding="utf-8")
    node = Path(shutil.which("node")).resolve()
    copy(node, core / "runtime/node/node")
    copy(node.parent.parent / "LICENSE", core / "runtime/node/LICENSE")
    # The standalone Python executable is relocatable. Copy the interpreter
    # itself and its standard library, not system Python or pip entry points.
    py = core / "runtime/python"
    gui = desktop / "runtime/python"
    copy(python / "bin/python3.13", py / "bin/python3.13")
    (py / "bin/python3").symlink_to("python3.13")
    stdlib = python / "lib/python3.13"
    for child in stdlib.iterdir():
        if child.name in SKIP or child.name == "tkinter" or child.name.startswith("config-"):
            continue
        if child.name == "lib-dynload":
            for extension in child.iterdir():
                group = gui if extension.name.startswith("_tkinter.") else py
                if not extension.name.startswith(("_test", "_ctypes_test")):
                    copy(extension, group / "lib/python3.13/lib-dynload" / extension.name)
        else:
            copy(child, py / "lib/python3.13" / child.name, SKIP)
    copy(stdlib / "tkinter", gui / "lib/python3.13/tkinter", SKIP)
    for child in (python / "lib").iterdir():
        if child.name.startswith(("libtcl", "libtk", "tcl", "tk", "itcl", "thread")):
            copy(child, gui / "lib" / child.name, SKIP)
        elif child.name.startswith("libpython"):
            destination = py / "lib" / child.name
            if child.is_symlink():
                destination.parent.mkdir(parents=True, exist_ok=True)
                destination.symlink_to(os.readlink(child))
            else:
                copy(child, destination)
    # The pinned upstream archive carries license texts in the Python tree.
    for child in (python / "share").iterdir():
        if child.name == "terminfo":
            # The verified upstream runtime has relative terminfo aliases.
            # Materialize only regular files inside this tree, never copy
            # an absolute or escaping link to the release.
            for entry in child.rglob("*"):
                if entry.is_dir() and not entry.is_symlink():
                    continue
                resolved = entry.resolve(strict=True)
                if not resolved.is_relative_to(child.resolve()) or not resolved.is_file():
                    raise ValueError("Unsafe terminfo alias: " + str(entry))
                copy(resolved, py / "share/terminfo" / entry.relative_to(child))
        elif child.name != "man":
            copy(child, py / "share" / child.name, SKIP)
    copy(stage / "apps/launcher/_vendor", desktop / "apps/launcher/_vendor", SKIP)
    copy(ROOT / "scripts/linux/codeflow", core / "bin/codeflow")
    copy(ROOT / "scripts/linux/codeflow-atlas", desktop / "bin/codeflow-atlas")
    for path in (core / "bin/codeflow", desktop / "bin/codeflow-atlas"):
        path.chmod(0o755)

def overlay(core, desktop, output, full):
    shutil.copytree(core, output, symlinks=True)
    if full:
        shutil.copytree(desktop, output, symlinks=True, dirs_exist_ok=True)

def deb(group, work, release, name, version, full):
    package = work / ("deb-" + name)
    app = package / "opt/codeflow-atlas"
    app.parent.mkdir(parents=True)
    shutil.copytree(group, app, symlinks=True)
    (package / "DEBIAN").mkdir()
    (package / "usr/bin").mkdir(parents=True)
    executable = "codeflow-atlas" if full else "codeflow"
    (package / "usr/bin" / executable).symlink_to("/opt/codeflow-atlas/bin/" + executable)
    depends = ("codeflow-atlas (= " + version + "), libx11-6, libxext6, libxft2, libxss1, libfontconfig1, libfreetype6, zlib1g"
               if full else "libc6 (>= 2.28), libstdc++6, libgcc-s1")
    (package / "DEBIAN/control").write_text(
        "Package: " + name + "\nVersion: " + version + "\nArchitecture: amd64\n"
        "Maintainer: CodeFlow Atlas\nSection: devel\nPriority: optional\n"
        "Depends: " + depends + "\nDescription: CodeFlow Atlas local static analysis"
        + (" desktop launcher" if full else " CLI and web explorer") + "\n", encoding="utf-8")
    if full:
        copy(ROOT / "scripts/linux/codeflow-atlas.desktop",
             package / "usr/share/applications/codeflow-atlas.desktop")
        copy(ROOT / "scripts/linux/codeflow-atlas.svg",
             package / "usr/share/icons/hicolor/scalable/apps/codeflow-atlas.svg")
    run(["dpkg-deb", "--root-owner-group", "--build", package,
         release / (name + "_" + version + "_amd64.deb")])

def smoke(app, base, full):
    env = dict(os.environ)
    # Poison PATH interpreters; no accidental use of system Python or Node.
    shims = base / "poison"
    shims.mkdir(exist_ok=True)
    for name in ("python", "python3", "node"):
        p = shims / name
        p.write_text("#!/bin/sh\nexit 97\n", encoding="ascii")
        p.chmod(0o755)
    env["PATH"] = str(shims) + ":/usr/bin:/bin"
    home = base / "home"
    home.mkdir(exist_ok=True)
    env["HOME"] = str(home)
    env["XDG_CACHE_HOME"] = str(home / ".cache")
    env["XDG_CONFIG_HOME"] = str(home / ".config")
    env.pop("LD_LIBRARY_PATH", None)
    cli = app / "bin/codeflow"
    fixture = base / "workspace with spaces"
    if not fixture.exists():
        shutil.copytree(app / "fixtures/mixed", fixture)
    def invoke(args):
        return subprocess.check_output([str(cli), *args], cwd=base, env=env, timeout=60, text=True)
    doctor = json.loads(invoke(["doctor", "--json"]))
    assert doctor["status"] == "ok" and doctor["python"] == "Python 3.13.11", doctor
    cache = base / ("cache-full" if full else "cache-cli")
    cache.mkdir()
    args = ["index", fixture.name, "--cache", str(cache), "--json"]
    graph = json.loads(invoke(args))
    assert graph["snapshot"]["status"] == "complete" and len(graph["sources"]) == 3, graph["diagnostics"]
    assert json.loads(invoke(args)) == graph
    assert (app / "bin/codeflow-atlas").exists() == full
    if full:
        py = app / "runtime/python"
        env["LD_LIBRARY_PATH"] = str(py / "lib")
        env["TCL_LIBRARY"] = str(py / "lib/tcl8.6")
        env["TK_LIBRARY"] = str(py / "lib/tk8.6")
        code = ("import sys,tkinter,pathlib;sys.path.insert(0,sys.argv[1]);import launcher;"
                "assert launcher.ctk.__version__=='5.2.2';"
                "assert pathlib.Path(tkinter.Tcl().eval('info library')).is_relative_to(pathlib.Path(sys.argv[2]));"
                "assert launcher.make_command(sys.argv[3])[0].endswith('/runtime/node/node');"
                "w=launcher.ctk.CTk() if __import__('os').environ.get('DISPLAY') else None;"
                "w.destroy() if w else None")
        run([py / "bin/python3", "-I", "-S", "-B", "-c", code,
             app / "apps/launcher", py, fixture], cwd=base, env=env, timeout=30)
    print(json.dumps({"linuxMode":"desktop" if full else "cli",
                      "doctor":doctor,"sources":3,"cacheEquivalent":True,"poisonedPath":True,
                      "guiDisplay":bool(env.get("DISPLAY")) if full else False}), flush=True)

def main(output, supplied):
    if sys.platform != "linux" or platform.machine() != "x86_64":
        raise ValueError("Build Linux packages on Linux x86_64")
    for tool in ("file", "tar", "dpkg-deb", "pnpm", "node"):
        if not shutil.which(tool):
            raise ValueError("Missing build-only tool: " + tool)
    if subprocess.check_output(["node", "--version"], text=True).strip() != "v22.23.2":
        raise ValueError("Node 22.23.2 required first on build PATH")
    if subprocess.check_output(["pnpm", "--version"], text=True).strip() != "10.20.0":
        raise ValueError("pnpm 10.20.0 required first on build PATH")
    output = output.resolve()
    output.mkdir(parents=True, exist_ok=False)
    release = output / "release"
    release.mkdir()
    cache = supplied.resolve() if supplied else output / "inputs"
    cache.mkdir(parents=True, exist_ok=True)
    python_archive = acquire(cache, PYTHON_NAME)
    appimagetool = acquire(cache, "appimagetool-x86_64.AppImage")
    runtime = acquire(cache, "runtime-x86_64")
    tools = output / "tools"
    tools.mkdir()
    shutil.copy2(appimagetool, tools / appimagetool.name)
    shutil.copy2(runtime, tools / runtime.name)
    appimagetool = tools / appimagetool.name
    runtime = tools / runtime.name
    appimagetool.chmod(0o755)
    runtime.chmod(0o755)
    version = json.loads((ROOT / "package.json").read_text())["version"]
    run(["pnpm", "build"])
    archive = output / "runtime.zip"
    run([sys.executable, ROOT / "scripts/package-runtime.py", archive])
    stage = output / "stage"
    with zipfile.ZipFile(archive) as z:
        z.extractall(stage)
    run(["pnpm", "install", "--prod", "--frozen-lockfile", "--ignore-scripts", "--node-linker=hoisted"], cwd=stage)
    extract_trusted_python(python_archive, output / "python-input")
    python = output / "python-input/python"
    run([python / "bin/python3", "-m", "pip", "install", "--disable-pip-version-check",
         "--only-binary=:all:", "--no-deps", "--require-hashes",
         "--target", stage / "apps/launcher/_vendor", "-r", stage / "apps/launcher/requirements.txt"], cwd=stage)
    core, desktop = output / "core", output / "desktop"
    core.mkdir()
    desktop.mkdir()
    stage_runtime(stage, core, desktop, python)
    # Fresh relocation for both modes, plus archive and package checks.
    with tempfile.TemporaryDirectory(prefix="atlas linux smoke ") as tmp:
        base = Path(tmp)
        for full in (False, True):
            mode = "desktop" if full else "cli"
            app = base / ("Atlas " + mode)
            overlay(core, desktop, app, full)
            smoke(app, base, full)
            path = release / ("CodeFlowAtlas-" + version + "-linux-x64-" + mode + ".tar.gz")
            with tarfile.open(path, "x:gz", compresslevel=6) as tf:
                tf.add(app, arcname="CodeFlowAtlas")
    deb(core, output, release, "codeflow-atlas", version, False)
    deb(desktop, output, release, "codeflow-atlas-desktop", version, True)
    appdir = output / "CodeFlowAtlas.AppDir"
    app = appdir / "usr/lib/codeflow-atlas"
    app.parent.mkdir(parents=True)
    overlay(core, desktop, app, True)
    copy(ROOT / "scripts/linux/AppRun", appdir / "AppRun")
    (appdir / "AppRun").chmod(0o755)
    copy(ROOT / "scripts/linux/codeflow-atlas.desktop", appdir / "codeflow-atlas.desktop")
    copy(ROOT / "scripts/linux/codeflow-atlas.svg", appdir / "codeflow-atlas.svg")
    env = dict(os.environ, ARCH="x86_64", APPIMAGE_EXTRACT_AND_RUN="1")
    image = release / ("CodeFlowAtlas-" + version + "-linux-x64.AppImage")
    run([appimagetool, "--runtime-file", runtime, appdir, image], env=env)
    result = subprocess.check_output([str(image), "--appimage-extract-and-run", "cli", "doctor", "--json"],
                                     env=env, timeout=90, text=True)
    assert json.loads(result)["status"] == "ok", result
    files = sorted(release.iterdir())
    (release / "SHA256SUMS.txt").write_text("".join(digest(p) + "  " + p.name + "\n" for p in files), encoding="ascii")
    print(json.dumps({"release":str(release),"files":[p.name for p in files]}), flush=True)

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--inputs", type=Path)
    args = parser.parse_args()
    main(args.output, args.inputs)
