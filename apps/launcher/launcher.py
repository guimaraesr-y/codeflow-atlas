"""CodeFlow Atlas desktop launcher; no network service of its own."""
import json
from pathlib import Path
import queue
import re
import shutil
import subprocess
import threading
import sys
from datetime import datetime
import webbrowser
import tkinter as tk
from tkinter import filedialog, messagebox

# The installer keeps GUI-only dependencies next to this trusted launcher.
vendor = Path(__file__).resolve().parent / "_vendor"
if vendor.is_dir():
    sys.path.insert(0, str(vendor))
try:
    import customtkinter as ctk
except ImportError as error:
    # pythonw has no terminal; surface the prerequisite before leaving.
    if __name__ == "__main__" or Path(sys.argv[0]).suffix.lower()==".pyw":
        try:
            window = tk.Tk()
            window.withdraw()
            messagebox.showerror("CodeFlow Atlas", "Execute o instalador do Atlas para preparar a interface gráfica.")
            window.destroy()
        except tk.TclError:
            pass
    raise SystemExit("Install launcher requirements with the Atlas installer.") from error

ctk.set_appearance_mode("dark")
ctk.set_default_color_theme("blue")
BG = "#0C111B"
PANEL = "#141C2A"
FIELD = "#101724"
LINE = "#29364A"
TEXT = "#F2F6FC"
MUTED = "#A2B1C7"
ACCENT = "#8EBBFF"
GREEN = "#78DDB0"
AMBER = "#F4C879"
RED = "#FF9C9C"


ROOT = Path(__file__).resolve().parents[2]
CLI = ROOT / "apps/cli/dist/main.js"
URL = re.compile(r"http://127\.0\.0\.1:([1-9][0-9]{0,4})/#bootstrap=[a-f0-9]{64}\Z")
PHASES = {"discovery": "Descobrindo arquivos", "typescript": "Analisando JavaScript / TypeScript",
          "python": "Analisando Python", "integrations": "Vinculando integrações",
          "validation": "Validando o grafo"}

