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
