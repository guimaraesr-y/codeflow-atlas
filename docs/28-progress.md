# 28 - Estado consolidado e retomada

Data: 2026-12-12. Baseline integrada: main d27f169 (PRs #1-61).
Atualizar este documento a cada batch com PRs, gates, métricas e próximos passos.
Histórico detalhado no CHANGELOG e docs/08.

## Produto disponível

| Área | Estado |
| --- | --- |
| CLI | doctor, index, search, flow, path, cfg, files, entries, diagnostics, open |
| Análise | JS/TS/Python estática; imports, chamadas, herança, CFG, evidências e fronteiras |
| Frameworks | Express, Nest, Next, React, FastAPI, Flask, Django, Celery (cobertura parcial) |
| Persistência | SQLite local, snapshots imutáveis, retenção, cache opt-in, reuso por linguagem e componentes |
| Interface | API loopback autenticada, React Flow, pesquisa, filtros, fonte, recortes/exportação, reindexação cancelável |
| Desktop | Launcher CustomTkinter nativo; explorador no navegador |
| Distribuição anterior | ZIP privado Windows/Linux, com runtimes externos exigidos |

## Batches recentes integrados

| PR | Entrega |
| --- | --- |
| #54 | Publicação incremental por partição |
| #55 | Chave Python isolada dos JSONs de projeto |
| #56 | Reuso Python de arquivos isolados |
| #57 | Componentes Python conectados |
| #58 | Componentes TS fechados, prova de elegibilidade e fallback |
| #59 | Descoberta segura e validação de workers |
| #60 | Oracle TypeScript real e moduleResolution implícito |
| #61 | Validação relacional de merge e republicação SQLite |

## Evidências

CI local Windows: 116/116 testes; checks Windows/Linux verdes em #61.
Oracle real: Express 17/17, Flask 14/14, ufo 107/107 (138 sítios);
ufo tem snapshot parcial com CONFIG_UNASSIGNED fora de src. Não é gate
Q-02 completo nem estimativa geral de precisão.
Benchmark sintético 10k, 994k LOC, H4RYAN Windows, uma rodada por cenário:
cold 19,40 s; cache sem edição 5,50 s; edição TS 10,59 s vs full 18,38 s;
4990/5000 TS e partição Python reaproveitados; snapshots equivalentes.
Meta incremental 3 s aberta; RSS agregado e cinco rodadas cold pendentes.

## Nova prioridade: distribuição Windows (10a)

Autorizada em 2026-12-12: executáveis Windows, instalação completa ou somente
CLI, com opção de adicionar codeflow ao PATH do usuário. Preservar Linux,
local-first, nenhum admin, nenhuma telemetria ou execução do projeto alvo.
Candidato privado, sem alteração de licença/visibilidade nem publicação
pública automática. Ver docs/26-distribution.md.

## Backlog preservado

- 9i: descoberta segura com paralelismo limitado; 3 s/10k.
- 9j: reuso JS/TS configurado, granularidade Python com inventário alterado.
- 9k: prototypes/mixins e dispatch conservador.
- 9l: ampliar oracle real por linguagem (>=200 sites e negativos).
- 9m: auditoria manual UX, cobertura, segurança, RSS agregado, instalação limpa.
- Distribuição: Windows x64, depois Linux, assinatura, licença e updates.
  Não promover preview a V1 sem gates finais.

## 10a - Resultado local

Candidato Windows x64 compilado no H4RYAN: CodeFlowAtlas-Setup-0.1.0-win-x64.exe, 39513829 bytes, SHA-256 9f971c4b4a7cb66e0f7b78faefbb9659430f5a954b676efe1ccf2b4eb7a8812b (build local, nao assinado; outros builds podem ter hashes diferentes). Inno Setup 6.7.4 portable verificado pelo SHA-256 do asset oficial. Smoke de ambos os layouts com PATH isolado: doctor ok (Node 22.23.2/Python 3.13.6), 3 fontes, SQLite equivalente, host web loopback pronto/encerrado, GUI Tk inicializada. CI local 116/116, doctor ok. O primeiro smoke falhou por capitalizacao SYSTEMROOT no ambiente Python/Windows; corrigido e repetido com sucesso. Instalador compilado depois de recompilar path-helper; nenhuma instalacao Atlas ou mudanca de PATH/registry foi realizada no PC. Gate de instalacao/desinstalacao real e PATH persistente reservado ao runner Windows descartavel.

### 10a - CI correction

First hosted packaging run 48967229794 failed before staging: PowerShell Get-Command returned three Python executables and the build invoked the array as a command. Resolve each build tool to a single application in PATH order, explicitly use pnpm.cmd, and check runtime versions before creating output. Both ordinary CI jobs passed. The installer integration gate remains mandatory.

### 10a - Installer diagnostics

Second hosted run 48988546227 compiled the setup successfully; the job was cancelled during install/uninstall after 25 minutes, without identifying the specific operation. Added per-operation logs, flushed progress, process timeouts/tree termination, disabled Restart Manager prompts in smoke, and explicit uninstall completion checks. No claim of root cause until the next runner produces evidence. No installer ran on H4RYAN.

## 10b - Distribution requirements (2026-12-13)

Owner approved self-contained distributions for both platforms; no external Node, Python or Tk at destination. Make commands generate final formats: Windows setup/portable CLI and full ZIP; Linux separate core/desktop DEBs, CLI/full tarballs, AppImage. Build-only dependencies documented in README. Winget release publication and signing remain separate approval gates. No runtime install on developer machine. Linux portable CPython archive verified and Tcl/Tk files inspected in isolated Debian WSL; full package validation pending.

10a: hosted run 49127346816 passed all three checks, including real installs/reinstalls/uninstalls, existing PATH preservation and private artifact upload (16681159476). Initial timeout no longer reproduced; exact cause was not proven. 10b first Linux staging detected upstream relative terminfo aliases; explicitly materialize only aliases resolving within the verified terminfo tree.

### 10b - Local evidence

H4RYAN Windows: relocated portable ZIPs verified by SHA-256 manifest and extracted smoke tests. CLI ZIP 56782002 bytes, desktop ZIP 60806969 bytes; both doctor ok, 3 mixed sources, SQLite equivalence, web host shutdown, and desktop Tk initialized. Debian 12 WSL isolated /tmp/atlas-10b-linux-un4kvydf: both packaged modes used Node 22.23.2 and Python 3.13.11 despite poisoned PATH; three sources, SQLite equivalence, Tcl library inside private runtime and Tk window with display. Tarballs 82169604/85990874 bytes (CLI/desktop), DEBs 55473524/2741780 bytes (core/desktop overlay), AppImage 79256056 bytes with successful extract-and-run CLI doctor. AppImage first build lacked file on WSL; supplied Debian file/libmagic build tools extracted in a temporary folder, no system installation; final AppImage succeeded. Added build-only file preflight and hosted dependency. Actual DEB install/remove reserved to disposable hosted runner; no modification of developer system PATH or package registry. WinGet generator emits local manifest only; real publisher/license/URL and public release still pending.
