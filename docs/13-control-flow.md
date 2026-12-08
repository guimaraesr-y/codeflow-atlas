# 13 — Control Flow Graph (3b)

## Entrega

O grafo canônico inclui controles por função executável e arestas control_next, control_true, control_false e control_exception, separados de chamadas interprocedurais. Cada aresta tem evidência A-16 no arquivo do proprietário. Entry e saídas normal/excepcional são sintéticas; demais nós têm span real. Labels descrevem a estrutura, sem copiar código integral.

| Estrutura | JS/TS | Python |
| --- | --- | --- |
| if/else, ternário, short-circuit direto | Sim | Sim |
| loops, break, continue | Sim | Sim, incluindo loop else |
| return, throw/raise | Sim | Sim |
| try/catch/except/finally | Sim | Sim, incluindo try else |
| switch/match | switch com fallthrough | match com guard |
| chamadas/await diretos | Sim | Sim |

Finally é clonado por continuação (normal, return, exceção, break, continue) para não mesclar destinos incompatíveis. Transferência abrupta no finally substitui o destino pendente. Exceções potenciais são inferidas, não afirmações de que a expressão lança. O grafo não prova satisfatibilidade, tipos de exceção, alcance global ou execução real.

## Granularidade e limites

- CFG por função; corpo de classe/módulo não recebe CFG nesta etapa. Declarações aninhadas recebem grafo próprio, não execução do corpo dentro da função externa.
- Expressões complexas são atômicas. Short-circuit em valor aninhado, optional chaining, generators/comprehensions, protocolo de iteradores JS e construções não suportadas podem marcar cfgStatus=partial. Labeled statements, with/async with e except* têm nós unsupported conservadores. Não modela todas as operações implícitas, ordem de argumentos ou suspensão de coroutine.
- cfgStatus=complete indica cobertura da estrutura suportada, não prova de execução; partial explicita lacunas; unavailable identifica sintaxe inválida ou orçamento excedido. Snapshot complete ainda significa fontes analisadas, não completude de toda semântica.
- Limite: 2k nós/8k arestas por função e 100k nós por linguagem. Excedente descarta apenas CFG afetado, preserva símbolos e relações de chamada, gera diagnóstico; sem publicação de CFG truncado incorreto. Nós desconectados podem representar código após transferência abrupta.
- Layout, navegação, consulta e exportação visual são entregas futuras.

## Validação

Regressões em JS/TS/Python verificam short-circuit, retorno/exceção via finally, loop else, break/continue, fallthrough, substituição de retorno, status parcial e orçamento. Invariantes exigem exatamente uma entry, ao menos uma exit, mesma função e arquivo de evidência, e impedem arestas de chamada entre controles. Testes adicionais de diversidade e golden CFG mais abrangente continuam gates de release.
