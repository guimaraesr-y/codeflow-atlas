# 15 — SQLite, snapshots e cache incremental (4b)

## Entrega e decisão de arquitetura

Pacote graph-store separado do motor de consulta. Driver node:sqlite, disponível no Node 22.13+ fixado pelo projeto, sem dependência nativa externa ou instalação global. O driver em Node 22 ainda é experimental e emite aviso em stderr; reavaliar antes do release. SQLite schema user_version=1; versões desconhecidas e bancos não pertencentes ao Atlas são recusados, não migrados implicitamente.

O cache é opt-in: forneça um diretório existente, privado, fora do workspace. Um banco por hash da raiz canônica; nenhuma escrita no projeto analisado. Arquivos e sidecars existentes passam por verificação de links e hardlinks; proteção contra troca de caminho é best effort, não sandbox. Banco não criptografado. Não persistimos texto integral dos arquivos, mas nomes, paths, trechos de expressões e metadados do grafo podem ser sensíveis.

## Snapshot e publicação

- SQLite armazena grafo canônico validado, hash de integridade e metadados, além das últimas partições JS/TS e Python.
- Snapshot ID inclui versão do motor, hashes de manifesto/config e fatos normalizados. O mesmo ID não pode mudar de conteúdo; timestamp original é preservado.
- BEGIN IMMEDIATE publica snapshot completo, partições e ponteiro latest na mesma transação; rollback em falha. Leitura histórica é read-only. Retenção de até três snapshots completos por workspace; payload de até 128 MiB por registro.
- Snapshot parcial é retornado ao usuário, nunca substitui o último completo persistido. Mesmo se parcial por diagnóstico recuperável, este recorte não o publica.
- SQLite serializa publicações; análises concorrentes ainda podem terminar fora de ordem. latest significa última publicação bem-sucedida, não garantia de fonte atual. Sem lock durante todo o trabalho, watcher ou cancelamento ainda.

## Reaproveitamento incremental conservador

A descoberta relê conteúdo e hashes. Chave da partição inclui raiz, versão do motor, runtime, config e manifesto ordenado. Alteração de qualquer arquivo JS/TS invalida todo JS/TS; Python equivalente. Configuração invalida ambos. Arquivo novo, rename e delete invalidam a partição, inclusive resoluções antes inexistentes. Partição intacta é revalidada e reutilizada; falha ou descoberta parcial impede publicação. Não há relações cross-language nesta etapa; ao introduzir adaptadores, recomputar essas relações com os fatos atuais.

Essa decisão é conservadora: evita cache incorreto de dependentes sem implementar invalidação fina ainda. Não garante meta de 3 s para uma mudança pequena dentro de um monorepo JS/TS grande. Queries usam índice em memória após ler o snapshot; FTS, tabelas de adjacência SQL, cache granular, remoção explícita e benchmark formal continuam pendentes. Retenção lógica não implica apagamento seguro de páginas antigas do SQLite.

## CLI

Crie um diretório de cache fora do workspace (exemplo: pasta privada do usuário).

```sh
node apps/cli/dist/main.js index fixtures/mixed --cache /path/to/private-cache
node apps/cli/dist/main.js search createOrder --workspace fixtures/mixed --cache /path/to/private-cache
node apps/cli/dist/main.js search createOrder --workspace fixtures/mixed --cache /path/to/private-cache --cached
node apps/cli/dist/main.js index fixtures/mixed --cache /path/to/private-cache --full
```

Sem --cache, comportamento anterior (memória). Com --cache, comandos normais verificam fontes e reaproveitam partições. --full ignora cache de partições e republica após análise completa. --cached consulta explicitamente último snapshot completo (ou --snapshot ID), sem validar conteúdo atual; resposta inclui sourceFreshness=not_checked_cached_snapshot. Não cria banco ausente. Exit 4 continua representando resultado parcial. Estatísticas de cache em stderr, JSON em stdout.

## Validação

Testes de equivalência incremental/full, persistência entre processos, reutilização após alteração de uma linguagem, adição/rename/delete, configuração, ignore, erro parcial, retenção, corrupção, colisão/rollback, schema incompatível, contenção e leitura histórica. Testes locais e CI Windows/Linux são gates do recorte.

8o: reabertura CLI sem alterações usa fingerprint integral de entradas, config, escopo/diagnósticos de discovery e runtimes, associado transacionalmente ao snapshot mais recente. A descoberta segura, leitura e hash de todos os arquivos permanecem obrigatórios. O snapshot persistido é verificado por digest/schema e identidade das fontes; não revalida partições que não usa. --full, alteração de conteúdo/config/escopo/runtime ou publicação avulsa desativam atalho. Cache antigo continua válido e obtém marcador após publicação. stats.snapshotReused=true e published=false significam leitura sem nova publicação. Reindexação pela interface ainda usa preparação por partição; edição de arquivo continua conservadora por linguagem. Não é invalidação fina.

8r: reindexação preparada (GUI e browser) também usa o fingerprint exato após discovery; se idêntico, retorna apenas grafo/fingerprint, sem transportar partições. O servidor revalida o marcador corrente antes de aceitar; publicação concorrente invalida o resultado em vez de sobrescrever cache alheio. Alterações continuam gerando partições e marcador transacional. A meta 3s/10k após edição não é resolvida por esse atalho.

## 9a - Retencao transacional de particoes por digest

