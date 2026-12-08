# 17 — Frameworks Python (5b)

AST/symtable já existentes; nenhuma importação ou execução de código do alvo. Entradas sintéticas possuem span real, atributos framework, entryType e escopo do caminho. Arestas handles/registers/emits são inferidas; não indicam execução efetiva. Handlers não resolvidos são fronteiras explícitas.

| Framework | Recorte |
| --- | --- |
| FastAPI | FastAPI/APIRouter, decorators de verbo ou api_route, prefixo literal local, funções sync/async |
| Flask | Flask/Blueprint, route e verbos, methods literal, url_prefix local |
| Django | urlpatterns único e literal, django.urls.path, função view resolvida pelo binding, método ANY |
| Celery | shared_task e app.task com factory Celery, nome explícito quando literal, delay/apply_async da tarefa no mesmo arquivo |

Imports externos com alias e binding único, sem aceitar módulos locais homônimos, imports condicionais ou nomes reatribuídos. Receptores devem ser factories em atribuição direta no módulo; paths calculados não são inventados. Prefixos de inclusão/montagem, re_path, CBV, include, ORM, DI e configuração dinâmica não cobertos. Celery não infere nome global, broker, queue ou tarefa importada de outro arquivo. Não há ligação HTTP cross-language automática. Limite 1000 candidatos por arquivo. A descoberta genérica de chamadas permanece separada.

Versão index-0.7 invalida caches antigos. Testes incluem rotas positivas, homônimos, reatribuições, imports condicionais, URLconf cross-file, tarefa e dispatch e fronteira desconhecida. O recorte ainda não fecha todos os padrões V1.
