<div align="center">

# CodeFlow Atlas

**Explore the code. Follow the flow. Understand the system.**

Explorador visual de fluxos de execução potenciais para JavaScript, TypeScript e Python.

![Status](https://img.shields.io/badge/status-static%20index%20preview-blue)
![Languages](https://img.shields.io/badge/languages-JS%20%7C%20TS%20%7C%20Python-blue)
![Mode](https://img.shields.io/badge/mode-local%20first-green)

</div>

> Preview local: análise estática JS/TS/Python, CLI, interface web, CFG, evidências, SQLite, reindexação e exportação disponíveis. V1 ainda sujeita aos gates de qualidade e distribuição.

## Por quê?

Ler um repositório não deveria exigir abrir dezenas de arquivos para descobrir o que acontece quando uma rota é acionada, um job roda ou um usuário realiza uma ação. CodeFlow Atlas transforma relações verificáveis do código em mapas navegáveis, permitindo recortar funcionalidades sem perder contexto.

```mermaid
flowchart LR
 A["POST /orders<br/>routes.ts:18"] --> B["createOrder<br/>controller.ts:42"]
 B --> C["OrderService.create<br/>service.ts:27"]
 C --> D{"Estoque disponível?"}
 D -->|sim| E["OrderRepository.save<br/>repository.ts:51"]
 D -->|não| F["OutOfStockError"]
 E --> G["publishOrderCreated<br/>events.ts:11"]
 G -. "assinante candidato" .-> H["sendReceipt<br/>worker.py:30"]
```

Exemplo fictício: linha pontilhada é integração inferida; a condição vem da visão de controle, não de uma função inventada.

| Visão | Pergunta |
| --- | --- |
| Fluxo de funcionalidade | O que pode acontecer a partir desta entrada? |
| Chamadas e impacto | Quem chama este símbolo e o que ele chama? |
| Controle | Quais condições, retornos e exceções existem na função? |
| Arquitetura | Como arquivos, classes e pacotes se relacionam? |
| Integrações | Onde o fluxo cruza HTTP, filas ou fronteiras externas? |

Abra uma pasta local, selecione uma rota, função ou classe, explore o subgrafo e clique nos nós para inspecionar o código. Salve recortes e exporte diagramas sem executar o projeto analisado ou enviar código à nuvem.

## Documentação

| Documento | Conteúdo |
| --- | --- |
| [01 — Produto](docs/01-product.md) | Escopo, jornadas e requisitos |
| [02 — Análise](docs/02-analysis.md) | Regras semânticas e adaptadores |
| [03 — Grafo](docs/03-graph-contract.md) | Contratos, evidências e consultas |
| [04 — Arquitetura](docs/04-architecture.md) | CLI, API, componentes e cache |
| [05 — UX](docs/05-ux.md) | Interface, navegação e exportação |
| [06 — Segurança](docs/06-security.md) | Isolamento e privacidade |
| [07 — Qualidade](docs/07-quality.md) | Testes, benchmarks e aceite |
| [08 — Roadmap](docs/08-roadmap.md) | Ciclos e aprovação |
| [09 — Decisões](docs/09-decisions.md) | ADRs e alternativas |
| [10 — Cobertura experimental](docs/10-static-index-preview.md) | Capacidades do índice inicial |
| [11 — Resolução por projeto](docs/11-project-resolution.md) | Monorepo, evidências, oracle e worker |
| [12 — Análise Python](docs/12-python-analysis.md) | Escopos, imports, métodos, limitações e oracle |
| [13 — Fluxo de controle](docs/13-control-flow.md) | CFG, ramificações, limites e testes |
| [14 — Consultas do grafo](docs/14-graph-query.md) | Busca, vizinhança, caminhos, CFG e agrupamento |
| [15 — Snapshots e cache](docs/15-snapshot-cache.md) | SQLite local e reaproveitamento incremental |
| [16 — Frameworks JS/TS](docs/16-js-frameworks.md) | Entradas Express, Nest, Next e React |
| [17 — Frameworks Python](docs/17-python-frameworks.md) | FastAPI, Flask, Django e Celery |
| [18 — Contratos HTTP](docs/18-http-integrations.md) | Integrações JS/TS ↔ Python por origem, método e path |
| [19 — Catálogo de entradas](docs/19-entry-catalog.md) | Listagem e modo integrações |
| [20 — API local](docs/20-local-api.md) | Sessão, consultas e fonte verificada |
| [21 — Interface web](docs/21-browser-ui.md) | React Flow, busca e navegação local |
| [22 — Layout e evidências](docs/22-layout-inspector.md) | Worker ELK e leitura de fonte por evidência |
| [26 - Distribuição e launcher](docs/26-distribution.md) | ZIP privado, janela nativa e instalação |
| [27 - Auditoria representativa](docs/27-representative-audit.md) | Express e Flask, resultados e limitações |
| [28 - Progresso consolidado](docs/28-progress.md) | Estado atual, PRs, métricas e retomada |
| [AGENTS.md](AGENTS.md) | Contrato dos agentes |

## Princípios

- Evidência antes de inferência; nunca inventar chamadas.
- Fluxos focados e expansíveis, não uma parede de nós.
- Análise reproduzível, incremental, extensível e local.
- Falhas parciais não invalidam o índice inteiro.

## Build e distribuição autocontida

Os formatos de release são para x64. O ambiente **de build** precisa de Node
22.23.2, pnpm 10.20.0, Python 3.11+ (Windows: CPython 3.13 x64 com Tk),
Make e, no Windows, Inno Setup 6.7.4 + compilador .NET Framework csc.
No Linux, também dpkg-deb, tar, file (libmagic), ferramentas POSIX e uma sessão gráfica X11/XWayland
para validar a GUI. O build baixa entradas fixadas por SHA-256 se não fornecidas
em LINUX_INPUTS. Instale as dependências do próprio Atlas no checkout confiável:

```sh
pnpm install --frozen-lockfile
make help
make build
make test
```

| Comando | Saída |
| --- | --- |
| `make build` | JavaScript e frontend compilados para desenvolvimento; não é distribuição |
| `make build-windows INNO_COMPILER="C:/tools/ISCC.exe"` | Instalador e ZIPs em dist/release/windows/release/ |
| `make build-linux` | DEBs, tarballs e AppImage em dist/release/linux/release/ |
| `make package-linux` | Alias de build-linux (não é uma etapa adicional) |
| `make test` | Lint, typecheck, testes |
| `make help` | Lista de comandos |
| `make winget-manifest` | Manifesto local com hash do Setup (metadados/URL aprovados obrigatórios) |

Use `OUT=/caminho/novo` para trocar a raiz de build. O diretório de saída
de cada plataforma deve ser novo; não sobrescreve release anterior. Execute
o build Windows no Windows x64 e Linux no Linux x86_64 (ou WSL/CI).
Sem Make no Windows, execute:

```powershell
powershell -NoProfile -File scripts/build-windows.ps1 -Output C:\temp\atlas-win -InnoCompiler C:\tools\ISCC.exe
```

Sem Make no Linux:

```sh
python3 scripts/build-linux.py --output /tmp/atlas-linux
```

### Formatos de distribuição

| Formato | Arquivo (versão 0.1.0) | Uso |
| --- | --- | --- |
| Windows Setup | CodeFlowAtlas-Setup-0.1.0-win-x64.exe | Assistente completo ou CLI; PATH opcional; desinstalador |
| Windows portátil | CodeFlowAtlas-0.1.0-win-x64-desktop.zip | Extrair e abrir CodeFlowAtlas.exe, ou bin/codeflow.exe |
| Windows portátil CLI | CodeFlowAtlas-0.1.0-win-x64-cli.zip | Extrair e executar bin/codeflow.exe; PATH manual se desejado |
| Debian/Ubuntu CLI | codeflow-atlas_0.1.0_amd64.deb | Núcleo e comando codeflow em /usr/bin |
| Debian/Ubuntu desktop | codeflow-atlas-desktop_0.1.0_amd64.deb | Componente adicional; codeflow-atlas no menu de aplicativos |
| Linux portátil | CodeFlowAtlas-0.1.0-linux-x64-desktop.tar.gz | Extrair e executar bin/codeflow-atlas ou bin/codeflow |
| Linux portátil CLI | CodeFlowAtlas-0.1.0-linux-x64-cli.tar.gz | Extrair e executar bin/codeflow |
| Linux AppImage | CodeFlowAtlas-0.1.0-linux-x64.AppImage | Executável desktop; subcomando cli |
| Winget | Manifesto do Setup | Gerar localmente; publicar após aprovação pública/licença |

Os pacotes finais incluem Node, Python, o frontend e as dependências do Atlas.
Tk/CustomTkinter são incluídos no componente desktop. Não há instalação de
Node, Python, Tk, pnpm, pip ou acesso à rede no destino para executar o Atlas.
Linux requer kernel/glibc compatíveis (baseline Node glibc 2.28) e bibliotecas
fundamentais do sistema; a GUI requer sessão X11/XWayland e bibliotecas
X11/fontconfig. O DEB declara dependências de bibliotecas do SO, não runtimes
Python/Node/Tk. AppImage sem FUSE: `--appimage-extract-and-run`.
O navegador padrão é necessário para visualizar o grafo. Os builds são
candidatos privados, não releases públicas; ver [status e gates](docs/28-progress.md)
e [detalhes da distribuição](docs/26-distribution.md).

**Windows:** executar Setup e selecionar tipo de instalação. Abra novo
terminal para usar `codeflow doctor --json` e `codeflow index .`.

**Linux DEB:**

```sh
# CLI apenas
sudo apt install ./codeflow-atlas_0.1.0_amd64.deb
# Desktop + CLI (ambos os arquivos locais)
sudo apt install ./codeflow-atlas_0.1.0_amd64.deb ./codeflow-atlas-desktop_0.1.0_amd64.deb
codeflow doctor --json
codeflow-atlas
```

**Linux portátil:** extrair e executar `./CodeFlowAtlas/bin/codeflow doctor`
ou `./CodeFlowAtlas/bin/codeflow-atlas`. Para PATH sem root, adicionar a pasta
bin extraída ao PATH do shell, ou criar link em ~/.local/bin (não automático).

**AppImage:** `chmod +x CodeFlowAtlas-0.1.0-linux-x64.AppImage`, executar o
arquivo para desktop ou `./CodeFlowAtlas-0.1.0-linux-x64.AppImage cli doctor`.
Sem FUSE, usar `--appimage-extract-and-run cli doctor`.

**WinGet (preparação, não publicação):** gerar o manifesto com os valores reais e aprovados de INSTALLER, INSTALLER_URL, WINGET_ID, PUBLISHER, LICENSE e WINGET_OUTPUT.\n\n```sh\nmake winget-manifest INSTALLER=dist/release/windows/release/CodeFlowAtlas-Setup-0.1.0-win-x64.exe INSTALLER_URL=URL_HTTPS_DO_RELEASE WINGET_ID=Publisher.Package PUBLISHER=EDITOR_APROVADO LICENSE=LICENCA_APROVADA WINGET_OUTPUT=winget.yaml\nwinget validate --manifest winget.yaml\n```\n\nDepois de publicar, a opção CLI pode ser passada via `winget install --id ID_APROVADO --custom \"/TYPE=cli /TASKS=addpath\"`. Não há publicação automática.\n\nUse SHA256SUMS.txt para conferir integridade. Assinatura digital, distribuição
pública e Winget ainda dependem de aprovação e gates.

## ZIP legado de desenvolvimento (runtimes externos)

Consulte [distribuição Windows/Linux](docs/26-distribution.md) para gerar, instalar e validar o ZIP pré-compilado, sem build no destino. Licença e distribuição pública ainda dependem de aprovação. Para abertura gráfica, use Atlas.pyw no Windows ou sh atlas-gui no Linux após a instalação.

## Desenvolvimento — índice estático experimental

Pré-requisitos: Node.js 22.13+ (linha 22), Python 3.11–3.13. Use pnpm 10.20.0 sem instalação global:

```sh
npx --yes pnpm@10.20.0 install --frozen-lockfile
npx --yes pnpm@10.20.0 check
node apps/cli/dist/main.js doctor --json
node apps/cli/dist/main.js index fixtures/mixed
node apps/cli/dist/main.js index fixtures/mixed --json
```

O comando index produz um resumo; --json retorna o grafo. Por padrão não persiste; --cache <diretório> habilita SQLite local fora do projeto, conforme [snapshots e cache](docs/15-snapshot-cache.md). Use search para localizar símbolos e flow/path/cfg para explorar resultados, conforme [consultas do grafo](docs/14-graph-query.md). Exit 4 representa resultado parcial (por exemplo, arquivo inválido ou runtime Python indisponível). O JSON contém nomes e localizações potencialmente sensíveis. Veja [cobertura experimental](docs/10-static-index-preview.md). Licença e distribuição pública ainda não definidas.
