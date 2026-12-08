# 14 — Consultas do grafo (4a)

## Entrega

GraphQuery, pacote independente da UI e armazenamento, valida/copia o grafo e cria índices de nós, fontes, CFG por proprietário e adjacência de entrada/saída. Respostas contêm snapshotId e snapshotStatus; os resultados são cópias e não podem alterar o índice. A CLI reindexava em memória por comando no ciclo 4a; veja [15 — Snapshots e cache](15-snapshot-cache.md) para o reaproveitamento introduzido em 4b.

| Operação | Comportamento |
| --- | --- |
| search | Busca tokens em nome, nome qualificado e path, ordenação determinística por relevância e ID; homônimos independentes; cursor associado a snapshot/query/linguagem. |
| flow | BFS por direção out/in/both, profundidade, raízes múltiplas na biblioteca; ciclos e sítios paralelos preservados. |
| path | Um caminho dirigido mínimo em número de arestas dentro dos filtros e limites. found, not_found_within_depth ou truncated; não é trace real. |
| cfg | Grafo intrafunção e cfgStatus sem misturar com relações de chamada. |
| files | Agrupamento de relações entre arquivos por origem, destino, tipo e resolução, com contagem, IDs e arestas originais/evidências; não inclui relações internas ao mesmo arquivo. |
| diagnostics | Paginação e filtro por severidade. |

## CLI

Todos os comandos recebem --workspace e produzem JSON. Copie os IDs retornados por search; --snapshot opcional rejeita consultas se o snapshot mudou.

```sh
node apps/cli/dist/main.js search createOrder --workspace fixtures/mixed
node apps/cli/dist/main.js flow SYMBOL_ID --workspace fixtures/mixed --direction both --depth 3
node apps/cli/dist/main.js path FROM_ID TO_ID --workspace fixtures/mixed
node apps/cli/dist/main.js cfg SYMBOL_ID --workspace fixtures/mixed
node apps/cli/dist/main.js files --workspace fixtures/mixed --mode calls
node apps/cli/dist/main.js diagnostics --workspace fixtures/mixed --severity warning
```

Flow/path/files: --mode calls|dependencies, --edge-kinds lista separada por vírgula, --resolutions lista, --language, --path-prefix, --exclude-tests, --exclude-boundaries, --max-nodes/--max-edges/--max-scanned. Search aceita --limit, --cursor e --language. Diagnostics aceita --offset e --limit. Defaults de fluxo: 200 nós, 500 arestas, 50k examinadas, profundidade 2 (path 20). Limites máximos: 1k nós, 5k arestas, 1M examinadas, profundidade 100. CFG limitado pelo analisador. Truncamento explicita motivo; não declara ausência de caminho se orçamento esgotado. Exit 4 para snapshot parcial, CFG parcial/indisponível ou truncamento; 2 entrada inválida; 3 falha fatal.

## Decisões e limites

- BFS explora as relações selecionadas, não faz fechamento induzido de todas as arestas entre nós da fronteira. Distância é número de arestas do recorte; não é tempo de execução.
- Chamadas candidatas aparecem por padrão e podem ser excluídas com filtro de resolução. Dependências e controle são modos distintos.
- Agrupamento retorna arquivos com relações entre si, não inventa relações para arquivos isolados. Contagens são do recorte retornado e são parciais quando truncado.
- Busca ainda percorre os símbolos em memória; índice SQLite/FTS, persistência, cache incremental, cursores de paginação de vizinhança e API ficam para 4b/6. Sem benchmark formal de latência.
- O cursor não é autenticação: serve para detectar mistura acidental de snapshot e consulta. O identificador de snapshot é verificado em comandos subsequentes quando --snapshot é fornecido.

## Validação

Testes incluem ranking e homônimos, paginação, snapshot incompatível, ciclos, sítios múltiplos, filtros, limite de nós/arestas/varredura, caminho mínimo e inexistente, isolamento de mutação, CFG, diagnósticos, agrupamento com evidência e integração CLI real.
