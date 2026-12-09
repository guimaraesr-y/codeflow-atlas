# 21 — Interface web (6b)

Build React/Vite/React Flow servido pelo mesmo Fastify loopback. O servidor serve exclusivamente HTML e assets de build próprios, nunca paths do workspace. Bootstrap no fragmento, removido antes de POST /v1/session. Requisições autenticadas e sem rede externa. CLI open PATH imprime URL local; abrir manualmente no navegador.

Catálogo de entradas e busca (50 resultados iniciais), seleção de raiz, fluxo limitado, modo calls/dependencies/integrations, direção e profundidade, pan/zoom/fit/minimap, inspector de nó e relações, texto alternativo navegável, estado de atualização sem apagar o grafo e mensagens de erro. Tema escuro/claro; layout responsivo. Linhas sólidas resolved e tracejadas demais estados, com rótulo explícito. Layout inicial em colunas por distância, não ELK ainda.

Fonte detalhada, seleção de arestas, layout worker, reindexação, paginação completa, filtros adicionais, histórico e saved views ficam em próximos recortes. Sem promessa de WCAG integral até auditoria. Smoke no browser real é separado de CI unitário; usa Playwright Core e navegador instalado, sem instalação global.
