# 07 — Qualidade e aceite

Números abaixo são metas, não resultados medidos. Registrar hardware, OS, versões, cache e comandos; publicar mediana e p95 quando aplicável.

| ID | Gate |
| --- | --- |
| Q-01 | Fixtures com oracle manual por sítio: imports, aliases, reexports, shadowing, monorepo, herança, DI, callbacks, async, recursão, dinâmico, syntax errors. |
| Q-02 | Precisão de resolved ≥ 98% e recall ≥ 90% em chamadas estaticamente resolvíveis anotadas, por linguagem, mínimo 200 sítios cada (incluindo negativos); reportar estados e cobertura geral separadamente. |
| Q-03 | Nenhum alvo inventado ou chamada dinâmica sem prova marcada resolved em fixtures adversariais. |
| Q-04 | CFG golden por construct, incluindo finally, retorno/throw, short-circuit; lacunas explícitas. |
| Q-05 | Incremental = full normalizado após edição, rename, delete, config e import antes não resolvido. |
| Q-06 | Testes de symlink, junction, traversal, secrets, scripts, XSS, origem externa, snapshot mismatch, cancelamento, arquivo enorme; zero execução do alvo. |
| Q-07 | Playwright: abrir, buscar rota, navegar fluxo, filtrar, fonte, salvar, exportar, reindexar, recuperar parcial. |
| Q-08 | Instalação limpa Windows/Linux; Unicode, CRLF, espaços, case, paths longos. |
| Q-09 | 100% invariantes testadas; cobertura ≥ 85% linhas, ≥ 75% branches em core/query/resolution; não excluir lógica crítica. |
| Q-10 | Lint/typecheck/test verdes, vulnerabilidades críticas mitigadas, docs/schema coerentes. |

## Benchmarks

Referência proposta: 4 núcleos lógicos disponíveis, 16 GB RAM, SSD, versões fixadas, sem rede. Fixtures sintéticas determinísticas mistas e dois repos públicos representativos fixados por commit/licença (seleção após aprovação).

| Cenário | Meta |
| --- | --- |
| 1k arquivos / ~100k LOC cold | ≤ 30 s |
| 10k arquivos / ~1M LOC cold | ≤ 180 s, RSS agregado ≤ 2 GiB |
| Editar 1 arquivo com fanout baixo em 10k | ≤ 3 s incremental |
| Busca e vizinhança depth 2 até 200 nós | p95 ≤ 250 ms |
| Canvas 200 nós / 500 edges | layout ≤ 2 s, pan/zoom responsivo |
| Cancelamento | UI reconhece ≤ 500 ms, worker encerra ≤ 3 s após escalonamento |

Cold: 5 execuções; queries ≥ 100 amostras; separar parse/resolução/persistência/layout. Stress 50k sem garantia de latência. Fanout alto pode exigir fallback documentado. Não mascarar regressões atualizando golden automaticamente.

Estratégia: unit por regra/schema, golden graph, integração CLI→workers→store, property tests de ciclos/paginação, E2E, incremental, fuzz e benchmark reproduzível. Revisar precisão, segurança, UX e distribuição antes do release.

## Baseline Q-09 (8p, H4RYAN Windows, Node 22.23.2)
pnpm coverage: 83 tests, selected compiled core/query/analyzer-ts JS modules aggregate 94.91% lines, 89.25% branches, 95.12% functions. query/index 96.05% lines / 86.46% branches; analyzer-ts/index 96.47% / 92.65%; core/index 97.04% / 95.40%. ts-worker 75% / 25%, python-runtime 96.55% / 72.73% remain below per-file targets. Native Node coverage of emitted JS, not Python or every UI path; 100% invariants not certified. No exclusions of selected critical runtime modules; test files excluded. Automated accessibility passed five UI states, manual review pending. Full Q-09 remains open.
