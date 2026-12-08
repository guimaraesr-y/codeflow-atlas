# 19 — Catálogo de entradas e modo integrações

A consulta entries retorna pontos de entrada detectados, fonte, contagem de handles e handlers não resolvidos. Filtros framework, entryType, method, query (substring normalizada), linguagem, path e exclusão de testes; ordenação nome/path/ID e cursor vinculado a snapshot e filtros. Resultados são cópias, não modificam o índice. Os counts representam relações indexadas, não tráfego ou execução. Sem autenticação de cursor (apenas identidade da consulta). Limite 200 itens por página.

CLI: codeflow entries --workspace PATH --framework express --method POST; use --entry-type task, --query orders, --limit 20, --cursor TOKEN. Opções de cache e snapshot seguem as demais consultas.

Modo integrations em flow/path/files: seleciona http_candidate, event_candidate, emits, handles, reads_store e writes_store por padrão. Não inclui chamadas comuns; filtros explícitos de edgeKinds continuam disponíveis. Preserva níveis de confiança, evidências, ambiguidade e limites existentes. A UI poderá usar essas operações sem listar o grafo inteiro. Eventos/brokers ainda não são detectados genericamente.

Testes: paginação, rejeição de cursor incompatível, filtros, isolamento de modo e integração CLI. O ciclo 5 ainda tem lacunas de cobertura dos frameworks e contratos de eventos.
