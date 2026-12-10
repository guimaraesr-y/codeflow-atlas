"""CodeFlow Atlas desktop launcher; no network service of its own."""
import json
from pathlib import Path
import queue
import re
import shutil
import subprocess
import threading
import webbrowser
import tkinter as tk
from tkinter import ttk, filedialog, messagebox

ROOT = Path(__file__).resolve().parents[2]
CLI = ROOT / "apps/cli/dist/main.js"
URL = re.compile(r"http://127\.0\.0\.1:([1-9][0-9]{0,4})/#bootstrap=[a-f0-9]{64}\Z")
PHASES = {"discovery": "Descobrindo arquivos", "typescript": "Analisando JavaScript / TypeScript",
          "python": "Analisando Python", "integrations": "Vinculando integrações",
          "validation": "Validando o grafo"}

def make_command(workspace, cache=None):
    node = shutil.which("node")
    if not node or not CLI.is_file():
        raise ValueError("Atlas não instalado. Execute install.cmd ou install.sh primeiro.")
    if not workspace.strip():
        raise ValueError("Selecione um diretório de projeto existente.")
    root = Path(workspace).expanduser()
    if not root.is_dir() or root.is_symlink():
        raise ValueError("Selecione um diretório de projeto existente.")
    command = [node, str(CLI), "desktop-host", str(root.absolute())]
    if cache:
        directory = Path(cache).expanduser()
        if not directory.is_dir() or directory.is_symlink() or directory.resolve().is_relative_to(root.resolve()):
            raise ValueError("Escolha um diretório de cache existente, fora do projeto.")
        command += ["--cache", str(directory.absolute())]
    return command

def valid_url(url):
    match = URL.fullmatch(url) if isinstance(url, str) else None
    return bool(match and int(match[1]) <= 65535)

