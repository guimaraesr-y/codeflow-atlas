# 26 — Distribuição privada, Windows e Linux

Candidato instalável sem compilar TypeScript no destino. Node 22.13+ (linha 22), Python 3.11–3.13, npm/npx e acesso ao registry na instalação são pré-requisitos. O ZIP contém runtime compilado, frontend, analisador Python, manifests e lockfile, demo mista e scripts. Não contém node_modules, repositórios do usuário, cache, credenciais ou runtimes embutidos. Não publicar sem aprovação de licença/distribuição.

## Gerar

No checkout confiável, executar pnpm ci:local, depois python scripts/package-runtime.py /caminho/novo/atlas.zip. O caminho deve ser novo. O manifesto SHA-256 permite verificar integridade dos arquivos; não é assinatura de autenticidade.

## Instalar e abrir

Extrair em uma pasta privada de sua escolha (fora de repositórios analisados). Windows: executar install.cmd, depois codeflow.cmd doctor --json e codeflow.cmd open fixtures/mixed. Linux: executar sh install.sh e sh codeflow doctor --json; abrir com sh codeflow open fixtures/mixed. A partir de outro diretório, passar caminho absoluto do launcher e do repositório alvo. Nenhuma instalação global ou alteração de PATH. Instala dependências de produção com lockfile congelado e scripts desabilitados somente na pasta confiável do Atlas. Abra a URL local de uso único impressa no terminal. Ctrl+C encerra o servidor. Cache opcional: criar diretório privado fora do alvo e passar --cache <diretório>. Para desinstalar, remover a pasta extraída; cache do usuário é separado, nunca removido automaticamente.

## Validar

python scripts/distribution-smoke.py /caminho/atlas.zip: extração limpa com espaços e Unicode, verificação de manifesto, instalação production-only, doctor, index JS/TS/Python, SQLite e sessão web autenticada. Não é instalador gráfico nem binário standalone/offline. Os runtimes precisam estar instalados. Não confundir instalador do Atlas com instalação de dependências do projeto analisado (proibida).

Validação inicial em H4RYAN: Windows Node 22.23.2/Python 3.13.6 e Debian WSL Node 22.17.1/Python 3.11.2. Ambos instalaram ZIP pré-compilado fora do checkout com caminho Unicode, indexaram três arquivos e abriram sessão autenticada. Instalação por CLI, não standalone.

## Launcher gráfico

Windows: após instalar o pacote, abra Atlas.pyw (Python com Tk e associação .pyw) por duplo clique ou pythonw Atlas.pyw. Linux: sh atlas-gui (Python com Tk, sessão gráfica). Escolha o repositório e, opcionalmente, um diretório existente de cache externo. Abrir Atlas analisa em processo cancelável e abre automaticamente o navegador padrão em sessão loopback privada. Encerrar sessão ou fechar a janela fecha stdin do host, cancela a análise e aguarda fechamento do servidor. Não há instalação de dependências do alvo, telemetria ou configuração global. O launcher é uma janela nativa para gerenciar a sessão; o explorador continua no navegador. Reabrir navegador usa a origem da sessão corrente, não reusa token bootstrap. Novo perfil de navegador requer nova sessão. Tk pode precisar ser instalado separadamente no Linux; não é runtime embarcado.

## Launcher moderno (8t)

CustomTkinter 5.2.2 com darkdetect 0.8.0 e packaging 25.0, fixados por versão e SHA-256 em apps/launcher/requirements.txt. O instalador usa pip com --target apps/launcher/_vendor, --require-hashes, --only-binary e --no-deps; sem instalação global. Tk e pip continuam pré-requisitos. Para desenvolvimento, executar python -m pip install --require-hashes --only-binary=:all: --no-deps --target apps/launcher/_vendor -r apps/launcher/requirements.txt e depois python apps/launcher/launcher.py. Linux usa python3. Janela dark, fases reais, atividade limitada a quatro mensagens controladas, sem URL/token/código nos logs. Abertura automática preservada; Enter abre e Esc solicita encerramento. A instalação ainda depende de registry e runtimes locais.

Nota de runtime: CustomTkinter registra suas fontes privadas no processo Windows; no Linux, a biblioteca copia suas fontes empacotadas para ~/.fonts no perfil do usuário durante a importação. Não instala dependências Python globalmente nem modifica PATH. A instalação do launcher requer acesso ao registry Python e pip.

