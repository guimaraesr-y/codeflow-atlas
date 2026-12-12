"""Exercise both relocatable Windows payload modes without changing the host PATH."""
import json
import os
import queue
import threading
import urllib.request
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

def check(app, base, desktop):
    env = dict(os.environ)
    env["PATH"] = str(app / "bin") + os.pathsep + str(Path(env["SYSTEMROOT"]) / "System32")
    env.pop("NODE_OPTIONS", None)
    env.pop("NODE_PATH", None)
    env.pop("PYTHONHOME", None)
    env.pop("PYTHONPATH", None)
    exe = app / "bin/codeflow.exe"
    def run(args, code=0):
        p = subprocess.run([str(exe), *args], cwd=base, env=env,
                           capture_output=True, text=True, encoding="utf-8", timeout=90)
        assert p.returncode == code, (args, p.returncode, p.stderr, p.stdout[-1000:])
        return p.stdout
    assert run(["--version"]).strip() == "0.1.0"
    doctor = json.loads(run(["doctor", "--json"]))
    assert doctor["status"] == "ok", doctor
    # Relative Unicode path, spaces, shell characters and trailing backslash.
    fixture = base / "workspace café & data"
    if not fixture.exists():
        shutil.copytree(app / "fixtures/mixed", fixture)
    cache = base / ("cache-gui" if desktop else "cache-cli")
    cache.mkdir()
    graph = json.loads(run(["index", fixture.name + "\\", "--cache", str(cache), "--json"]))
    assert graph["snapshot"]["status"] == "complete", graph["diagnostics"]
    assert {s["language"] for s in graph["sources"]} >= {"typescript", "python"}
    second = json.loads(run(["index", fixture.name, "--cache", str(cache), "--json"]))
    assert second == graph
    run(["invalid"], 2)
    assert shutil.which("codeflow.exe", path=env["PATH"]) == str(exe)
    assert (app / "CodeFlowAtlas.exe").exists() == desktop
    # CLI-only still ships the local web explorer and worker. Exercise the
    # managed host via the real executable, without opening a browser.
    child = subprocess.Popen([str(exe), "desktop-host", str(fixture), "--cache", str(cache)],
                             cwd=base, env=env, stdin=subprocess.PIPE,
                             stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                             text=True, encoding="utf-8")
    lines = queue.Queue()
    def read_lines():
        for line in child.stdout:
            lines.put(line)
        lines.put(None)
    reader = threading.Thread(target=read_lines, daemon=True)
    reader.start()
    try:
        for _ in range(30):
            line = lines.get(timeout=45)
            assert line is not None, "Packaged host exited"
            event = json.loads(line)
            assert event.get("event") != "error", "Packaged host error"
            if event.get("event") == "ready":
                break
        else:
            raise AssertionError("Packaged host did not become ready")
        origin = event["url"].split("/#bootstrap=")[0]
        assert origin.startswith("http://127.0.0.1:")
        with urllib.request.urlopen(origin + "/", timeout=5) as response:
            assert response.status == 200 and b"CodeFlow Atlas" in response.read()
    finally:
        child.stdin.close()
        try:
            assert child.wait(timeout=15) == 0
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait(timeout=5)
            raise
        reader.join(timeout=5)
        child.stdout.close()
    if desktop:
        python = app / "runtime/python/python.exe"
        result = subprocess.run([str(python), "-I", "-S", "-B", "-c",
            "import sys;sys.path.insert(0,sys.argv[1]);import launcher;assert launcher.ctk.__version__=='5.2.2';assert launcher.make_command(sys.argv[2])[0].endswith('node.exe');w=launcher.ctk.CTk();w.withdraw();w.update_idletasks();w.destroy()",
            str(app / "apps/launcher"), str(fixture)], cwd=base, env=env,
            capture_output=True, text=True, timeout=30)
        assert result.returncode == 0, result.stderr
    print(json.dumps({"mode":"desktop" if desktop else "cli", "doctor":doctor,
                      "sources":len(graph["sources"]), "cacheEquivalent":True, "isolatedPath":True}))

def main(payload):
    with tempfile.TemporaryDirectory(prefix="atlas win smoke ") as tmp:
        base = Path(tmp)
        for desktop in (False, True):
            app = base / ("Atlas Desktop café" if desktop else "Atlas CLI café")
            shutil.copytree(payload / "core", app)
            if desktop:
                shutil.copytree(payload / "desktop", app, dirs_exist_ok=True)
            check(app, base, desktop)

if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
