# 27 — Auditoria inicial em repositórios reais

Escolha neste ciclo: Express v5.1.0 (MIT) e Flask 3.1.2 (BSD-3-Clause). Clones de tags fixadas em diretórios temporários separados, sem instalar dependências, executar código do alvo, baixar submódulos ou alterar seus arquivos. A ferramenta verifica HEAD e git status antes/depois. Os repositórios não são redistribuídos no Atlas.

Commits:
- Express: https://github.com/expressjs/express/tree/cd7d4397c398a3f3ecadeaf9ef6ac1377bd414c4
- Flask: https://github.com/pallets/flask/tree/2c1b30d0503cfb064f1cb252e6614a06915a362a

Após build, apontar para clones limpos dos commits:

    node benchmarks/repository-audit.mjs EXPRESS_PATH cd7d4397c398a3f3ecadeaf9ef6ac1377bd414c4 createApplication
    node benchmarks/repository-audit.mjs FLASK_PATH 2c1b30d0503cfb064f1cb252e6614a06915a362a stream_with_context

H4RYAN Windows, Node 22.23.2, Python 3.13.6, Ryzen 5 5600G, uma execução sem cache por repo. Não é benchmark mediana/p95 formal.

| Métrica | Express | Flask |
|---|---:|---:|
| Arquivos elegíveis/parsed | 142/142 | 83/83 |
| Tempo total ms | 6124 | 3307 |
| Símbolos | 3205 | 1686 |
| Arestas | 39162 | 28182 |
| Controles | 19159 | 14652 |
| Calls/awaits/constructs resolved | 307 | 270 |
| Inferred | 73 | 657 |
| Unresolved | 10747 | 2418 |
| External | 0 | 579 |
| Diagnósticos | 1 EXCLUDED (info) | 1 EXCLUDED (info) |
| Evidências verificadas (hash + bounds da linha) | 100 | 100 |
| Busca + vizinhança depth 2 | createApplication: 4 nós/5 edges | stream_with_context: 13 nós/12 edges |

Checkout intacto em ambos, status complete. A cobertura é de arquivos elegíveis, não de chamadas. O número de relações não resolvidas revela lacunas de resolução em código real; CommonJS, mutação, dispatch dinâmico e dependências ausentes exigem avaliação específica, não promoção automática para resolved. A amostra de evidências verifica identidade dos bytes e bounds, não semântica do destino. Q-02 ainda exige oracle manual representativo de positivos/negativos por linguagem, Q-09 invariantes e cobertura por módulo; nenhuma alegação de 98% precisão/90% recall em repos reais. Próximos: classificar famílias de chamadas não resolvidas, anotar oracle independente, refinar resolução conservadora e medir custo de invalidação fina. TypeScript real ainda não incluído nesta amostra.

## 8u — CommonJS e chamadas internas (Express)

Mesmo clone fixado, H4RYAN, Windows, Node 22.23.2/Python 3.13.6; uma execução fresca anterior e posterior, sem cache Atlas, sem instalar dependências do alvo:

| Estado calls/awaits/constructs | Base 5859bfe | 8u |
|---|---:|---:|
| resolved | 307 | 303 |
| inferred | 73 | 712 |
| external | 0 | 1531 |
| unresolved | 10747 | 8581 |
| Internos (resolved + inferred) | 380 | 1015 |
| Total | 11127 | 11127 |
| Tempo ms | 4435 | 4594 |

142/142 fontes parsed, 3205 símbolos, 39162 arestas, 19159 blocos de controle e um diagnóstico informativo EXCLUDED permanecem. 100 evidências hash/bounds verificadas; checkout intacto antes/depois. Ganho de 635 destinos internos líquidos, 2166 não resolvidas a menos (20,15%). Quatro relações resolved foram reclassificadas; candidatos CommonJS são inferred, não garantia de execução. External identifica origem literal fora do workspace, não implementação nem chamada comprovada. A busca createApplication continua funcionando.

A-18: tabela conservadora de exportações CommonJS a partir de atribuições literais de nível superior (exports.nome, module.exports, module.exports.nome, exports=module.exports=valor, objeto simples); leitura require literal por variável ou destructuring, reexports e ciclos com limite de 8 passos. Rejeita alterações explícitas, atribuições condicionais/computadas/repetidas e escapes diretos de exports, require sombreado, configurações incertas e fontes parciais. Caminhos de diretório relativos com main/index.js apenas no host virtual e com contenção. Import fallback é inferred. Reclassifica chamadas de require de dependência não indexada como external. Nunca executa módulos, instala ou consulta o FS externo. Alias indireto, mixins, exports via variáveis, mutações intermodulares, getters, dispatch de objetos retornados e múltiplos fluxos de runtime ainda não são provados; não alegamos resolução completa. Oracle anotado inclui alvos esperados por linha e negativos; não substitui corpus manual de 200 sites por linguagem.

Bump ts-0.6/index-0.9 invalida snapshots/partições antigos na indexação nova. Histórico explícito continua acessível.
