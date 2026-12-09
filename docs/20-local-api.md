# 20 — API local (6a)

Fastify fixado no lockfile. CLI open PATH [--cache DIR] indexa a raiz canônica antes de abrir porta aleatória em 127.0.0.1. Imprime URL de sessão de uso único (fragmento, não query); mantenha privada. Ctrl+C fecha. Ainda sem autoabertura de navegador, UI completa ou jobs assíncronos.

POST /v1/session: token aleatório 256 bits, consumo único, cookie separado HttpOnly/SameSite Strict. Host exato, Origin exato para mutações, header X-Atlas-CSRF, sem CORS, rejeição de Fetch Metadata cross-site/same-site, logs de requisição desativados, CSP, no-store e nosniff. Cookie HTTP loopback não é isolado por porta; processos locais maliciosos e navegador comprometido não fazem parte da garantia. URL inicial sem dados do workspace; cliente remove fragmento depois de capturá-lo.

GET /v1/workspaces/current; /v1/search, /v1/entries; POST /v1/graph/query (neighbors/path/files); GET /v1/symbols/:id, /v1/symbols/:id/cfg, /v1/snapshots/:id/diagnostics, /v1/source/:fileId. Requisições com snapshotId explícito, 409 stale; schema estrito, body <=32 KiB, limites de consulta do motor. Não aceita raiz arbitrária. Fonte exclusivamente por ID indexado, path relativo e identidade verificados, hard exclusions, sem links, leitura boundedRead e SHA-256 atual; mudança retorna 409. Risco residual de TOCTOU, não sandbox. Fonte enviada como JSON, máximo 2 MiB.

Testes HTTP reais de bootstrap, sessão, Host/Origin/CSRF, stale, limites, IDs, schema e source; validação em Windows/Linux. A API tem snapshot imutável durante sessão; reindexação, SSE/cancelamento, views/export, browser UI e hardening de concorrência ficam pendentes. Sem exposição de rede externa ou execução do projeto analisado.
