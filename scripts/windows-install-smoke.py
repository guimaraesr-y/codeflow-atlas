"""Installer integration on a disposable hosted Windows runner only.

Exercises registry PATH and actual install/uninstall; never run on a developer PC.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import winreg

from importlib.machinery import SourceFileLoader
smoke = SourceFileLoader("windows_smoke", str(Path(__file__).with_name("windows-smoke.py"))).load_module()

def read_path():
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as key:
            return winreg.QueryValueEx(key, "Path")
    except FileNotFoundError:
        return None

def write_path(value):
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, "Environment") as key:
        if value is None:
            try:
                winreg.DeleteValue(key, "Path")
            except FileNotFoundError:
                pass
        else:
            winreg.SetValueEx(key, "Path", 0, value[1], value[0])

def run(argv):
    result = subprocess.run([str(a) for a in argv], timeout=240)
    assert result.returncode == 0, (argv[0], result.returncode)

def main(setup):
    assert os.environ.get("GITHUB_ACTIONS") == "true" and os.environ.get("RUNNER_TEMP"), "Hosted CI only"
    original = read_path()
    with tempfile.TemporaryDirectory(prefix="atlas installer ", dir=os.environ["RUNNER_TEMP"]) as tmp:
        base = Path(tmp)
        try:
            sentinel = r"%USERPROFILE%\atlas-test-sentinel;;C:\atlas-test-other"
            baseline = (sentinel, winreg.REG_EXPAND_SZ)
            for desktop in (False, True):
                app = base / ("Atlas full" if desktop else "Atlas cli")
                bin = str(app / "bin")
                write_path(baseline)
                mode = "full" if desktop else "cli"
                try:
                    run([setup, "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART",
                         "/TYPE=" + mode, "/TASKS=addpath", "/DIR=" + str(app)])
                    assert read_path() == (sentinel + ";" + bin, winreg.REG_EXPAND_SZ)
                    smoke.check(app, base, desktop)
                    assert (app / "runtime/python/tcl").is_dir() == desktop
                    assert (app / "apps/launcher/_vendor").is_dir() == desktop
                    # Reinstall must be idempotent and not duplicate PATH.
                    run([setup, "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART",
                         "/TYPE=" + mode, "/TASKS=addpath", "/DIR=" + str(app)])
                    assert read_path() == (sentinel + ";" + bin, winreg.REG_EXPAND_SZ)
                finally:
                    uninstaller = app / "unins000.exe"
                    if uninstaller.exists():
                        run([uninstaller, "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART"])
                assert read_path() == baseline
                assert not (app / "bin/codeflow.exe").exists()
                print(json.dumps({"installedMode":mode,"pathRestored":True,"uninstalled":True}))
            # A preexisting PATH segment is not owned by Atlas and survives uninstall.
            app = base / "Atlas preexisting"
            before = (sentinel + ";" + str(app / "bin"), winreg.REG_SZ)
            write_path(before)
            try:
                run([setup, "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART",
                     "/TYPE=cli", "/TASKS=addpath", "/DIR=" + str(app)])
                assert read_path() == before
            finally:
                uninstaller = app / "unins000.exe"
                if uninstaller.exists():
                    run([uninstaller, "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART"])
            assert read_path() == before
            print(json.dumps({"preexistingPathPreserved":True,"registryValueKindPreserved":True}))
        finally:
            write_path(original)

if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