class Session:
    def __init__(self, command):
        self.events = queue.Queue()
        # No shell, no execution from selected workspace, no token persisted.
        self.process = subprocess.Popen(command, cwd=ROOT, stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding="utf-8",
            errors="replace", creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
        self.stopping = False
        threading.Thread(target=self._read, daemon=True).start()
    def _read(self):
        try:
            for line in self.process.stdout:
                try:
                    event = json.loads(line)
                    if isinstance(event,dict):
                        self.events.put(event)
                except ValueError:
                    pass
        finally:
            self.process.stdout.close()
            self.events.put({"event":"exit","code":self.process.wait()})
    def stop(self):
        if not self.stopping:
            self.stopping = True
            try:
                self.process.stdin.close()
            except OSError:
                pass

class Launcher:
    def __init__(self, window, opener=webbrowser.open):
        self.window, self.opener = window, opener
        self.session, self.url, self.closing = None, None, False
        self.workspace, self.cache = tk.StringVar(), tk.StringVar()
        self.status = tk.StringVar(value="Selecione um repositório para começar.")
        window.title("CodeFlow Atlas")
        window.geometry("760x510")
        window.minsize(660, 500)
        window.configure(bg="#101722")
        style = ttk.Style(window)
        style.theme_use("clam")
        style.configure("Atlas.TFrame",background="#101722")
        style.configure("Atlas.TLabel",background="#101722",foreground="#e7edf7",font=("Segoe UI",11))
        style.configure("Title.Atlas.TLabel",font=("Segoe UI",25,"bold"))
        style.configure("Muted.Atlas.TLabel",foreground="#a8b8d0",font=("Segoe UI",10))
        style.configure("Atlas.TButton",padding=(13,9),font=("Segoe UI",10))
        style.configure("Open.Atlas.TButton",background="#98c8fc",foreground="#101722",font=("Segoe UI",11,"bold"))
        style.map("Open.Atlas.TButton",background=[("active","#c4dfff"),("disabled","#45556a")])
        outer=ttk.Frame(window,style="Atlas.TFrame",padding=25)
        outer.pack(fill="both",expand=True);outer.columnconfigure(0,weight=1)
        ttk.Label(outer,text="CODEFLOW  /  ATLAS",style="Muted.Atlas.TLabel").grid(row=0,column=0,sticky="w")
        ttk.Label(outer,text="Explore seu código",style="Title.Atlas.TLabel").grid(row=1,column=0,sticky="w",pady=(8,4))
        ttk.Label(outer,text="Análise estática local • JavaScript, TypeScript e Python",style="Muted.Atlas.TLabel").grid(row=2,column=0,sticky="w",pady=(0,23))
        self.controls=[]
        for row,label,var in [(3,"Repositório",self.workspace),(5,"Cache SQLite (opcional)",self.cache)]:
            ttk.Label(outer,text=label,style="Atlas.TLabel").grid(row=row,column=0,sticky="w")
            field=ttk.Frame(outer,style="Atlas.TFrame")
            field.grid(row=row+1,column=0,sticky="ew",pady=(5,15));field.columnconfigure(0,weight=1)
            entry=ttk.Entry(field,textvariable=var);entry.grid(row=0,column=0,sticky="ew",ipady=7)
            choose=ttk.Button(field,text="Escolher pasta",style="Atlas.TButton",command=lambda v=var:self.pick(v))
            choose.grid(row=0,column=1,padx=(8,0));self.controls.extend([entry,choose])
        actions=ttk.Frame(outer,style="Atlas.TFrame");actions.grid(row=7,column=0,sticky="ew")
        self.start_button=ttk.Button(actions,text="Abrir Atlas",style="Open.Atlas.TButton",command=self.start)
        self.start_button.pack(side="left")
        self.stop_button=ttk.Button(actions,text="Encerrar sessão",style="Atlas.TButton",command=self.stop,state="disabled")
        self.stop_button.pack(side="left",padx=8)
        self.browser_button=ttk.Button(actions,text="Abrir navegador",style="Atlas.TButton",command=self.open_browser,state="disabled")
        self.browser_button.pack(side="left")
        self.progress=ttk.Progressbar(outer,mode="indeterminate");self.progress.grid(row=8,column=0,sticky="ew",pady=(20,9))
        ttk.Label(outer,textvariable=self.status,style="Atlas.TLabel",wraplength=490).grid(row=9,column=0,sticky="w")
        ttk.Label(outer,text="Seu código permanece no computador. Fechar esta janela encerra a sessão.",style="Muted.Atlas.TLabel",wraplength=490).grid(row=10,column=0,sticky="w",pady=(12,0))
        window.protocol("WM_DELETE_WINDOW",self.close)
        window.after(80,self.poll)
    def pick(self,var):
        chosen=filedialog.askdirectory(parent=self.window,mustexist=True)
        if chosen:var.set(chosen)
    def start(self):
        if self.session:return
        try:
            self.session=Session(make_command(self.workspace.get(),self.cache.get().strip() or None))
        except (OSError,ValueError) as error:
            messagebox.showerror("CodeFlow Atlas",str(error),parent=self.window);return
        self.url=None
        for control in self.controls:control.configure(state="disabled")
        self.start_button.configure(state="disabled");self.stop_button.configure(state="normal")
        self.browser_button.configure(state="disabled");self.progress.start(12)
        self.status.set("Iniciando análise local…")
    def open_browser(self):
        if self.url:
            try:
                # The bootstrap is single-use. After the first attempt, only
                # reopen the same origin; a new browser profile needs a new session.
                url=self.url
                opened=self.opener(url)
                if opened:self.url=url.split("/#bootstrap=")[0]+"/"
                else:self.status.set("Não foi possível abrir o navegador. Tente novamente.")
            except (OSError,webbrowser.Error):
                self.status.set("Não foi possível abrir o navegador. Tente novamente.")
    def stop(self):
        if self.session:
            self.session.stop();self.stop_button.configure(state="disabled")
            self.browser_button.configure(state="disabled");self.progress.start(12)
            self.status.set("Encerrando análise e servidor…")
    def close(self):
        self.closing=True
        if self.session:self.stop()
        else:self.window.destroy()
    def poll(self):
        if self.session:
            while True:
                try:event=self.session.events.get_nowait()
                except queue.Empty:break
                kind=event.get("event")
                if kind=="exit":
                    stopped=self.session.stopping
                    self.session.stop();self.session=None;self.url=None;self.progress.stop()
                    if self.closing:self.window.destroy();return
                    for control in self.controls:control.configure(state="normal")
                    self.start_button.configure(state="normal");self.stop_button.configure(state="disabled")
                    self.browser_button.configure(state="disabled")
                    self.status.set("Sessão encerrada." if stopped or event.get("code")==0 else "Falha ao iniciar. Verifique a instalação e as pastas.")
                    break
                if self.session.stopping:continue
                if kind=="progress":self.status.set(PHASES.get(event.get("phase"),"Analisando…"))
                elif kind=="error":self.status.set("Falha ao iniciar Atlas.")
                elif kind=="ready" and valid_url(event.get("url")):
                    self.progress.stop();self.url=event["url"]
                    self.browser_button.configure(state="normal")
                    self.status.set(("Sessão parcial" if event.get("status")=="partial" else "Atlas aberto")+" • "+str(event.get("files",0))+" arquivos")
                    self.open_browser()
        self.window.after(80,self.poll)

if __name__ == "__main__":
    window=tk.Tk()
    Launcher(window)
    window.mainloop()
