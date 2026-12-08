# 04 — Arquitetura

Monorepo TypeScript, Node.js LTS compatível + pnpm workspaces; Python worker 3.11+ (matriz 3.11–3.13 inicialmente). React + Vite + React Flow, ELK.js em worker; SQLite local (driver a validar Windows/Linux), FTS se disponível, Zod, Fastify. Fixar versões e lockfiles no primeiro ciclo aprovado. Sem Docker obrigatório, banco remoto ou serviço pago.

```mermaid
flowchart TB
 CLI --> Core[Workspace / index orchestrator]
 UI[React UI] --> API[Loopback API]
 API --> Core
 Core --> TS[TS compiler adapter]
 Core --> PY[Python worker]
 TS --> Graph[Canonical graph]
 PY --> Graph
 Graph --> DB[(SQLite snapshots)]
 API --> DB
 UI --> Layout[ELK worker]
```

## Estrutura planejada

```text
apps/{cli,server,web}/
packages/{contracts,core,analyzer-ts,graph-store,frameworks,query}/
workers/python/
fixtures/
tests/e2e/
benchmarks/
docs/
```

Core coordena descoberta, snapshot, cancelamento; analyzers retornam fatos/diagnósticos, não persistem diretamente; frameworks refinam fatos; query independente da UI. Python subprocesso controlado, protocolo JSON Lines versionado (requestId, protocolVersion, operation, payload); stdout exclusivo, stderr sanitizado; timeout, encerramento, nenhum comando executável.

## CLI proposta

- codeflow open <path>: servidor local e browser.
- codeflow index <path> [--full] [--json]
- codeflow search <query> --workspace <path>
- codeflow flow <symbol-id> --workspace <path> --direction both --depth 3
- codeflow path <from-id> <to-id> --workspace <path>
- codeflow export <symbol-id> --workspace <path> --format json|mermaid|svg --output <file>
- codeflow doctor: versões/limites/integridade, sem segredos.
- codeflow cache clear <path>: cache próprio, confirmação ou --yes.

Exit codes: 0 sucesso, 2 uso inválido, 3 fatal, 4 parcial, 5 cancelado. JSON stdout, progresso stderr; não sobrescrever exportação sem --force.

## API v1 local

GET /v1/workspaces/current; POST /v1/index; GET/DELETE /v1/jobs/:id; GET /v1/jobs/:id/events (SSE); GET /v1/snapshots/:id/diagnostics; GET /v1/search; POST /v1/graph/query; GET /v1/symbols/:id; GET /v1/symbols/:id/cfg; GET /v1/source/:fileId; CRUD /v1/views; POST /v1/export. Workspace fixado pelo CLI; API não aceita caminho arbitrário. Erros tipados, paginação, limites. Fonte retorna conteúdo atual apenas se hash corresponde, senão 409 stale.

## Cache incremental

Manifesto hash de conteúdo/config/versões. Invalidar arquivo e dependentes reversos (transitivos quando necessário), inclusive imports antes não resolvidos; mudanças de config/dependência podem exigir full. Incremental equivale a full. Watcher debounce, rename/delete, fallback manual. Uma escrita por workspace; leitura no snapshot anterior; publicação transacional, rollback em falha/cancelamento. Retenção limitada; cache fora do alvo; não persistir fonte integral por padrão. Índices adjacency/path/symbol/kind; não enviar grafo inteiro ao browser.

[React Flow — Auto layout](https://reactflow.dev/examples/layout/auto-layout): layout em worker, orçamento de renderização e cancelamento de layouts obsoletos. Avaliar dependências por licença, manutenção, tamanho, vulnerabilidades e portabilidade.
