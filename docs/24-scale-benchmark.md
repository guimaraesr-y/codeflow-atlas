# 24 — Benchmark de escala

Executar build e node benchmarks/scale.mjs 1000 5 / node benchmarks/scale.mjs 10000 5. Smoke: 100 arquivos, uma repetição. Fixture gerada somente em pasta temporária própria: metade TS, metade Python, ~100 LOC/arquivo (tabela literal e função), cadeias de chamadas de fanout baixo. Não é corpus representativo de frameworks. Mede cold sem cache, fases, construção do índice de consulta, 100 buscas/vizinhanças, mediana/p95, cache warm/edição/full até 1k com equivalência de snapshot. Não contabiliza geração no cold. RSS máximo reportado é apenas do processo driver, não agregado; gate de memória do Q ainda não medido. Resultado parcial explícito; não conta como sucesso. Cinco repetições exigidas para gate formal; uma execução é sondagem. 10k incremental ainda não medido. Sem alteração do workspace real ou dependências do alvo.

## Baseline H4RYAN (2026-12-09)
Windows x64, Ryzen 5 5600G, 12 threads, 28562 MiB RAM, Node v22.23.2, Python 3.13.6. 1k/99400 LOC: 5 runs 3465.75,3270.20,3176.38,3108.67,3049.39 ms; median 3176.38 ms, p95 3465.75 ms. Complete 2000 symbols/6800 edges/5000 controls. Cache first 3375.70 ms, warm 1614.39 ms, edit 2532.22 ms, full 3240.82 ms, equivalent. Search p95 2.38 ms, neighbors p95 0.17 ms. 10k/994000 LOC: single cold 27117.46 ms, complete 20000 symbols/68000 edges/50000 controls; discovery 12066 ms, TS 4576 ms, Python 9061 ms, integration/validation 1414 ms. Search p95 18.34 ms, neighbors p95 0.18 ms, query build 718.98 ms, driver peak after queries 575.26 MiB. Not aggregate RSS; 10k five runs and 10k incremental remain pending. No OS cache flush; no-cache means Atlas cache disabled. 76 tests passed.

## Search optimization (8f)
Same 10k corpus, one run, 100 samples: search median 2.49 ms, p95 3.46 ms (baseline 11.98/18.34 ms); query construction 950.54 ms (baseline 718.98 ms). Driver peak after queries 502.20 MiB. All 10k sources parsed, 20k symbols/68k edges/50k controls. 77 tests passed including independent ranking/pagination oracle. Single-run comparison, no guarantee of identical latency in other environments.

## Discovery optimization (8g)
Windows native canonical path resolution, without caching or removing containment/identity checks. 10k one-run cold 19297.79 ms, discovery 4946 ms versus 11406 ms in 8f. All 10k parsed, identical graph counts, zero diagnostics. Search p95 2.79 ms, neighbors p95 0.12 ms, driver peak 510.41 MiB after query construction. 78 tests passed including Unicode and junction replacement regression; full Edge smoke and dependency audit passed. Linux uses unchanged resolution path. No aggregate RSS claim.

## 8h: repeated 10k and sampled process-tree memory
Run python benchmarks/memory.py 10000 --runs 5 after build. Independent node driver per run, Windows Toolhelp + working set / Linux proc VmRSS, approximate 100ms interval, shared pages may be counted twice and short peaks may be missed. 10k cold ms: 19111.15,18918.90,19471.93,19222.93,18914.17; median 19111.15, p95 19471.93. Sampled aggregate MiB: 597.66,598.98,643.59,679.77,644.95; median 643.59, max 679.77. All complete, 20000 symbols,68000 edges,50000 controls, zero diagnostics; no unavailable process samples across 1514 samples. Same H4RYAN environment as baseline. Includes fixture generation/query memory, not just analysis; no OS cache flush. To measure 10k cache: python benchmarks/memory.py 10000 --cache. Linux sampler not executed here. Not a universal performance guarantee.