## 10a - Candidato Windows com executáveis e instalador

Decisão de 2026-12-12: instalador per-user x64 (Windows 10 1809+/11), sem
elevação. Modo completo inclui CodeFlowAtlas.exe, atalho Menu Iniciar e CLI;
modo CLI instala bin/codeflow.exe e mantém open para explorador no navegador,
sem launcher gráfico, Tk e CustomTkinter em instalação limpa. Tarefa PATH
por usuário marcada inicialmente; remove apenas entrada registrada como
adicionada pelo instalador. Novos terminais recebem PATH atualizado. Não
usar setx nem alterar PATH de máquina. Cache fora da instalação não é
apagado. Para trocar de completo para CLI com remoção física de todas as
dependências gráficas, desinstalar e reinstalar (a troca in-place remove
executável/atalhos, mas pode deixar dependências previamente instaladas).

Estrutura: executáveis .NET Framework (presente no Windows suportado),
Node 22.23.2 x64 e CPython 3.13 x64 privados, frontend pré-compilado,
dependências de produção lockadas, worker Python, GUI opcional.
Sem npm/pnpm/pip/rede no destino. O Node privado usa o Python irmão, não
o PATH externo. A CLI preserva argv, cwd e exit code; GUI usa pythonw.
Não é um único binário autônomo: o instalador contém arquivos de runtime.
Licenças de terceiros acompanham as dependências; revisão de licença,
assinatura Authenticode, distribuição pública e atualização automática
ainda não autorizadas. Binários privados não assinados podem gerar SmartScreen.

Build em checkout confiável Windows x64: Node 22.23.2, pnpm 10.20.0,
CPython oficial 3.13 com Tk, compilador Inno Setup 6, .NET Framework csc.
Rodar pnpm ci:local e depois:

    powershell -File scripts/build-windows.ps1 -Output C:\temp\atlas-build -InnoCompiler C:\tools\ISCC.exe

Saída release/CodeFlowAtlas-Setup-0.1.0-win-x64.exe e SHA256SUMS.txt.
O script exige diretório novo, extrai o ZIP confiável, instala dependências
somente no staging, copia arquivos regulares (sem junctions/links), compila
executáveis, testa ambos os layouts com PATH isolado e compila o instalador.
Não executa o instalador no computador do desenvolvedor sem autorização.
O instalador pode ser automatizado com /VERYSILENT /SUPPRESSMSGBOXES
/NORESTART /TYPE=cli /TASKS=addpath. Em modo completo /TYPE=full.
Usar em VM/CI para testes que alteram registry, PATH e atalhos.

Uso após instalação (novo terminal):

    codeflow doctor --json
    codeflow index .
    codeflow open .

O ZIP anterior e Linux permanecem suportados como candidatos privados.

### Evidencia local e CI

Inno Setup 6.7.4, SHA-256 do compilador fixado no workflow windows-distribution.yml. Build local de 39513829 bytes, nao assinado; dois smoke tests em layouts temporarios sem Node/Python no PATH, CLI com cwd e caminho Unicode/espacos, index/cache equivalentes, host web e Tk inicializados. CI local 116/116. Workflow de PR e disparo manual gera o setup, testa instalacao/reinstalacao/desinstalacao, PATH por usuario, preservacao de entrada anterior e publica artefato privado por 7 dias apos sucesso. Este gate ainda precisa passar; nao instalar no PC sem autorizacao.

## 10b - Self-contained formats and Make

See README for the authoritative command/format table. make build compiles development sources; make build-windows packages the setup and both portable ZIPs; make build-linux generates CLI/full tarballs, separate Debian core/desktop packages and AppImage. package-linux is an alias. Linux private Node 22.23.2 and pinned Python 3.13.11 standalone (with Tcl/Tk shipped separately in desktop payload), production dependencies and locked GUI wheels. AppImage tool/runtime pins checked before use. Host libc/libstdc++ and desktop X11/fontconfig are OS prerequisites; no externally installed Python, Node or Tk required. No public release, signature, or Winget publication. Tests: both modes relocated with poisoned runtime PATH, Python/Tcl path inside bundle, cache equivalence, AppImage extracted execution, and DEB installation/removal on disposable Ubuntu runner. Gates pending.
