# 02 — Motor de análise

Descoberta segura → parse → símbolos/escopos → imports/exports → resolução → adaptadores → grafo → diagnóstico → publicação atômica. Falhas isoladas não abortam tudo; nunca executar o alvo.

| ID | Regra |
| --- | --- |
| A-01 | .js/.jsx/.mjs/.cjs/.ts/.tsx/.mts/.cts/.py; .d.ts fornece tipos, não corpos. |
| A-02 | Respeitar .gitignore e exclusões: .git, node_modules, .venv, venv, dist, build, caches, gerados; testes indexados e filtráveis. |
| A-03 | Parse estrutural; regex apenas apoio, nunca fonte única de relação semântica. |
| A-04 | Indexar módulos, classes, funções, métodos, construtores, arrows, closures e escopos; separar overload de implementação. |
| A-05 | Resolver chamada por binding e escopo, aliases, reexports e imports relativos; homônimos não são o mesmo alvo. |
| A-06 | Métodos por tipo/instância comprovável; polimorfismo com candidatos explícitos. |
| A-07 | DI, callbacks, decorators, reflection, monkey patching, eval, higher-order e imports dinâmicos não geram alvo certo sem prova. |
| A-08 | Async, await, callback e registro de evento distintos; await não significa sincronismo global. |
| A-09 | Classe não executa automaticamente; instanciar aponta para construtor; membros são estruturais. |
| A-10 | Recursão e ciclos permitidos, expansão com visitados/limite. |
| A-11 | Bibliotecas externas como fronteiras; sem análise profunda de dependências por padrão. |
| A-12 | Erro de parse gera diagnóstico e recuperação segura; não fabricar AST ou manter aresta obsoleta como atual. |
| A-13 | Alvo desconhecido vira fronteira com expressão e localização do sítio, sem definição inventada. |
| A-14 | Não inferir sequência temporal entre branches, eventos ou concorrência pela posição textual. |
| A-15 | Separar dependências de tipo, imports runtime potenciais e chamadas. |
| A-16 | CFG local com entry/exit, if/else, switch/match, loops, break/continue, return/raise/throw, try/catch/except/finally, short-circuit, chamadas e constructs não suportados explícitos. |
| A-17 | Cross-language exige evidência de contrato: método HTTP + caminho + host/serviço configurado ou tópico + broker/namespace. Correspondência parcial é candidata; ausência de contrato não liga fluxos. |
| A-18 | Propagação limitada de atribuições simples, aliases, retorno tipado, DI explícita; motivo e orçamento documentados. |
| A-19 | Preservar cada sítio de chamada; agregação não descarta evidência. |

## JS/TS

TypeScript Compiler API, Program e TypeChecker; ler tsconfig/jsconfig, project references, paths, package exports/workspaces com resolução contida na raiz. ESM e CommonJS estático (require literal, module.exports), JSX/TSX, funções, classes e arrows; import dinâmico literal é dependência potencial. JS sem config: projeto sintético allowJs. Não executar loaders/plugins/bundlers. Dependências sem tipos ficam desconhecidas.

## Python

Worker com ast, symtable e tokenize; raízes configuradas (inclusive src/), namespaces, imports relativos, aliases, escopos, self/cls, anotações, async, decorators. Inferência simples de construção/atribuição. Nunca importar módulos do alvo, introspecção runtime ou setup.py. getattr, atributos arbitrários e imports calculados ficam candidatos/desconhecidos. Sintaxe incompatível gera diagnóstico.

## Adaptadores V1

| Família | Padrões verificáveis |
| --- | --- |
| Express | app/router HTTP e montagem estática |
| NestJS | Controller, decorators HTTP, módulos/providers e DI explícita |
| Next.js | App Router, Pages API, páginas por convenção, fronteira server/client |
| React | JSX e handlers explícitos; render e callback não são chamadas comuns |
| Django | urlpatterns path/re_path, include resolvível, views, CBVs; ORM como fronteira |
| FastAPI / Flask | Decorators, routers/blueprints estáticos |
| Celery | task, delay/apply_async com alvo reconhecido |
| Genérico | main, CLI, raízes manuais, HTTP/filas por APIs conhecidas |

Adaptadores internos versionados, detecção por import real ou convenção verificável, testes positivos/negativos, prefixos dinâmicos desconhecidos. Não supor middleware ou lifecycle fora dos padrões.

## Estados

resolved = alvo estático identificado (não garante execução); inferred = candidato plausível com motivo; ambiguous = múltiplos candidatos sem eleger arbitrariamente; unresolved = expressão sem alvo; external = fronteira externa sem definição fictícia. CFG não prova satisfatibilidade nem trace runtime.

Referências: [Compiler API](https://github.com/microsoft/TypeScript/wiki/Using-the-Compiler-API), [ast](https://docs.python.org/3/library/ast.html), [symtable](https://docs.python.org/3/library/symtable.html).
