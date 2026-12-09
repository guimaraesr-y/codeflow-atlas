# 23 — Reindexação local (7d)

POST /v1/jobs/reindex recebe snapshotId atual, sem caminho vindo do cliente. GET /v1/jobs/current retorna o último job; POST /v1/jobs/:jobId/cancel com objeto vazio solicita cancelamento. Sessão, Host, Origin e CSRF existentes. Um job por sessão: running, cancelling, cancelled, completed, failed. Enquanto o job está ativo o snapshot anterior continua consultável. Apenas resultado completo e validado substitui atomicamente a geração em memória. Resultado parcial, erro ou cancelamento preservam a geração anterior.

A CLI usa uma thread Node dedicada e o indexador já isolado; a raiz canônica é verificada antes/depois. Não executa código do projeto. Cancelamento é **lógico**: descarta o resultado e espera o worker encerrar (não interrompe à força subprocessos síncronos); estado cancelling explícito e bloqueio de novos jobs até liberar recursos. Sem percentual inventado, sem SSE neste recorte. Reindexação é full em memória, não publica no SQLite opt-in para evitar persistir resultado cancelado; cache inicial permanece histórico. Fechar servidor impede publicação futura, mas worker em curso ainda termina. Sem watcher.

Testes de concorrência, falha, parcial, cancelamento, snapshot obsoleto e thread real. Interface de jobs segue no próximo PR.

7e: botão Reindex, polling autenticado (500ms durante job, 1500ms ocioso), status acessível e Cancel indexing. A consulta antiga permanece disponível; publicação de outra geração invalida seleção, recortes, cursores, fonte e catálogo antes de reconstruir a navegação. Recarregar a página retoma acompanhamento. Sem porcentagem fictícia. Smoke usa worker real após alteração de arquivo e controle determinístico de início/cancelamento.

7l: com --cache, reindexação completa validada é publicada também no SQLite, depois do guard de cancelamento e antes da troca em memória. Falha de persistência mantém snapshot anterior. A publicação de snapshot sem novos fatos particionados preserva as partições existentes; as chaves de cache continuam verificadas na próxima indexação. Resultados parciais ou cancelados não são persistidos. Commit SQLite precede a troca em memória; reiniciar recupera snapshot persistido. Reindexação ainda é full, cancelamento lógico.

8a: painel de diagnósticos com cobertura do snapshot, filtro de severidade e paginação. Falha de reindexação parcial inclui cobertura e até 50 diagnósticos, com path relativo conhecido e mensagem limitada a 1000 caracteres. O snapshot parcial não substitui o válido nem é persistido. Não é percentual de progresso; detalhes por fase ainda pendentes.
