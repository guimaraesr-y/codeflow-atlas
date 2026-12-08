# 10 — Índice estático experimental (ciclo 2a)

Registro histórico do ciclo 2a. Para capacidades posteriores, veja [11 — Resolução por projeto](11-project-resolution.md).

## Entrega

CLI index <path> [--json] constrói um snapshot em memória, com descoberta limitada, arquivos e diagnósticos, módulos, funções, classes, métodos, construtores, interfaces e types, imports/reexports e chamadas com evidência de arquivo, linha e coluna. Nunca executa o alvo. JSON explicita resolved, inferred, unresolved e external. Métodos por propriedade são candidatos, não certeza de dispatch.

## Cobertura e limites atuais

- JS/TS: ESM estático, aliases/reexports, CommonJS require literal, bindings lexicais, const alias simples, recursão, await direto, type-only imports, opções de tsconfig raiz e paths. Configs e fontes são lidas por host virtual; nenhum fallback de leitura para fora da raiz.
- Descoberta: .gitignore por diretório, hard exclusions de segredos/dependências/builds, links e junctions ignorados, limites de arquivo/bytes/diretórios, UTF-8. Não oferece sandbox OS; proteção de troca de caminhos best effort. Arquivos excluídos não entram no denominador dos sources; arquivos limitados antes da leitura geram aviso e snapshot partial.
- Python inventariado, não analisado. Snapshot dirty=true conservador até integração Git. Sem persistência, API, interface, CFG, frameworks, queries, cancelamento ou watcher ainda.
- Próximo recorte 2b: projetos aninhados, extends/references/includes/excludes, workspaces/package exports, CJS avançado, herança, referências, candidatos polimórficos, wrappers/DI e isolamento de parse. A-01 a A-15 não estão integralmente satisfeitas; Q-02 (oracle com 200 sítios/linguagem) e benchmarks ainda não realizados.
- Parse global usa TypeScript na mesma instância da CLI; exceção recuperável gera diagnóstico e descarta fatos não verificados. Isolamento por worker, deadline e quotas de memória/AST são pré-requisitos de release. Não usar como análise exaustiva de repositórios hostis.
- Resolved significa binding estático identificado, não execução comprovada. Código dinâmico, avaliação, atribuição complexa e runtime podem alterar destinos. Não usar o grafo como prova de execução ou segurança.

## Validação do recorte

Tests: oracle sintético de relações, chamadas múltiplas, shadowing, imports de tipo, alias, sintaxe parcial, mutation, eval, fronteiras, UTF-8, escape por junction e orçamento de entradas. CI Windows/Linux é gate de merge. Benchmarks de escala permanecem planejados.
