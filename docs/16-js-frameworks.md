# 16 — Frameworks JS/TS (5a)

Adaptadores internos sobre a AST e o checker já existentes, sem instalação ou execução do projeto. Entradas são SymbolNode kind=entry, com span real, atributos framework, entryType, method (quando aplicável), path, pathScope e qualificação lexical. Arestas handles, registers e callback_candidate são inferidas (não são chamadas diretas nem garantia de rota ativa). Funções continuam com os próprios CFGs e chamadas. Busca por nome, método/path e flow funcionam sem mudar o contrato.

| Framework | Recorte implementado | Limites |
| --- | --- | --- |
| Express | ESM default/namespace/named Router; receptor const inicializado por factory; métodos HTTP e caminhos literais; handlers e middleware identificáveis; app.use literal de router do mesmo arquivo, uma camada | Sem CommonJS, router importado, mount aninhado, app.route, arrays, regex e caminhos calculados; não comprova ordem de middleware, reachability ou prefixos externos |
| NestJS | Controller e Get/Post/Put/Patch/Delete/Head/Options/All importados de @nestjs/common, aliases/namespace, prefixos literais | Sem providers/DI, módulos, guards, global prefix, versionamento, arrays/objetos e metadata dinâmica; path controller-local |
| Next.js | Manifesto próximo com dependência next; App Router route.ts/js com funções/arrows exportadas por verbo; app/page e Pages Router estáticos com export default; Pages API ANY | Sem segmentos dinâmicos, route groups, slots, rewrites, basePath, runtime, reexports e configuração customizada |
| React | Componente JSX com binding direto e handler onX explícito em projeto com dependência react/next | Relações candidatas, não render real; sem lifecycle, hooks, propagação de props, server/client e HOCs |

## Evidências e segurança

Imports reais na AST e binding lexical, exclusão de imports type-only e aliases de módulos internos. Express receptor const, não apenas nome app/router; Nest usa decorators importados, não homônimos locais. Next/React usam manifesto como evidência de convenção, não confirmação de dependências instaladas. Arquivos de declaração, parse parcial, eval e configurações ambíguas não produzem entradas. Handler não resolvido gera fronteira explícita. Montagens candidatas preservam os sítios de registro; mesmo path em montagens distintas pode gerar entradas distintas. Limite de 1000 operações candidatas por arquivo, com diagnóstico de truncamento; orçamento global dos workers permanece.

Versão do motor index-0.6 invalida partições antigas. Escopo de caminhos é explícito; sem host/serviço configurado **não** há vínculo cross-language automático. Adapters Python, Celery, Nest DI, generic integrations e contratos HTTP/eventos seguem nos próximos recortes. O ciclo 5 não está integralmente encerrado.

## Uso

```sh
node apps/cli/dist/main.js search "POST /orders" --workspace /path/to/repo
node apps/cli/dist/main.js flow ENTRY_ID --workspace /path/to/repo --depth 3
```

Validação inclui positivos e negativos para factories, aliases, mounts, decorators, convenções, JSX, handlers desconhecidos e integração CLI até serviço em outro arquivo, sem dependência instalada. Relação inferida permanece diferente de chamada resolvida.
