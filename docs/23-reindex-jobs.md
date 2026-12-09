# 23 — Reindexação local (7d)

POST /v1/jobs/reindex recebe snapshotId atual, sem caminho vindo do cliente. GET /v1/jobs/current retorna o último job; POST /v1/jobs/:jobId/cancel com objeto vazio solicita cancelamento. Sessão, Host, Origin e CSRF existentes. Um job por sessão: running, cancelling, cancelled, completed, failed. Enquanto o job está ativo o snapshot anterior continua consultável. Apenas resultado completo e validado substitui atomicamente a geração em memória. Resultado parcial, erro ou cancelamento preservam a geração anterior.

A CLI usa uma thread Node dedicada e o indexador já isolado; a raiz canônica é verificada antes/depois. Não executa código do projeto. Cancelamento é **lógico**: descarta o resultado e espera o worker encerrar (não interrompe à força subprocessos síncronos); estado cancelling explícito e bloqueio de novos jobs até liberar recursos. Sem percentual inventado, sem SSE neste recorte. Reindexação é full em memória, não publica no SQLite opt-in para evitar persistir resultado cancelado; cache inicial permanece histórico. Fechar servidor impede publicação futura, mas worker em curso ainda termina. Sem watcher.

Testes de concorrência, falha, parcial, cancelamento, snapshot obsoleto e thread real. Interface de jobs segue no próximo PR.