10k cache baseline (8h, one run): initial 21131.07 ms, warm 10431.42 ms, one TS edit 12926.14 ms, full 18267.42 ms; Python partition reused, snapshot ID equivalent. Aggregate sampled max 1628.82 MiB across whole benchmark including multiple live graphs. Incremental 3s gate NOT met. Staged UI reindex in 8i reuses partitions but does not claim the fine-grained latency gate.

## 8l: built browser layout benchmark (H4RYAN, 2026-12-10)
200 nodes / 500 edges RIGHT: 844.1,644.3,697.8,713.5,684.7 ms; median 697.8 ms, p95 844.1 ms. DOWN 40 nodes/114 edges: 442.2,403.8,356.5,361.9,408.2 ms; median 403.8 ms, p95 442.2 ms. Includes worker startup/IPC, excludes React rendering and pan/zoom. 201 nodes rejected. UI fallback at 2s. 82 tests and Edge smoke passed.

## 8o: exact snapshot reuse
10k single run, H4RYAN Windows: cold 18895.60ms, first cache 21097.35ms, warm 5393.74ms (prior baseline 10431.42ms), one TS edit 12023.26ms, full 18339.46ms, snapshot equivalent. Fresh secure discovery alone 4579ms in cold run; 3s incremental gate not met. Snapshot fast path only for unchanged input, not changed partitions or browser reindex. Driver peak 1646.82MiB during cache benchmark; not aggregate RSS.

## 8x — perfil incremental por fase e operação SQLite

Novo callback opcional de progresso para indexWithCache; wrapper de benchmark mede operações sem modificar o contrato de segurança, persistência ou invalidação. Executar node benchmarks/scale.mjs 10000 1 --cache.

H4RYAN, Windows, Node 22.23.2, Python 3.13.6; uma execução. 994.000 LOC, 10.000/10.000 parsed, 20k símbolos, 68k edges, 50k controls, zero diagnósticos. Cold 20.529,80 ms, primeira publicação 22.545,89 ms; unchanged 6.168,22 ms (discovery/fingerprint 4.547 ms, readIndex 1.608,71 ms, sem escrita). Uma edição TS: 14.046,50 ms; full após edição 21.534,58 ms; snapshots equivalentes. Python reutilizado. Driver peak durante sequência inteira 1.399,12 MiB, não agregado.

Edição: discovery/fingerprint 4.321 ms; partição TS 5.117 ms; leitura/verificação Python 731 ms (294,45 ms leitura/decodificação SQLite); integração/sort 113 ms; validação e montagem 1.620 ms; publicação 2.144,24 ms. Tempos de fase aproximados por diferenças dos eventos; operações SQLite dentro das fases, não somar duas vezes. Comparação com 8o: warm 5.393,74 -> 6.168,22 ms e edit 12.023,26 -> 14.046,50 ms; sondagens únicas com versões distintas, não prova de regressão causal. Ainda longe do gate 3s. Próxima hipótese: particionar grafo de dependências com invalidação conservadora; reduzir trabalho de descoberta e serialização só se preservar equivalência e contenção. Sem confiar apenas em mtime, sem desativar hash/verificações. Nenhum claim de otimização incremental neste PR.

## 9a - Publicacao com referencias de particao

H4RYAN Windows, Node 22.23.2/Python 3.13.6, 10k/994k LOC, uma execucao. 10.000/10.000 parsed, 20k simbolos, 68k edges, 50k controls, sem diagnosticos. Cold 21.936,45 ms, primeira publicacao 22.304,58 ms, unchanged 6.189,87 ms, uma edicao TS 13.619,48 ms, full apos edicao 20.964,33 ms, snapshot equivalente. Publicacao edit 2.034,96 ms (anterior 2.144,24 ms); particao Python retida por digest, TS materializada. Discovery/fingerprint 4.504 ms; TS 5.156 ms; reutilizacao Python 631 ms; integracao 97 ms; validacao/montagem 1.197 ms. Driver peak da sequencia 1.714,77 MiB, nao agregado. Execucoes isoladas, sem prova de ganho estatistico; principal custo ainda discovery + reanalise TS, meta 3s nao atendida. Beneficio concreto: sem copiar fatos Python pela IPC e sem reserializar/upsert da particao intacta.

## 9c - Benchmark seletivo Python

