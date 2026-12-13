"""Installer integration on a disposable hosted Windows runner only.

Exercises registry PATH and actual install/uninstall; never run on a developer PC.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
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

def run(argv, log):
    # Each operation has a durable Inno log and a separate deadline. Never
    # let a silent setup dialog or child uninstaller consume the whole job.
    print("START " + log.name, flush=True)
    command = [str(a) for a in argv] + ["/LOG=" + str(log), "/SP-",
               "/NOCLOSEAPPLICATIONS", "/NORESTARTAPPLICATIONS"]
    try:
        with subprocess.Popen(command, stdin=subprocess.DEVNULL,
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as process:
            try:
                code = process.wait(timeout=120)
            except subprocess.TimeoutExpired:
                subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                               timeout=15, check=False)
                if process.poll() is None:
                    process.kill()
                process.wait(timeout=10)
                raise
            if code != 0:
                raise RuntimeError("Installer exit code " + str(code))
    except BaseException:
        if log.exists():
            print(log.read_text(encoding="utf-8-sig", errors="replace")[-12000:], flush=True)
        raise
    print("DONE " + log.name, flush=True)

def wait_uninstalled(app, expected):
    # Inno can spawn a temporary copy of the uninstaller. A launcher exit
    # alone is not proof that files and PATH have actually been restored.
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        if not (app / "bin/codeflow.exe").exists() and read_path() == expected:
            return
        time.sleep(.25)
    raise AssertionError("Uninstall did not restore PATH and remove codeflow.exe")

def main(setup):
    assert os.environ.get("GITHUB_ACTIONS") == "true" and os.environ.get("RUNNER_TEMP"), "Hosted CI only"
    original = read_path()
    logs = Path(os.environ["RUNNER_TEMP"]) / "atlas-installer-logs"
    logs.mkdir(exist_ok=True)
    print("Testing installer " + setup.name, flush=True)
    with tempfile.TemporaryDirectory(prefix="atlas installer ", dir=os.environ["RUNNER_TEMP"], ignore_cleanup_errors=True) as tmp:
        base = Path(tmp)
        try:
            sentinel = r"%USERPROFILE%\atlas-test-sentinel;;C:\atlas-test-other"
            baseline = (sentinel, winreg.REG_EXPAND_SZ)
            for desktop in (False, True):
                app = base / ("Atlas full" if desktop else "Atlas cli")
                bin = str(app / "bin")
                mode = "full" if desktop else "cli"
                print("MODE " + mode + ": prepare PATH sentinel", flush=True)
                write_path(baseline)
                try:
                    run([setup, "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART",
                         "/TYPE=" + mode, "/TASKS=addpath", "/DIR=" + str(app)], logs / (mode + "-install.log"))
                    assert read_path() == (sentinel + ";" + bin, winreg.REG_EXPAND_SZ)
                    print("MODE " + mode + ": installed payload smoke", flush=True)
                    smoke.check(app, base, desktop)
                    assert (app / "runtime/python/tcl").is_dir() == desktop
                    assert (app / "apps/launcher/_vendor").is_dir() == desktop
                    # Reinstall must be idempotent and not duplicate PATH.
                    run([setup, "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART",
                         "/TYPE=" + mode, "/TASKS=addpath", "/DIR=" + str(app)], logs / (mode + "-reinstall.log"))
                    assert read_path() == (sentinel + ";" + bin, winreg.REG_EXPAND_SZ)
                finally:
                    uninstaller = app / "unins000.exe"
                    if uninstaller.exists():
                        run([uninstaller, "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART"], logs / (mode + "-uninstall.log"))
                        wait_uninstalled(app, baseline)
                assert read_path() == baseline
                assert not (app / "bin/codeflow.exe").exists()
                print(json.dumps({"installedMode":mode,"pathRestored":True,"uninstalled":True}))
            # A preexisting PATH segment is not owned by Atlas and survives uninstall.
            app = base / "Atlas preexisting"
            before = (sentinel + ";" + str(app / "bin"), winreg.REG_SZ)
            write_path(before)
            try:
                run([setup, "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART",
                     "/TYPE=cli", "/TASKS=addpath", "/DIR=" + str(app)], logs / "preexisting-install.log")
                assert read_path() == before
            finally:
                uninstaller = app / "unins000.exe"
                if uninstaller.exists():
                    run([uninstaller, "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART"], logs / "preexisting-uninstall.log")
                    wait_uninstalled(app, before)
            assert read_path() == before
            print(json.dumps({"preexistingPathPreserved":True,"registryValueKindPreserved":True}))
        finally:
            write_path(original)

if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