def make_command(workspace, cache=None):
    bundled = ROOT / ("runtime/node/node.exe" if sys.platform == "win32" else "runtime/node/node")
    node = str(bundled) if bundled.is_file() else shutil.which("node")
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
        self.activity = []
        self.phase_index = -1
        self.seen_phases = set()
        window.title("CodeFlow Atlas")
        window.geometry("990x750")
        window.minsize(850, 720)
        window.configure(fg_color=BG)
        outer = ctk.CTkFrame(window, fg_color="transparent")
        outer.pack(fill="both", expand=True, padx=28, pady=(20, 16))
        outer.columnconfigure(0, weight=1)
        outer.rowconfigure(2, weight=1)

        header = ctk.CTkFrame(outer, fg_color="transparent")
        header.grid(row=0, column=0, sticky="ew", pady=(0, 16))
        header.columnconfigure(1, weight=1)
        mark = tk.Canvas(header, width=48, height=48, bg=BG, highlightthickness=0)
        mark.grid(row=0, column=0, rowspan=2, padx=(0, 13))
        mark.create_line(13, 24, 25, 11, 36, 24, 25, 37, 13, 24, fill=ACCENT, width=2)
        mark.create_line(13, 24, 36, 24, fill=ACCENT, width=2)
        for x, y in [(13,24),(25,11),(36,24),(25,37)]:
            mark.create_oval(x-3.5,y-3.5,x+3.5,y+3.5,fill=ACCENT,outline=BG,width=1)
        self.label(header, "CodeFlow Atlas", 21, bold=True).grid(row=0, column=1, sticky="w")
        self.label(header, "DESKTOP  /  WORKSPACE LAUNCHER", 10, MUTED, bold=True).grid(row=1, column=1, sticky="w")
        self.chip = ctk.CTkLabel(header, text="PRONTO", fg_color="#25364B", text_color=ACCENT,
                                 corner_radius=15, height=30, width=115, font=ctk.CTkFont(size=11,weight="bold"))
        self.chip.grid(row=0, column=2, rowspan=2, sticky="e")

        hero = ctk.CTkFrame(outer, fg_color="transparent")
        hero.grid(row=1,column=0,sticky="ew",pady=(0,8))
        self.label(hero, "Seu código, em perspectiva.", 30, bold=True).pack(anchor="w")
        self.label(hero, "Explore chamadas, dependências e fluxos sem executar o projeto.", 14, MUTED).pack(anchor="w",pady=(4,0))

        body = ctk.CTkFrame(outer, fg_color="transparent")
        body.grid(row=2,column=0,sticky="nsew")
        body.columnconfigure(0,weight=3,uniform="cards")
        body.columnconfigure(1,weight=2,uniform="cards")
        body.rowconfigure(0,weight=1)
        left = ctk.CTkFrame(body, fg_color=PANEL, corner_radius=18, border_width=1, border_color=LINE)
        left.grid(row=0,column=0,sticky="nsew",padx=(0,10))
        left.columnconfigure(0,weight=1)
        right = ctk.CTkFrame(body, fg_color=PANEL, corner_radius=18, border_width=1,border_color=LINE)
        right.grid(row=0,column=1,sticky="nsew",padx=(10,0))
        right.columnconfigure(0,weight=1)

        self.label(left,"01  /  CONFIGURAÇÃO",11,ACCENT,True).grid(row=0,column=0,sticky="w",padx=22,pady=(18,5))
        self.label(left,"Abrir workspace",23,bold=True).grid(row=1,column=0,sticky="w",padx=22)
        self.label(left,"Escolha a pasta que deseja analisar.",13,MUTED).grid(row=2,column=0,sticky="w",padx=22,pady=(2,11))
        self.controls=[]
        for row,title,var,placeholder,help_text in [
            (3,"Repositório",self.workspace,"Caminho do projeto","JavaScript, TypeScript e Python"),
            (6,"Cache SQLite  ·  opcional",self.cache,"Sem persistência nesta sessão","Use uma pasta existente fora do projeto.")]:
            self.label(left,title,13,bold=True).grid(row=row,column=0,sticky="w",padx=22)
            field=ctk.CTkFrame(left,fg_color="transparent")
            field.grid(row=row+1,column=0,sticky="ew",padx=22,pady=(5,2))
            field.columnconfigure(0,weight=1)
            entry=ctk.CTkEntry(field,textvariable=var,placeholder_text=placeholder,fg_color=FIELD,
                border_color=LINE,border_width=1,corner_radius=10,height=42,text_color=TEXT,font=ctk.CTkFont(size=13))
            entry.grid(row=0,column=0,sticky="ew")
            choose=self.button(field,"Selecionar",lambda v=var:self.pick(v),width=100)
            choose.grid(row=0,column=1,padx=(8,0))
            self.controls.extend([entry,choose])
            self.label(left,help_text,11,MUTED).grid(row=row+2,column=0,sticky="w",padx=22,pady=(0,8))
        left.rowconfigure(9,weight=1)
        self.start_button=self.button(left,"Abrir Atlas  ↗",self.start,primary=True,height=46)
        self.start_button.grid(row=10,column=0,sticky="ew",padx=22,pady=(4,10))
        actions=ctk.CTkFrame(left,fg_color="transparent")
        actions.grid(row=11,column=0,sticky="ew",padx=22,pady=(0,16))
        actions.columnconfigure((0,1),weight=1,uniform="buttons")
        self.stop_button=self.button(actions,"Encerrar sessão",self.stop,state="disabled")
        self.stop_button.grid(row=0,column=0,sticky="ew",padx=(0,4))
        self.browser_button=self.button(actions,"Navegador ↗",self.open_browser,state="disabled")
        self.browser_button.grid(row=0,column=1,sticky="ew",padx=(4,0))

        self.label(right,"02  /  SESSÃO LOCAL",11,ACCENT,True).grid(row=0,column=0,sticky="w",padx=20,pady=(18,5))
        self.label(right,"Acompanhamento",22,bold=True).grid(row=1,column=0,sticky="w",padx=20)
        self.status_label=ctk.CTkLabel(right,textvariable=self.status,font=ctk.CTkFont(size=12),text_color=MUTED,
                                      anchor="w",justify="left",wraplength=270)
        self.status_label.grid(row=2,column=0,sticky="ew",padx=20,pady=(5,12))
        self.progress=ctk.CTkProgressBar(right,mode="determinate",fg_color=FIELD,progress_color=ACCENT,height=7,corner_radius=4)
        self.progress.grid(row=3,column=0,sticky="ew",padx=20,pady=(0,15))
        self.progress.set(0)
        self.phase_widgets=[]
        for i,(key,title) in enumerate(PHASES.items()):
            row=ctk.CTkFrame(right,fg_color="transparent")
            row.grid(row=4+i,column=0,sticky="ew",padx=20,pady=3)
            row.columnconfigure(1,weight=1)
            dot=ctk.CTkLabel(row,text=str(i+1),fg_color=FIELD,text_color=MUTED,width=25,height=25,corner_radius=12,
                            font=ctk.CTkFont(size=11,weight="bold"))
            dot.grid(row=0,column=0,padx=(0,10))
            label=self.label(row,title,12,MUTED)
            label.grid(row=0,column=1,sticky="w")
            self.phase_widgets.append((dot,label))
        self.label(right,"ATIVIDADE RECENTE",10,MUTED,True).grid(row=9,column=0,sticky="w",padx=20,pady=(17,5))
        self.activity_label=ctk.CTkLabel(right,text="Nenhuma sessão iniciada.",anchor="nw",justify="left",
                                        text_color=MUTED,font=ctk.CTkFont(size=11),wraplength=265)
        self.activity_label.grid(row=10,column=0,sticky="nsew",padx=20,pady=(0,18))
        right.rowconfigure(10,weight=1)
        footer=ctk.CTkFrame(outer,fg_color="transparent")
        footer.grid(row=3,column=0,sticky="ew",pady=(12,0))
        self.label(footer,"●  LOCAL-FIRST",11,GREEN,True).pack(side="left")
        self.label(footer,"Seu código permanece no computador.",11,MUTED).pack(side="left",padx=12)
        self.label(footer,"Fechar a janela encerra a sessão.",11,MUTED).pack(side="right")
        window.protocol("WM_DELETE_WINDOW",self.close)
        window.bind("<Return>",lambda _:self.start() if not self.session else None)
        window.bind("<Escape>",lambda _:self.stop() if self.session else None)
        window.after(80,self.poll)

    @staticmethod
    def label(parent,text,size,color=TEXT,bold=False):
        return ctk.CTkLabel(parent,text=text,text_color=color,anchor="w",
                            font=ctk.CTkFont(size=size,weight="bold" if bold else "normal"))

    @staticmethod
    def button(parent,text,command,primary=False,height=38,width=120,state="normal"):
        return ctk.CTkButton(parent,text=text,command=command,state=state,height=height,width=width,
            corner_radius=10,fg_color=ACCENT if primary else FIELD,hover_color="#B5D2FF" if primary else "#25364B",
            text_color=BG if primary else TEXT,text_color_disabled="#8695AB",border_width=0 if primary else 1,
            border_color=LINE,font=ctk.CTkFont(size=13,weight="bold" if primary else "normal"))

    def set_chip(self,text,color,bg):
        self.chip.configure(text=text,text_color=color,fg_color=bg)

    def log(self,text):
        # Only controlled phase/status messages: no bootstrap URL, paths, or raw stderr.
        self.activity.append(datetime.now().strftime("%H:%M:%S")+"  "+text)
        self.activity=self.activity[-4:]
        self.activity_label.configure(text="\n".join(self.activity))

    def phases(self,index,complete=False):
        self.phase_index=index
        for i,(dot,label) in enumerate(self.phase_widgets):
            done=i in self.seen_phases and (complete or i<index)
            skipped=complete and i not in self.seen_phases
            current=i==index and not complete
            dot.configure(text="✓" if done else "–" if skipped else str(i+1),fg_color="#244438" if done else "#294567" if current else FIELD,
                          text_color=GREEN if done else ACCENT if current else MUTED)
            label.configure(text_color=TEXT if done or current else MUTED)

    def pick(self,var):
        chosen=filedialog.askdirectory(parent=self.window,mustexist=True)
        if chosen:var.set(chosen)

    def start(self):
        if self.session:return
        try:
            self.session=Session(make_command(self.workspace.get(),self.cache.get().strip() or None))
        except (OSError,ValueError) as error:
            self.set_chip("ERRO",RED,"#432B34")
            self.status.set("Verifique as pastas e a instalação.")
            self.log("Configuração inválida")
            messagebox.showerror("CodeFlow Atlas",str(error),parent=self.window);return
        self.url=None
        self.activity=[]
        self.seen_phases.clear()
        self.phases(-1)
        self.set_chip("ANALISANDO",ACCENT,"#253B5A")
        for control in self.controls:control.configure(state="disabled")
        self.start_button.configure(state="disabled");self.stop_button.configure(state="normal")
        self.browser_button.configure(state="disabled")
        self.progress.configure(mode="indeterminate");self.progress.start()
        self.status.set("Iniciando análise local.")
        self.log("Sessão iniciada")

    def open_browser(self):
        if self.url:
            try:
                url=self.url
                opened=self.opener(url)
                if opened:
                    self.url=url.split("/#bootstrap=")[0]+"/"
                    self.log("Navegador solicitado")
                else:self.status.set("Não foi possível abrir o navegador. Tente novamente.")
            except (OSError,webbrowser.Error):
                self.status.set("Não foi possível abrir o navegador. Tente novamente.")

    def stop(self):
        if self.session and not self.session.stopping:
            self.session.stop();self.stop_button.configure(state="disabled")
            self.browser_button.configure(state="disabled")
            self.progress.configure(mode="indeterminate");self.progress.start()
            self.set_chip("ENCERRANDO",AMBER,"#423624")
            self.status.set("Encerrando análise e servidor.")
            self.log("Encerramento solicitado")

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
                    self.session.stop();self.session=None;self.url=None
                    self.progress.stop();self.progress.configure(mode="determinate");self.progress.set(0)
                    if self.closing:self.window.destroy();return
                    for control in self.controls:control.configure(state="normal")
                    self.start_button.configure(state="normal");self.stop_button.configure(state="disabled")
                    self.browser_button.configure(state="disabled")
                    ok=stopped or event.get("code")==0
                    self.set_chip("PRONTO" if ok else "ERRO",ACCENT if ok else RED,"#25364B" if ok else "#432B34")
                    self.status.set("Sessão encerrada." if ok else "Falha ao iniciar. Verifique a instalação e as pastas.")
                    self.log("Sessão encerrada" if ok else "Falha no host")
                    self.seen_phases.clear()
                    self.phases(-1)
                    break
                if self.session.stopping:continue
                if kind=="progress":
                    phase=event.get("phase")
                    if phase in PHASES:
                        i=list(PHASES).index(phase)
                        if i>=self.phase_index:
                            self.seen_phases.add(i)
                            if i>self.phase_index:self.log(PHASES[phase])
                            self.phases(i)
                            self.status.set(PHASES[phase]+".")
                elif kind=="error":
                    self.status.set("Falha ao iniciar Atlas.")
                    self.set_chip("ERRO",RED,"#432B34")
                elif kind=="ready" and valid_url(event.get("url")):
                    self.progress.stop();self.progress.configure(mode="determinate");self.progress.set(1)
                    self.phases(len(PHASES),complete=True)
                    partial=event.get("status")=="partial"
                    self.set_chip("PARCIAL" if partial else "ATIVO",AMBER if partial else GREEN,"#423624" if partial else "#244438")
                    self.url=event["url"]
                    self.browser_button.configure(state="normal")
                    self.status.set(("Sessão parcial" if partial else "Atlas aberto")+"  ·  "+str(event.get("files",0))+" arquivos")
                    self.log("Snapshot parcial" if partial else "Servidor local ativo")
                    if len(self.seen_phases)<len(PHASES):self.log("Etapas não executadas: –")
                    self.open_browser()
        self.window.after(80,self.poll)

def main():
    window=ctk.CTk()
    Launcher(window)
    window.mainloop()

if __name__=="__main__":
    main()
