"""Install and exercise the prebuilt archive in a new directory; never install into an analyzed repo."""
import argparse
import hashlib
import json
import os
import queue
import threading
import time
import re
from pathlib import Path
import subprocess
import tempfile
import urllib.request
import zipfile

def run(argv, cwd, env):
    # cmd /s /c requires one outer quote pair around a quoted executable and arguments.
    if os.name == "nt" and len(argv) >= 4 and argv[1:3] == ["/d", "/c"]:
        argv = [argv[0], "/d", "/s", "/c", '"' + subprocess.list2cmdline(argv[3:]) + '"']
        # Python's subprocess list quoting does not implement cmd's /s /c
        # outer-quote semantics. Supply the already-built command line.
        argv = subprocess.list2cmdline(argv[:4]) + " " + argv[4]
    result = subprocess.run(argv, cwd=cwd, env=env, capture_output=True, text=True,
                            encoding="utf-8", errors="replace", timeout=180)
    if result.returncode:
        raise RuntimeError("Distribution command failed (" + str(result.returncode) + "): "
                           + result.stderr[-2000:] + result.stdout[-2000:])
    return result.stdout

def main(archive):
    with tempfile.TemporaryDirectory(prefix="atlas dist smoke ") as temp:
        base = Path(temp)
        app = base / "Atlas Unicode café"
        app.mkdir()
        with zipfile.ZipFile(archive) as z:
            manifest = json.loads(z.read("MANIFEST.json"))
            expected = manifest["files"]
            assert set(z.namelist()) == set(expected) | {"MANIFEST.json"}
            for name, digest in expected.items():
                path = app / name
                assert path.resolve().is_relative_to(app.resolve())
                data = z.read(name)
                assert hashlib.sha256(data).hexdigest() == digest
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(data)
        env = dict(os.environ)
        env["npm_config_cache"] = str(base / "npm-cache")
        env["CI"] = "true"
        if os.name == "nt":
            env["ComSpec"] = env.get("ComSpec", "cmd.exe")
            run([env["ComSpec"], "/d", "/c", "install.cmd"], app, env)
            command = [env["ComSpec"], "/d", "/c", str(app / "codeflow.cmd")]
        else:
            run(["sh", "install.sh"], app, env)
            command = ["sh", str(app / "codeflow")]
        doctor = json.loads(run(command + ["doctor", "--json"], base, env))
        assert doctor["status"] == "ok", doctor
        workspace = app / "fixtures/mixed"
        cache = base / "cache"
        cache.mkdir()
        graph = json.loads(run(command + ["index", str(workspace), "--cache", str(cache), "--json"], base, env))
        assert graph["snapshot"]["status"] == "complete", graph["diagnostics"]
        assert len(graph["sources"]) == 3 and graph["edges"]
        assert any(s["language"] == "python" for s in graph["sources"])
        child = subprocess.Popen(["node", str(app / "apps/cli/dist/main.js"), "open",
                                  str(workspace), "--cache", str(cache)],
                                 cwd=base, env=env, text=True,
                                 stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        try:
            lines = queue.Queue(maxsize=1)
            threading.Thread(target=lambda: lines.put(child.stdout.readline()), daemon=True).start()
            line = lines.get(timeout=15)
            prefix = "Local session URL (single-use; keep private): "
            assert line.startswith(prefix), "Packaged server failed"
            url = line.strip()[len(prefix):]
            origin, token = url.split("/#bootstrap=")
            with urllib.request.urlopen(origin + "/", timeout=10) as response:
                html = response.read().decode()
                assert response.status == 200 and "CodeFlow Atlas" in html
            assets = re.findall(r'(?:src|href)="(/assets/[^"]+)"', html)
            assert assets, "Packaged browser bundle has no assets"
            for asset in assets:
                with urllib.request.urlopen(origin + asset, timeout=10) as response:
                    assert response.status == 200 and response.read(1)
            def api(path, body=None):
                headers = {"Cookie": cookie}
                if body is not None:
                    headers.update({"Origin": origin, "X-Atlas-CSRF": "1", "Content-Type": "application/json"})
                req = urllib.request.Request(origin + path, headers=headers,
                                             data=None if body is None else json.dumps(body).encode())
                with urllib.request.urlopen(req, timeout=10) as response:
                    return json.load(response)
            req = urllib.request.Request(origin + "/v1/session",
                                         data=json.dumps({"token": token}).encode(),
                                         headers={"Origin": origin, "X-Atlas-CSRF": "1",
                                                  "Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=10) as response:
                cookie = response.headers["Set-Cookie"].split(";")[0]
            req = urllib.request.Request(origin + "/v1/workspaces/current", headers={"Cookie": cookie})
            with urllib.request.urlopen(req, timeout=10) as response:
                current = json.load(response)
            assert current["snapshot"]["id"] == graph["snapshot"]["id"]
            # A real reindex through the relocated CLI exercises the worker,
            # Python asset, cache path, IPC and server publication.
            job = api("/v1/jobs/reindex", {"snapshotId": graph["snapshot"]["id"]})["job"]
            deadline = time.monotonic() + 20
            while job["status"] in ("running", "cancelling") and time.monotonic() < deadline:
                time.sleep(.2)
                job = api("/v1/jobs/current")["job"]
            assert job["status"] == "completed", job
        finally:
            child.terminate()
            child.wait(timeout=10)
        print(json.dumps({"distributionSmoke": True, "platform": doctor["platform"],
                          "node": doctor["node"], "python": doctor["python"],
                          "unicodeAndSpaces": True, "sources": len(graph["sources"]),
                          "cached": True, "webSession": True, "reindex": True}))

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    main(parser.parse_args().archive.resolve())
