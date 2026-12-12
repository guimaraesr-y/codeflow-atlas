# 08 — Roadmap e autorização

**IMPLEMENTATION_APPROVED.** Aprovação explícita registrada em 2026-12-08. Ciclo 1 concluído e mergeado no PR #1 (d0fd35e), CI Windows/Linux verde. Ciclo 2a concluído (PR #2, 5907b45). Ciclo 2b mergeado (PR #3, 229f424): resolução por projeto e worker isolado. Ciclo 3a mergeado (PR #4, de13fa2): índice Python no mesmo grafo. Ciclo 3b mergeado (PR #5, 8de4b69): CFG local experimental das três linguagens. Ciclo 4a mergeado (PR #6, 9a1e447): motor de consultas em memória e CLI. Ciclo 4b mergeado (PR #7, 63983a2): SQLite opt-in e incremental conservador por linguagem. Invalidação fina e watcher ficam para hardening, sem remover gates de equivalência e desempenho. Ciclo 5a mergeado (PR #8, 97aba7b). Ciclo 5b mergeado (PR #9, 0b872ba): adaptadores Python. Ciclo 5c mergeado (PR #10, cd86fcf): contratos HTTP. Ciclo 5d entrega catálogo de entradas e modo integrações (docs/19-entry-catalog.md). Eventos/brokers e cobertura avançada de frameworks permanecem pendentes. Lacunas registradas para hardening. Veja docs/10-static-index-preview.md e docs/11-project-resolution.md.

| Ciclo | Entrega | Gate |
| --- | --- | --- |
| 0 | Especificação, README, AGENTS e revisão | Aprovação registrada |
| 1 | Monorepo, contratos, CLI mínima, CI Windows/Linux, fixtures | Ambiente reproduzível |
| 2 | Discovery segura, JS/TS símbolos/imports/chamadas, diagnósticos | A-01 a A-15 aplicáveis; oracle |
| 3 | Python worker, escopos, imports, métodos, CFG das linguagens | Protocolo, parcial e testes |
| 4 | SQLite, consultas, snapshots, incremental, cache | G-01 a G-07, equivalência full |
| 5 | Adaptadores, fronteiras, entradas, cross-language | Evidências e negativos |
| 6 | API loopback e UI busca→fluxo→fonte; layout/agrupamento | E2E, segurança |
| 7 | Modos completos, recortes, exportação, controle/impacto, acessibilidade | P/U rastreados |
| 8 | Hardening, benchmarks, empacotamento, docs de usuário | Q/S completos, RC |
| 9 | Auditoria transversal e correções; instalação limpa e demo | Aceite final e release |

Ajustes de sequência por ADR permitidos após aprovação sem remover gates; CLI funcional antes da UI. Nenhum merge com gate crítico falho.

## Entrega final

V1 instalável Windows/Linux; CLI, web local, docs de instalação/uso, catálogo de cobertura, demo sintética JS/TS/Python, benchmarks reproduzíveis, matriz de testes e limitações. Sem depender do PC do desenvolvedor. Não publicar pacote/serviço ou alterar visibilidade/licença sem autorização.

## Aprovação

- Revisão proposta: v0.1 (2026-12-08).
- Aprovação: explícita pelo proprietário em 2026-12-08.
- Implementação: PRs #1-61 integrados (d27f169); ciclo 9g: oracle TypeScript real com 107 chamadas anotadas no ufo e correcao do resolver implicito; ciclo 9h: validacao relacional de fatos ja validados e republicacao identica sem parse duplicado. Pendentes: granularidade Python para inventario alterado, componentes JS/TS com projetos/configs, meta 3s/10k, mixins, oracle >=200 sites por linguagem (TypeScript real iniciado), auditorias manual e final. Distribuição Windows retomada em 2026-12-12. Ver docs/28-progress.md e docs/26-distribution.md; qualidade e auditoria continuam abertas.
- Pendências não bloqueantes de revisão: marca definitiva, licença/distribuição, versões e driver SQLite a validar no ciclo adequado.