A particao reutilizada passa pela mesma leitura limitada, SHA-256, validacao de fatos e identidade das fontes. A preparacao pode enviar somente {language,key,retainedDigest} para a publicacao, sem duplicar fatos ja contidos no grafo e no SQLite. O escritor verifica novamente o payload limitado e seu digest dentro de BEGIN IMMEDIATE; chave ausente, digest divergente ou corpo corrompido cancela a transacao, preservando o snapshot anterior. Particoes recalculadas continuam enviando fatos. Leitores sem readPartitionEntry mantem o comportamento antigo. Sem mudanca do schema SQLite, ID de snapshot ou semantica de analise. Concorrencia pode exigir nova tentativa; nao substituir uma particao concorrente com uma referencia obsoleta. Nao constitui invalidacao por arquivo.

## 9b - Invalidacao por entradas efetivas de configuracao

D-12 substitui a regra anterior de invalidar ambas por configuracao JSON: Python nao consome esses arquivos, portanto reaproveita fatos com fontes, raiz, runtime, versao e limites identicos. TS ainda invalida por todos os JSON descobertos (inclusive possiveis extends). O grafo final continua recalculando integracoes HTTP a partir da configuracao corrente e so publica snapshot completo. Adicao/remocao/alteracao de fontes Python invalida sua particao inteira. Testes de equivalencia full, alteracao de origem HTTP, configuracao invalida e ignore.

## 9c - Reuso granular de arquivos Python isolados

Quando a chave Python muda, o SQLite pode fornecer a particao anterior (digest verificado). Reconstituimos a chave a partir do manifesto anterior, versao, runtime, raiz e limites; somente fatos completos sem diagnosticos e validados entram no reuso. O worker recebe as fontes atuais e IDs candidatos com hash/caminho identicos. AST de TODAS as fontes atuais e contado sob os limites originais; qualquer falha de parse/budget cancela a selecao. Imports inclusive aninhados, namespaces de topo importados, aliases src e namespaces de importadores ficam na analise corrente. Somente arquivos sem imports com nomes de modulo fora desses grupos podem ser omitidos. Nao inferimos independencia por ausencia de arestas resolvidas no grafo anterior.

O pai valida fatos novos, extrai simbolos/CFG/arestas de arquivos omitidos, confere endpoints/evidencias, combina fatos e valida todas as fontes, grafo, limites de CFG e tamanho de saida. Resultado seletivo invalido ou parcial volta ao worker integral; erro de integridade de cache e fatal. Snapshot completo e particao combinada continuam publicados atomicamente. --full ignora reuso. Stats pythonFilesReused conta arquivos omitidos, enquanto analyzed indica que houve uma passagem Python. Nenhuma mudanca no schema SQLite; index-0.14 invalida fingerprints antigos.

Escopo limitado: componentes conectados sao reanalisados juntos, namespaces grandes podem impedir qualquer reuso. TS ainda invalida por linguagem. Descoberta, hashing e AST global permanecem. Nao e invalidação fina universal nem garantia de 3s/10k.

## 9d - Componentes Python com inventario estavel

Com o mesmo conjunto de IDs/caminhos, o worker agrupa arquivos por namespaces de topo e imports estaticos (inclusive aninhados, relativos, aliases src e nomes externos). Componentes sem fontes alteradas podem ser reaproveitados integralmente; arquivos sem nome de modulo ficam na analise corrente junto com seu componente. A selecao usa AST atual, nao apenas arestas resolvidas anteriores. A verificacao de endpoints/evidencias, limites globais e fallback integral permanecem. Adicao, remocao e rename conservam o algoritmo 9c. Namespaces compartilhados podem formar componentes grandes; ainda nao ha garantia de 3s/10k. index-0.15 invalida fingerprints anteriores.

## 9e - Componentes TypeScript fechados

Recorte inicial: inventario identico, sem JSON de configuracao, somente arquivos .ts nao declarativos, modulos externos explicitos, imports/reexports relativos resolvidos pelo mesmo resolver virtual. AST atual agrupa componentes; scripts globais, namespaces/augmentations, imports dinamicos/require/import types, diretivas de referencia, JSDoc, imports externos ou nao resolvidos e excesso de AST forcam analise integral. JS, TSX, declaracoes .d.ts e projetos configurados ainda nao usam este atalho. O pai exige chave anterior reconstruida, valida fatos e endpoints/evidencias, deduplica boundaries TS identicos e verifica limites globais antes da publicacao. tsFilesReused conta fontes omitidas. Sem mudanca de schema; index-0.16.

A prova de elegibilidade de todo o inventario tambem e feita na primeira analise com cache. A chave da particao inclui marcador ts-closed-world-v1 apenas se comprovado. Reuso seletivo exige esse marcador anterior; remover uma declaracao global ou import inseguro nao autoriza reaproveitar fatos de uma particao anterior nao comprovada. O lookup exato aceita as duas variantes da chave.

## 9h - Menos copias na validacao e republicacao

Fatos novos e anteriores continuam passando pelo Graph.parse estrito na fronteira do worker/cache. O merge de registros ja validados reexecuta todas as verificacoes relacionais e identidade de fontes sem clonar novamente o schema; o grafo final e a publicacao continuam usando Graph.parse. Republicacao de snapshot com bytes identicos verifica digest e limite do registro SQLite, depois reutiliza o grafo de entrada ja validado. Bytes diferentes passam pela comparacao original de imutabilidade, preservando timestamp e rollback. Sem migracao ou reducao das verificacoes externas.
