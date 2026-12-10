"""Sample aggregate resident memory of an isolated benchmark subprocess tree.

Windows working set / Linux VmRSS. Shared pages may be counted more than once.
Samples can miss transient peaks. No external packages or privileged access.
"""
import argparse
import ctypes as c
import json
from pathlib import Path
import shutil
import statistics
import subprocess
import sys
import time

if sys.platform == "win32":
    from ctypes import wintypes as w
    kernel = c.WinDLL("kernel32", use_last_error=True)
    psapi = c.WinDLL("psapi", use_last_error=True)

    class Entry(c.Structure):
        _fields_ = [("size", w.DWORD), ("usage", w.DWORD), ("pid", w.DWORD),
                    ("heap", c.c_size_t), ("module", w.DWORD), ("threads", w.DWORD),
                    ("parent", w.DWORD), ("priority", w.LONG), ("flags", w.DWORD),
                    ("exe", w.WCHAR * 260)]

    class Memory(c.Structure):
        _fields_ = [("cb", w.DWORD), ("faults", w.DWORD)] + [
            (name, c.c_size_t) for name in
            ("peak", "working", "peakPaged", "paged", "peakNonpaged",
             "nonpaged", "pagefile", "peakPagefile")]

    kernel.CreateToolhelp32Snapshot.argtypes = [w.DWORD, w.DWORD]
    kernel.CreateToolhelp32Snapshot.restype = w.HANDLE
    kernel.Process32FirstW.argtypes = [w.HANDLE, c.POINTER(Entry)]
    kernel.Process32NextW.argtypes = [w.HANDLE, c.POINTER(Entry)]
    kernel.OpenProcess.argtypes = [w.DWORD, w.BOOL, w.DWORD]
    kernel.OpenProcess.restype = w.HANDLE
    kernel.CloseHandle.argtypes = [w.HANDLE]
    psapi.GetProcessMemoryInfo.argtypes = [w.HANDLE, c.POINTER(Memory), w.DWORD]

    def processes():
        h = kernel.CreateToolhelp32Snapshot(2, 0)
        if h == c.c_void_p(-1).value:
            raise OSError("Process snapshot failed")
        e = Entry()
        e.size = c.sizeof(e)
        result = {}
        try:
            ok = kernel.Process32FirstW(h, c.byref(e))
            while ok:
                result[e.pid] = e.parent
                ok = kernel.Process32NextW(h, c.byref(e))
        finally:
            kernel.CloseHandle(h)
        return result

    def resident(pid):
        h = kernel.OpenProcess(0x0410, False, pid)
        if not h:
            return None
        try:
            m = Memory()
            m.cb = c.sizeof(m)
            return m.working if psapi.GetProcessMemoryInfo(h, c.byref(m), m.cb) else None
        finally:
            kernel.CloseHandle(h)
elif sys.platform.startswith("linux"):
    def processes():
        result = {}
        for p in Path("/proc").iterdir():
            if not p.name.isdecimal():
                continue
            try:
                tail = (p / "stat").read_text().rsplit(")", 1)[1].split()
                result[int(p.name)] = int(tail[1])
            except (OSError, ValueError, IndexError):
                continue
        return result

    def resident(pid):
        try:
            return int(next(line.split()[1] for line in
                            Path(f"/proc/{pid}/status").read_text().splitlines()
                            if line.startswith("VmRSS:"))) * 1024
        except (OSError, ValueError, StopIteration):
            return None
else:
    raise SystemExit("Supported platforms: Windows and Linux")


def sample(root):
    parents = processes()
    tree = {root}
    while True:
        expanded = tree | {pid for pid, parent in parents.items() if parent in tree}
        if expanded == tree:
            break
        tree = expanded
    values = [resident(pid) for pid in tree]
    return sum(v for v in values if v is not None), len(tree), values.count(None)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("size", type=int, choices=[100, 1000, 10000])
    parser.add_argument("--runs", type=int, choices=range(1, 6), default=1)
    parser.add_argument("--cache", action="store_true")
    args = parser.parse_args()
    node = shutil.which("node")
    if not node:
        raise SystemExit("Node unavailable")
    script = Path(__file__).with_name("scale.mjs").resolve()
    peaks = []
    for i in range(args.runs):
        cmd = [node, str(script), str(args.size), "1"]
        if args.cache:
            cmd.append("--cache")
        child = subprocess.Popen(cmd)
        peak = samples = missing = max_tree = 0
        start = time.monotonic()
        try:
            while child.poll() is None:
                rss, count, unavailable = sample(child.pid)
                peak = max(peak, rss)
                max_tree = max(max_tree, count)
                missing += unavailable
                samples += 1
                time.sleep(.1)
        finally:
            if child.poll() is None:
                child.terminate()
                child.wait()
        result = {"event": "aggregateMemory", "run": i + 1, "size": args.size,
                  "sampledPeakMiB": round(peak / 1048576, 2), "samples": samples,
                  "maxTreeSize": max_tree, "unavailableProcessSamples": missing,
                  "wallSeconds": round(time.monotonic() - start, 2),
                  "exitCode": child.returncode, "intervalTargetMs": 100}
        print(json.dumps(result), flush=True)
        if child.returncode != 0:
            raise SystemExit(child.returncode)
        peaks.append(result["sampledPeakMiB"])
    print(json.dumps({"event": "aggregateSummary", "runs": len(peaks),
                      "medianSampledMiB": statistics.median(peaks),
                      "maxSampledMiB": max(peaks)}), flush=True)


if __name__ == "__main__":
    main()
