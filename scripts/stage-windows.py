"""Stage relocatable Windows binaries from a trusted, production-installed Atlas ZIP.

No global installation and no runtime download here. The builder supplies the
pinned official Node/Python runtimes and the locked production dependencies.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent
PACKAGES = {
    "contracts": "packages/contracts", "core": "packages/core",
    "query": "packages/query", "graph-store": "packages/graph-store",
    "analyzer-ts": "packages/analyzer-ts", "server": "apps/server",
}
OMIT = {"__pycache__", "site-packages", "test", "tests", "ensurepip", "idlelib",
        "turtledemo", "venv", ".DS_Store"}

def guarded_copy(source, destination, skip=frozenset()):
    if source.is_symlink() or source.is_junction():
        raise ValueError("Unexpected linked payload input: " + str(source))
    if source.is_dir():
        destination.mkdir(parents=True, exist_ok=True)
        for child in sorted(source.iterdir()):
            if child.name not in skip and child.suffix not in {".pyc", ".pyo"}:
                guarded_copy(child, destination / child.name, skip)
    elif source.is_file():
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, destination)
    else:
        raise ValueError("Missing payload input: " + str(source))

def copy_file(source, destination):
    if not source.is_file():
        raise ValueError("Missing required file: " + str(source))
    guarded_copy(source, destination)

def run(argv):
    subprocess.run([str(x) for x in argv], check=True, cwd=ROOT, timeout=120)

def pe_x64(path):
    with path.open("rb") as f:
        if f.read(2) != b"MZ":
            return False
        f.seek(60)
        offset = struct.unpack("<I", f.read(4))[0]
        f.seek(offset)
        return f.read(6) == b"PE\0\0\x64\x86"

def main(stage, output, node):
    if os.name != "nt" or sys.version_info[:2] != (3, 13) or struct.calcsize("P") != 8:
        raise ValueError("Build on Windows x64 with official CPython 3.13")
    stage, output, node = stage.resolve(), output.resolve(), node.resolve()
    if output.exists():
        raise ValueError("Output must not exist")
    if not pe_x64(node) or subprocess.check_output([node, "--version"], text=True).strip() != "v22.23.2":
        raise ValueError("Expected pinned Windows x64 Node 22.23.2")
    python = Path(sys.base_prefix).resolve()
    if not pe_x64(python / "python.exe"):
        raise ValueError("Expected x64 CPython")
    core, desktop = output / "core", output / "desktop"
    core.mkdir(parents=True)
    desktop.mkdir()
    manifest = json.loads((stage / "MANIFEST.json").read_text(encoding="utf-8"))
    for name, expected in manifest["files"].items():
        path = stage / name
        if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
            raise ValueError("Modified prebuilt file: " + name)
        if name.startswith("apps/launcher/") or name == "Atlas.pyw":
            guarded_copy(path, desktop / name)
        elif name not in {"install.cmd", "install.sh", "codeflow", "codeflow.cmd", "atlas-gui"}:
            guarded_copy(path, core / name)
    # Hoisted pnpm install has real third-party packages at the root.
    # Replace workspace junctions with tiny module forwarders, keeping original
    # package locations (relative worker/asset paths depend on that layout).
    nm = stage / "node_modules"
    for child in nm.iterdir():
        if child.name.startswith(".") or child.name == "@codeflow":
            continue
        guarded_copy(child, core / "node_modules" / child.name)
    for base in ("apps", "packages"):
        for project in (stage / base).iterdir():
            local = project / "node_modules"
            if local.is_dir():
                for child in local.iterdir():
                    if child.name not in {".bin", "@codeflow"}:
                        raise ValueError("Unexpected nested package; adapt portable layout: " + str(child))
    for name, relative in PACKAGES.items():
        target = core / "node_modules/@codeflow" / name
        target.mkdir(parents=True)
        (target / "package.json").write_text(json.dumps({
            "name": "@codeflow/" + name, "private": True, "type": "module",
            "exports": "./index.js"}), encoding="utf-8")
        (target / "index.js").write_text(
            'export * from "../../../' + relative + '/dist/index.js";\n', encoding="utf-8")
    copy_file(node, core / "runtime/node/node.exe")
    copy_file(node.parent / "LICENSE", core / "runtime/node/LICENSE")
    py = core / "runtime/python"
    for name in ("python.exe", "python3.dll", "python313.dll", "vcruntime140.dll",
                 "vcruntime140_1.dll", "LICENSE.txt"):
        copy_file(python / name, py / name)
    guarded_copy(python / "Lib", py / "Lib", OMIT | {"tkinter"})
    (py / "DLLs").mkdir()
    for item in (python / "DLLs").iterdir():
        if item.suffix.lower() in {".dll", ".pyd"} and not item.name.startswith("_test") and item.name not in {"_tkinter.pyd","tcl86t.dll","tk86t.dll","_ctypes_test.pyd"}:
            guarded_copy(item, py / "DLLs" / item.name)
    (py / "python313._pth").write_text(".\nLib\nDLLs\n", encoding="ascii")
    gui_py = desktop / "runtime/python"
    copy_file(python / "pythonw.exe", gui_py / "pythonw.exe")
    for name in ("_tkinter.pyd", "tcl86t.dll", "tk86t.dll"):
        copy_file(python / "DLLs" / name, gui_py / "DLLs" / name)
    guarded_copy(python / "Lib/tkinter", gui_py / "Lib/tkinter", OMIT)
    guarded_copy(python / "tcl", gui_py / "tcl", OMIT)
    guarded_copy(stage / "apps/launcher/_vendor", desktop / "apps/launcher/_vendor", OMIT)
    csc = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    launcher = ROOT / "scripts/windows/Launcher.cs"
    (core / "bin").mkdir()
    for target, mode, define in ((core / "bin/codeflow.exe", "exe", "CLI"),
                                 (desktop / "CodeFlowAtlas.exe", "winexe", "DESKTOP")):
        run([csc, "/nologo", "/optimize+", "/platform:x64", "/target:" + mode,
             "/define:" + define, "/reference:System.Windows.Forms.dll",
             "/out:" + str(target), launcher])
    run([csc, "/nologo", "/optimize+", "/platform:x64", "/target:winexe",
         "/out:" + str(core / "path-helper.exe"), ROOT / "scripts/windows/PathHelper.cs"])
    # Verify all payload bytes are regular files and record private build inventory.
    result = {}
    for group in (core, desktop):
        records = {}
        for path in sorted(group.rglob("*")):
            if path.is_symlink() or path.is_junction():
                raise ValueError("Linked payload: " + str(path))
            if path.is_file():
                records[path.relative_to(group).as_posix()] = hashlib.sha256(path.read_bytes()).hexdigest()
        result[group.name] = records
    (output / "payload-manifest.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"coreFiles": len(result["core"]), "desktopFiles": len(result["desktop"]),
                      "python": sys.version.split()[0], "node": "22.23.2"}))

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stage", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--node", type=Path, required=True)
    args = parser.parse_args()
    main(args.stage, args.output, args.node)
