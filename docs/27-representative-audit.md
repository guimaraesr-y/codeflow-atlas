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

## 8v–8x — Aliases, objetos literais e oracle inicial

A-18 acompanha aliases const de namespace e membros até 8 símbolos, propagando escritas observadas no receptor para suas origens. A-19 considera objetos literais e factories síncronas não geradoras cujo corpo retorna um único objeto literal. Atribuições, escapes diretos por argumento, getters, spreads, chaves computadas e duplicadas bloqueiam candidatos de objetos. Alias indireto por atribuições arbitrárias, mutações via this, prototypes, mixins, escape intermodular e dispatch dinâmico não são completamente modelados. Todos os novos destinos continuam inferred. Versão ts-0.8/index-0.11.

Os dois repositórios fixados mantiveram contagens de chamadas do 8u: Express 303 resolved, 712 inferred, 1531 external, 8581 unresolved; Flask 270 resolved, 657 inferred, 579 external, 2418 unresolved. 142/142 e 83/83 fontes, 4.800 ms e 3.026 ms em execução única Windows. Novas regras cobrem padrões de fixtures, não resolveram o mixin real do Express.

Oracle inicial: benchmarks/semantic-sites.json registra arquivo/linha/expressão e declaração alvo manualmente anotados a partir do checkout fixado; benchmarks/semantic-oracle.mjs compara evidências por coordenadas, desambiguando a chamada interna encadeada por seu fim. Para reproduzir:

    node benchmarks/semantic-oracle.mjs express EXPRESS_PATH
    node benchmarks/semantic-oracle.mjs flask FLASK_PATH

| Amostra | Internos corretos | Errados/ambíguos | Sem destino | Externos corretos |
|---|---:|---:|---:|---:|
| Express | 11 | 0 | 1 | 1 |
| Flask | 4 | 0 | 1 | 2 |

Recall observado: 11/12 (91,7%) e 4/5 (80%). Precisão observada 100% entre os destinos internos emitidos nessa amostra de conveniência, não estimativa estatística do corpus inteiro. Faltas específicas: new View em lib/application.js:552 e stream_with_context(gen) em src/flask/helpers.py:110. 20 sites totais, sem TS representativo, longe dos 200 por linguagem; não certifica Q-02. Externos são classificados por proveniência, não por implementação. O oracle reporta faltas e sai com 4 para destinos internos errados/ambíguos ou externos erradamente internos. Checkouts permanecem limpos. Não instalar/executar código alvo.

## 8y–8z — Overloads Python e oracle ampliado

A-20 identifica grupos adjacentes de overloads de nível de módulo, com decorator literal importado de typing/typing_extensions externo ao índice, corpo Ellipsis, mesmo nome/tipo sync/async e implementação concreta única sem decorator. Atribuições, import sombreado, gaps, escapes/mutações explícitas do alias do módulo e escopo dinâmico bloqueiam a seleção. Mantém símbolos de assinatura com declarationOnly e sem CFG, seleciona implementação inferred. Não modela overloads de classe, decorators arbitrários, monkeypatch entre módulos ou resolução por argumentos. py-0.6/index-0.13; invalida cache de versões anteriores.

A revisão manual corrigiu uma expectativa do oracle anterior: Express lib/application.js:552 usa new View, mas o binding local vem de this.get('view') (linha 550); a configuração padrão é registrada na linha 134 e pode ser substituída. Não há alvo único provado. A nova categoria dynamic exige boundary unresolved explícita; um alvo interno único nesse site seria sobreinterpretação. Construtor CommonJS direto tem teste separado.

A amostra passou de 20 para 31 sites, adicionando chamadas locais, método prototype já reconhecido e imports internos Python. Resultados nos mesmos commits fixados, H4RYAN Windows:

| Corpus | Internos corretos | Errados | Faltas | Externos corretos | Dinâmicos corretamente não resolvidos |
|---|---:|---:|---:|---:|---:|
| Express | 15 | 0 | 0 | 1 | 1 |
| Flask | 12 | 0 | 0 | 2 | 0 |

31/31 classificações/destinos anotados correspondem à expectativa, incluindo stream_with_context:110 -> implementação:63. Não se trata de ganho de recall geral de Express: uma expectativa anterior foi corrigida e a amostra expandida. Amostra de conveniência, não certificação estatística; Q-02 permanece aberto (>=200 sites por linguagem e TypeScript real). Sem execução/import/instalação de código alvo. Mixins e invalidação fina ainda pendentes.

## 9g - Primeiro oracle TypeScript real: ufo

Repositorio https://github.com/unjs/ufo, commit f06c800d0c59f2a4a1b9ba65eb6cb61a84419be6. Checkout limpo, sem executar/importar/instalar codigo alvo. 107 sites internos de chamadas e construtores anotados por leitura das fontes src/, incluindo overload de hasProtocol, imports cruzados, recursao e chamadas aninhadas. Baseline ts-0.8: 40 corretos, 0 incorretos, 67 faltas (recall 37,38%). Causa predominante: module ESNext sem moduleResolution herdava NodeNext, contrariando o default Classic do compilador fixado. ts-0.9: 107 corretos, 0 incorretos, 0 faltas.

O snapshot do corpus continua parcial: 22/22 fontes parsed, aviso CONFIG_UNASSIGNED para 15 arquivos fora do include src do tsconfig, e informacao EXCLUDED. O oracle aceita somente esse diagnostico exato e restringe anotacoes ao src; nao certifica indexacao completa nem qualidade dos testes fora do projeto. Amostra de conveniencia de positivos, nao estimativa de precisao/recall geral. Gate Q-02 de 200 sites reais por linguagem ainda aberto. Reproduzir: node benchmarks/semantic-oracle.mjs ufo UFO_PATH.
