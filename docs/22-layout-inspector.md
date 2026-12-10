# 22 — Layout automático e inspector (6c)

ELK.js fixado, em Web Worker local, recebe exclusivamente IDs, relações e dimensões. Algoritmo layered esquerda-direita, limite 200 nós/500 arestas; timeout 8 s, cancelamento de worker obsoleto ao trocar recorte, fallback determinístico em colunas. Nenhum envio externo. Viewport recalculado ao alterar layout ou dimensão, pan/zoom interativos. Arestas usam traçado do React Flow, não os segmentos calculados pelo ELK.

Inspector seleciona nó ou relação, mostra estado, regra, versão do adapter, rationale e sítio. Botão de fonte consulta somente ID indexado no snapshot atual; hash conferido pelo backend e cliente. Código renderizado como texto, com numeração e destaque do intervalo, janela de 32 linhas e até 1200 caracteres por linha; mudanças geram erro stale, não mostra fonte incorreta. Até 50 evidências na lista.

Smoke real inclui worker, fonte/evidência, busca e viewport. Não entrega CFG visual, path A-B, agrupamento, histórico, reindexação/jobs, views, exportações ou auditoria WCAG completa. Ainda são pendências.

7a: CFG visual por símbolo com status do analisador, branches/loops/returns/throws, rótulos true/false/exception/next, inspector e fonte existentes. Exibe até 200 blocos e 500 relações, com aviso de truncamento; blocos inalcançáveis também aparecem dentro do orçamento. Voltar restaura consulta anterior. Não é trace de execução.

7b: escolha Set path start em um símbolo, navegue até outro símbolo e Find path to this symbol. Consulta dirigida A→B (menor número de relações dentro dos limites), modos calls/dependencies/integrations e profundidade configurável. Path found, ausência dentro da profundidade e truncamento distintos. Back to flow retorna ao fluxo; Clear path remove a seleção. Mantém evidências e nível de confiança; não é caminho executado em runtime.

7c: File graph abre o grafo agregado de arquivos conectados, inclusive sem símbolo inicial. Modos dependencies/calls/integrations; grupos por par dirigido, tipo e resolução, cardinalidade e evidências de ocorrências originais (primeiras 50 no inspector). Arquivos isolados ficam no catálogo Files. Limites/truncamento do motor preservados; nenhuma nova relação inferida pelo agrupamento. Voltar restaura o fluxo anterior, se houver.

7f: filtros de confiança, linguagem, prefixo de caminho, inclusão de testes e fronteiras. Aplicados pelo motor à travessia neighbors/path/files, não por ocultação de arestas no cliente. CFG não é afetado. Filtros ativos explícitos, aplicar/resetar e reset automático ao trocar snapshot. Se o filtro excluir origem/destino, API retorna erro de consulta; não é ausência comprovada. Sem agrupamento por pasta neste recorte.

7g: agrupamento visual reversível por arquivo/diretório, sobre recorte já consultado; preserva fronteiras sem arquivo, raiz, cardinalidade e estados de resolução. Relações internas ficam contabilizadas no grupo, inspecionáveis ao desfazer agrupamento; relações entre grupos preservam até 50 evidências. Nenhuma relação semântica nova. Path/CFG permanecem individuais.

7h: histórico de até 30 consultas concluídas (back/forward/lista), com parâmetros do recorte e snapshot. Restaura modos, filtros, direção, profundidade, origem/destino e CFG; nova consulta descarta ramo futuro. Não armazena o grafo inteiro, não atravessa reindexação, não persiste após fechar/recarregar. Viewport recalculado e agrupamento resetado ao restaurar. Recortes persistentes são outro recurso.

7i: recortes portáveis (arquivo JSON versionado com nome, snapshot e parâmetros, sem grafo ou fonte); importação <=24 KiB validada por schema, IDs e consulta do snapshot atual, sem reancoragem automática. Exporta projeção visível em JSON com evidências, Mermaid e SVG esquemático (não screenshot), legenda e aviso de truncamento. Texto escapado, IDs Mermaid gerados, sem código-fonte integral; labels, paths e evidências podem conter dados sensíveis. Agrupamento exporta contagens e membros do recorte. Sem banco persistente de views; o usuário guarda o arquivo localmente.

7j: SQLite schema 2 guarda até 100 recortes por workspace com migração transacional v1. Leitura histórica v1 sem escrita. Recortes sobrevivem à retenção de snapshots e devem ser revalidados; sem fonte integral ou tokens. Diretório privado fora do workspace, sem criptografia. API/UI no próximo recorte.

7k: com open PATH --cache DIR (diretório existente, privado, fora da raiz), biblioteca SQLite de recortes. Lista, salva, abre com validação do snapshot e exclui explicitamente. Recortes antigos ficam stale e não reancoram silenciosamente. Sem cache, arquivos portáveis continuam disponíveis. Preferências não persistidas neste recorte.

8b: preferências de tema e profundidade padrão por workspace no SQLite (chave versionada metadata preferences:v1, schema validado, sem migração adicional). Com --cache, API local autenticada, persistência explícita de alterações e restauração no boot; falha não confirma alteração. Sem cache, sessão apenas. Profundidade padrão aplicada na abertura de uma nova sessão; consultas existentes não são alteradas.

8d: navegação por teclado com atalhos de seção, foco visível, estados aria-pressed, anúncios de resultados e alternativa textual para nós e relações que permite selecionar evidências sem manipular SVG. Smoke de teclado real no Edge. Ajustes responsivos de barras e rolagem em telas baixas. Não constitui certificação WCAG; auditoria de contraste e leitor de tela completos continuam pendentes.

8l: CFG vertical (ELK DOWN, handles inferior/superior e fallback vertical), demais grafos RIGHT. Orçamento de espera da UI reduzido a 2s, depois usa fallback determinístico; não é garantia de renderização ou pan/zoom. Benchmark do worker compilado no navegador real: pnpm --filter @codeflow/web benchmark:layout; mede startup + IPC e layout, 5 repetições, DAG de 200 nós/500 arestas e CFG vertical reduzido. Exclui React e renderização.

8p: auditoria automatizada axe-core 4.10.3 (dev-only, versão fixada), browser real, WCAG 2A/AA, 2.1A/AA e 2.2AA. Cinco estados (dark, ajustes expandidos, light, fonte/alternativa textual, mobile). Corrigido contraste do link de atribuição React Flow (2.84:1 antes) e região nomeada da fonte. Executar pnpm --filter @codeflow/web a11y. Zero violações automáticas após correções; resultados incomplete (contraste com sobreposição do canvas e controles da biblioteca) são relatados e exigem revisão manual. Sem alegação de conformidade WCAG integral ou auditoria por leitor de tela.
