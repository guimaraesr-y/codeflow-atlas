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

## D-12 - Cache por entradas efetivas do worker Python (9b)

Status: implementado no escopo incremental aprovado, condicionado aos gates. O worker Python recebe apenas fontes Python descobertas, nao JSON de projetos. A chave antiga invalidava ambas as linguagens por qualquer configuracao JSON. Decisao: separar a chave Python com namespace python-input-v2, raiz, versao do motor, runtime, limites e manifesto de fontes (bytes/path/linguagem). TS conserva todos os JSON por causa do host virtual e extends. Fingerprint do snapshot e hash global de config continuam completos, integracoes sao recomputadas sempre que o fingerprint muda; descoberta/hash completos e verificacoes de integridade preservados. Ignorados, adicao, renomeacao, exclusao, runtime e limites continuam invalidando quando alteram entradas. --full ignora cache. Sem migracao de schema, a chave Python anterior simplesmente deixa de coincidir na proxima indexacao alterada; snapshots historicos permanecem. Alternativa: invalidar ambas sempre, mais simples mas redundantemente caro. Nao altera a semantica de resolucao, privacidade ou precisao. Invalidação por arquivo ainda nao implementada.