node benchmarks/python-selective.mjs 1000: H4RYAN Windows Node 22.23.2/Python 3.13.6, uma execucao sintetica favoravel com 900 arquivos isolados e 100 arquivos em namespace conectado. Primeira publicacao 2.680,88 ms. Edicao isolada: 1.528,76 ms versus full sem cache 2.170,82 ms, 899/1000 arquivos reaproveitados. Edicao no namespace conectado: 1.502,75 ms versus full 2.135,55 ms, 900/1000 reaproveitados. IDs de snapshot identicos aos full correspondentes. Comparacao de caminhos distintos (full sem publicacao), nao mediana/p95 nem ganho estatistico. Nao extrapolar para monorepos densamente conectados ou meta 3s/10k.

## 9d - Reuso de componentes Python

H4RYAN Windows Node 22.23.2/Python 3.13.6, mesmo benchmark seletivo de 1000 fontes, uma execucao. Primeira publicacao 2637.77 ms; edicao isolada 1497.81 ms vs full sem cache 2192.20 ms (999/1000 reaproveitados); edicao conectada 1565.19 ms vs full 2247.58 ms (900/1000 reaproveitados). IDs de snapshot equivalentes. Comparacao controlada de caminhos distintos, nao p95, nem prova de ganho entre versoes. Meta 3s/10k ainda aberta.

## 9e - Reuso de componentes TypeScript

H4RYAN Windows Node 22.23.2/Python 3.13.6, node benchmarks/scale.mjs 10000 1 --cache. 994000 LOC, 10000/10000 parsed, 20000 simbolos, 68000 edges, 50000 controls, zero diagnosticos. Cold 20659.86 ms, primeira publicacao 22852.36 ms, unchanged 6074.32 ms, uma edicao TS 11650.14 ms, full apos edicao 20271.22 ms, snapshots equivalentes. 4990/5000 TS reaproveitados, particao Python retida integralmente. Discovery/fingerprint 4693 ms, TS 2860 ms, Python 704 ms, integracao 95 ms, validacao/montagem 1332 ms, publicacao 1965.97 ms. Driver peak 1739.28 MiB na sequencia inteira, nao agregado. Uma execucao sintetica, sem inferencia estatistica entre versoes; meta 3s/10k continua aberta.

## 9f - Microbenchmark de descoberta

node benchmarks/discovery.mjs 10000 5, H4RYAN Windows Node 22.23.2. 100 diretorios, 10000 fontes sinteticas. Baseline 4814.59,4211.38,4165.55,4144.52,4108.17 ms (mediana 4165.55; p95 4814.59). Apos buffering, hash one-shot e decoder reutilizado: 4758.62,4036.21,4101.95,3995.35,4700.57 ms (mediana 4101.95; p95 4758.62). Mesmo workload, diferentes diretorios temporarios; variacao de I/O impede afirmar ganho estatisticamente significativo. Todas as fontes foram relidas/hash verificadas em cada rodada. Nenhum check de seguranca removido; ctime adicional. Validacao de fatos do worker agora ocorre em uma unica passagem estrita; cache, merge e grafo final continuam validados. Gate 3s/10k aberto.

## 9h - Benchmark consolidado 9f-9h

H4RYAN Windows Node 22.23.2/Python 3.13.6, node benchmarks/scale.mjs 10000 1 --cache. 994000 LOC, 10000/10000 parsed, 20000 simbolos, 68000 edges, 50000 controls, zero diagnosticos. Cold 19399.41 ms, primeira publicacao 21435.92 ms, unchanged 5496.26 ms, edicao TS 10591.24 ms, full apos edicao 18380.76 ms, snapshots equivalentes. 4990/5000 TS reaproveitados, Python retido integralmente. Discovery/fingerprint 4178 ms, TS 2347 ms, Python 769 ms, integracao 79 ms, validacao/montagem 1220 ms, publicacao 1998.53 ms. Driver peak 1720.97 MiB, nao agregado. P95 busca 3.98 ms e vizinhanca 0.14 ms (100 amostras cada). Comparacao observacional com 9e, uma execucao por cenario, sem atribuicao causal por otimizacao. Meta incremental 3s/10k nao cumprida.
