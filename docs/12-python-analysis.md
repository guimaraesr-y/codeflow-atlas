# 12 — Análise estática Python (3a)

Registro histórico do ciclo 3a; veja [13 — Fluxo de controle](13-control-flow.md) para o CFG posterior.

## Implementado

- Subprocesso Python 3.11–3.13, stdlib ast/symtable, sem imports ou execução do repositório, iniciado com -I -S -B; sem shell, cwd temporário e ambiente mínimo.
- Grafo unificado com JS/TS: módulos, funções, lambdas, classes, métodos, construtores, imports absolutos/relativos, aliases, herança simples, chamadas, await e callbacks candidatos.
- Escopos lexicais e sombreamento de parâmetros; global/nonlocal e mutações invalidam bindings conservadoramente. Métodos e construção de classes são inferidos; conflitos de módulo permanecem desconhecidos.
- Resolução por caminho do workspace e convenção src/, com pacotes/namespace packages. Sem introspecção ou execução de setup.py.
- Posições UTF-16 compatíveis com o contrato. Anotações futuras e anotações locais não são tratadas como execução. Sintaxe inválida é diagnóstico; o restante do workspace é preservado.
- Orçamento de AST: 100k nós por arquivo e 1M por análise; protocolo com 128 MiB de entrada/saída e timeout de 120 s. Linux tenta limitar espaço de endereçamento a 1536 MiB. Windows ainda depende dos limites de protocolo/timeout, sem limite absoluto de RAM.
- Worker por linguagem, validação estrutural dos fatos e metadados; falha de uma linguagem não descarta automaticamente a outra.

## Testes

Windows com 35 testes aprovados, lint, typecheck e auditoria sem vulnerabilidades conhecidas. Oracle Python sintético: 260 sítios (180 positivos, 80 negativos), 180 TP, 0 FP, 0 FN. JS/TS também permanecem com 260 sítios cada. Resultados não representam precisão universal.

## Limites e próximas etapas

- Sem CFG nesta etapa; será implementado em 3b. Também não há integração HTTP/eventos entre linguagens, persistência, consulta de subgrafo ou interface.
- Resolução de módulos depende de layout estático; não modela sys.path runtime, ambientes externos, pyproject complexo, imports dinâmicos, tipos genéricos completos, MRO múltipla, metaclasses, descriptors, monkey patching ou decorators arbitrários. A análise de ligação não prova que a função roda.
- Escopos de tipo genéricos geram diagnóstico parcial. Python 3.14 não é runtime suportado nesta versão. Não analisar anotações diferidas como execução.
- Alias, instância e método são inferidos; múltiplas atribuições ficam desconhecidas. Não confundir callback candidato com execução comprovada.
- Cancelamento cooperativo, quotas absolutas de RAM e benchmarks de escala ainda pendentes. O subprocesso não constitui sandbox OS.
