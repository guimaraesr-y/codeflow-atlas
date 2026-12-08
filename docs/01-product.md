# 01 — Produto e escopo

Proposta normativa v0.1. IDs estáveis para rastreio em testes e PRs.

Objetivo: reduzir tempo de compreensão de funcionalidades, revisão de impacto e onboarding. Público: devs, revisores e mantenedores. Não é profiler, debugger ou editor.

| ID | Requisito / aceite |
| --- | --- |
| P-01 | Abrir pasta local Git ou não Git somente leitura; suportar monorepo e linguagens mistas. |
| P-02 | Inventariar arquivos e símbolos; progresso, cancelamento, cobertura e erros por arquivo. |
| P-03 | Buscar por nome, nome qualificado, caminho, rota e tipo; homônimos separados. |
| P-04 | Selecionar qualquer função, método, classe, módulo ou entrada; navegar chamadores e chamados. |
| P-05 | Fluxos descendente, ascendente, ambos e caminho A→B; múltiplas raízes e profundidade configurável. |
| P-06 | Agrupar/recolher por arquivo, classe, pacote ou diretório; expandir preservando relações. |
| P-07 | Inspecionar origem, destino, confiança, motivo e fonte por arquivo e linha. |
| P-08 | CFG intrafunção: decisões, loops, retornos, exceções, try/finally e sítios de chamada. |
| P-09 | Catálogo de entradas de frameworks, jobs, CLI e raízes manuais. |
| P-10 | Fronteiras HTTP, eventos, filas, banco e bibliotecas; integração entre serviços somente com evidência. |
| P-11 | Salvar e nomear recortes, filtros, raízes; detectar recortes obsoletos após reindexação. |
| P-12 | Exportar JSON versionado, Mermaid, SVG com evidências/avisos; sem fonte integral por padrão. |
| P-13 | Reindexação incremental incluindo exclusões, e reindexação completa. |
| P-14 | CLI headless para indexar, consultar, exportar, diagnosticar. |
| P-15 | Modo estrutural separado: imports, arquivos, herança, implementação, referências. |
| P-16 | Impacto estrutural por chamadores alcançáveis; não afirmar impacto real em runtime. |

## Jornadas

- Onboarding: selecionar rota → seguir serviço → persistência → fonte → salvar.
- Revisão: selecionar método → chamadores transitivos → filtrar testes → copiar evidência.
- Investigação: controle da função → chamada ambígua → candidatos e lacunas.
- Monorepo: entrada web → imports internos → fronteira HTTP → handler Python candidato se contrato compatível.
- Atualização: editar externamente → reindexar → restaurar recorte ou marcar obsoleto.

## Escopo

V1: CLI + web local; JS/TS/Python; chamadas, dependências, CFG, adaptadores, integrações conservadoras, recortes, exportação, cache. Windows e Linux obrigatórios; macOS best effort. Núcleo P-01 a P-08 e P-13 a P-15; demais completam V1.

Fora: instrumentação runtime, tracing real, prova de alcançabilidade global, LLM, SaaS, multiusuário, plugins arbitrários, edição e outras linguagens. GitHub direto e diff entre commits são extensões futuras; clone manual é suficiente inicialmente.
