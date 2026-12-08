# 09 — ADRs propostas

Decisões v0.1 sujeitas à aprovação do proprietário.

| ADR | Decisão e alternativa | Tradeoff |
| --- | --- | --- |
| D-01 | Local-first CLI + browser vs SaaS/extensão IDE | Privacidade e portabilidade; instalação local. |
| D-02 | Núcleo TS + Python worker vs parser universal | Semântica por linguagem; dois runtimes. |
| D-03 | Compiler API + ast/symtable vs regex ou Tree-sitter único | Melhor base semântica; dispatch dinâmico limitado. Tree-sitter pode ser fallback futuro. |
| D-04 | SQLite + adjacency vs Neo4j/Postgres | Sem serviço; validar escala com benchmarks. |
| D-05 | React Flow + ELK worker vs Mermaid como canvas | Interatividade; Mermaid para exportar. |
| D-06 | Grafo canônico + evidências vs diagramas diretos | Consultas/export consistentes; contrato rigoroso. |
| D-07 | Estática conservadora sem IA/execução | Reprodutível; lacunas explícitas. |
| D-08 | Snapshots imutáveis + incremental vs mutação direta | Consistência e rollback; retenção limitada. |
| D-09 | Framework adapters internos vs plugins do alvo | Extensibilidade sem execução externa. |
| D-10 | Repo privado sem licença explícita vs publicação | Proprietário decide distribuição. |
| D-11 | Fluxo focado expansível vs grafo global | Clareza; global agregado continua possível. |

Nova ADR: contexto, alternativas, decisão, tradeoffs, segurança, migração, evidência quando aplicável e status. Mudanças de objetivo, privacidade, publicação, custo ou precisão exigem aprovação explícita; ajustes dentro do escopo aprovado seguem ciclo normal.
