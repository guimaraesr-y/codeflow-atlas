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
