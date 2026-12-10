"""Exercise the desktop host and native Tk widgets, with a controlled browser opener."""
import json
from pathlib import Path
import tempfile
import time
import unittest
import urllib.request
from launcher import Launcher, Session, make_command, valid_url, tk, ROOT

def until(predicate, window=None, timeout=25):
    deadline=time.monotonic()+timeout
    while time.monotonic()<deadline:
        if window:window.update()
        if predicate():return
        time.sleep(.03)
    raise AssertionError("Timed out waiting for launcher")

class LauncherTests(unittest.TestCase):
    def test_url_validation(self):
        good="http://127.0.0.1:1234/#bootstrap="+"a"*64
        self.assertTrue(valid_url(good))
        for bad in ("https://example.org",good.replace("127.0.0.1","localhost"),
                    good.replace(":1234",":65536"),good+"x",None):
            self.assertFalse(valid_url(bad))
    def test_workspace_validation(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertRaises(ValueError,make_command,"")
            self.assertRaises(ValueError,make_command,d,d)
            self.assertRaises(ValueError,make_command,str(Path(d)/"missing"))
    def test_host_ready_and_shutdown(self):
        with tempfile.TemporaryDirectory() as cache:
            session=Session(make_command(str(ROOT/"fixtures/mixed"),cache))
            try:
                seen=[]
                def ready():
                    while not session.events.empty():
                        e=session.events.get_nowait();seen.append(e)
                        if e.get("event")=="ready":return True
                        if e.get("event") in ("exit","error"):raise AssertionError(e)
                    return False
                until(ready)
                self.assertTrue(any(e.get("event")=="progress" for e in seen))
                event=seen[-1];self.assertTrue(valid_url(event["url"]))
                self.assertEqual(event["files"],3)
                origin=event["url"].split("/#")[0]
                with urllib.request.urlopen(origin+"/",timeout=5) as response:
                    self.assertEqual(response.status,200)
            finally:
                session.stop()
                self.assertEqual(session.process.wait(timeout=15),0)
            with self.assertRaises(OSError):
                urllib.request.urlopen(origin+"/",timeout=2)
    def test_cancel_startup(self):
        with tempfile.TemporaryDirectory() as root:
            for i in range(600):Path(root,f"a{i}.ts").write_text("export function f(){}")
            session=Session(make_command(root))
            try:
                until(lambda:not session.events.empty())
            finally:
                session.stop()
                self.assertEqual(session.process.wait(timeout=10),0)
    def test_native_window(self):
        try:window=tk.Tk()
        except tk.TclError as e:self.skipTest("No graphical session: "+str(e))
        opened=[]
        launcher=Launcher(window,opener=lambda url:opened.append(url) or True)
        try:
            launcher.workspace.set(str(ROOT/"fixtures/mixed"))
            launcher.start_button.invoke()
            until(lambda:bool(opened),window)
            self.assertTrue(valid_url(opened[0]))
            launcher.browser_button.invoke()
            self.assertEqual(opened[1],opened[0].split("/#")[0]+"/")
            launcher.stop_button.invoke()
            until(lambda:launcher.session is None,window)
            self.assertEqual(str(launcher.start_button["state"]),"normal")
        finally:
            if launcher.session:
                launcher.session.stop();launcher.session.process.wait(timeout=15)
            window.destroy()

if __name__=="__main__":unittest.main(verbosity=2)
