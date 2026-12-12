# 11 — Resolução JS/TS por projeto (2b)

Registro histórico do ciclo 2b; veja [12 — Análise Python](12-python-analysis.md) para suporte posterior.

## Implementado

- Configurações TS/JS aninhadas, herança por extends relativo, seleção de arquivos pelo matcher virtual do compilador, referências entre projetos indexados, aliases específicos por projeto.
- Resolução de pacotes internos com manifesto único e dependência explícita workspace:, respeitando exports e condições ESM/CJS; homônimos não são eleitos arbitrariamente. O host virtual não acessa node_modules real.
- Relações extends, implements, references e callback_candidate distintas de calls; união de tipos produz candidatos agrupados, não uma chamada certa. Import de tipo não estabelece execução.
- Processo Node separado, cwd temporário e ambiente mínimo, sem shell. Protocolo versionado, validação de fatos e correspondência de metadados. Limite padrão de 128 MiB de entrada/saída, 120 s e heap V8 de 1536 MiB; erro gera snapshot parcial.
- Snapshot inclui limites, diagnósticos e estado no ID para distinguir resultados degradados.

## Oracle e validação

No Windows local: 30 testes, lint e typecheck aprovados; auditoria de dependências sem vulnerabilidades conhecidas. Oracle sintético: 20 variações de um padrão de 13 chamadas por linguagem (260 sítios JS e 260 TS, 180 positivos e 80 negativos cada), 180 TP, 0 FP e 0 FN por linguagem. Precisão e recall 100% **somente nessa amostra**. Casos adicionais cobrem configurações aninhadas, workspace exports, herança, callback e união. Não extrapolar para código real nem declarar Q-02 integralmente cumprido.

## Limites restantes

- Um Program com opções semânticas comuns; resolução de módulo por arquivo não equivale a typecheck completo por projeto. Configs externos não são carregados. Matcher interno da versão TypeScript fixada (5.9.3), protegido por teste.
- Suporte a workspace: explícito, não todos os gerenciadores de pacotes, lockfiles ou aliases. CommonJS avançado, namespaces, reexports dinâmicos, DI e polimorfismo além de união ainda exigem hardening; manter conservador.
- Processo separado não é sandbox de OS nem limite absoluto de RSS. A CLI atual usa spawnSync e timeout; cancelamento cooperativo, progresso, streaming, orçamento AST e testes de escala ainda não foram concluídos.
- Python, CFG, armazenamento e interface ainda planejados. Oracle Python e validação diversa sobre código real são gates futuros.

## Decisão

Usar host virtual e opções por arquivo, em vez de abrir cada projeto no disco. A escolha preserva contenção e evita duplicar símbolos; o custo é não modelar integralmente diferenças semânticas entre projetos. Usar subprocesso para isolar falhas e impor prazo, sem afirmar sandbox completo.

## 9g - Resolucao implicita por module

Quando compilerOptions.module esta presente (inclusive herdado) e moduleResolution nao, aplicar a regra da versao TypeScript 5.9.3: CommonJS/Node10, Node16/18/20/Node16, NodeNext/NodeNext, Preserve/Bundler, demais/Classic. Configuracao explicita de moduleResolution prevalece. Sem module explicito, manter o fallback Atlas NodeNext anterior. O host segue inteiramente virtual; nenhuma instalacao ou execucao de dependencias. ts-0.9/index-0.17 invalida cache anterior.
