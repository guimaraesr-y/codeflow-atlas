# 03 — Contrato canônico do grafo

Multigrafo dirigido, snapshots imutáveis, schemaVersion 1. IDs opacos por hash estável de workspace, linguagem, caminho, escopo qualificado, tipo e discriminador; não usar nome ou linha isolada. Anônimos podem mudar ID; recortes órfãos exigem reancoragem explícita.

| Entidade | Campos mínimos |
| --- | --- |
| Snapshot | id, schemaVersion, analyzerVersion, configHash, manifestHash, commit opcional, dirty, createdAt, status, coverage |
| Source | fileId, relativePath, language, contentHash, encoding, size, parseStatus |
| Symbol | id, fileId, kind, name, qualifiedName, parentId, span, signature opcional, attributes |
| Boundary | id, kind, label, expression/contract, reason; sem span fictício |
| ControlNode | id, ownerSymbolId, kind, span, label; entry/exit sintéticos identificados |
| Edge | id, fromId, toId, kind, resolution, evidence[], candidateGroupId opcional, attributes |
| Evidence | fileId, sourceHash, span, ruleId, adapterVersion, rationale |
| Diagnostic | severity, code, fileId opcional, span opcional, message, recoverable |
| SavedView | id, snapshotId, roots, mode, filters, depth, selection, viewport, name |

Span: linha/coluna 1-based, início inclusivo, fim exclusivo, UTF-16 (converter offsets Python UTF-8). Paths relativos, separador /, case real, sem escape. Git link só quando commit e conteúdo correspondem; dirty usa fonte local.

## Relações

calls, constructs, awaits, registers, callback_candidate, emits, handles, imports, type_imports, exports, contains, extends, implements, references, http_candidate, event_candidate, reads_store, writes_store, control_next, control_true, control_false, control_exception. Direção: caller→callee, child→base, container→member, producer→contrato→consumer, source→dependency. CFG pertence à função e não se confunde com grafo interprocedural.

## Invariantes

- G-01: endpoints existentes, IDs únicos, spans válidos, evidências no mesmo snapshot.
- G-02: resolved interno exige evidência de uso e definição verificável; candidatos do mesmo sítio compartilham grupo.
- G-03: mesmos inputs/config/versões resultam em grafo normalizado igual, ignorando timestamps/IDs operacionais; ordenação estável.
- G-04: remover símbolos/arestas antigas antes da publicação; não misturar gerações.
- G-05: consultas BFS com visitados, filtros e orçamento; caminho A→B menor número de arestas por padrão, não trace.
- G-06: agrupamento preserva cardinalidade e sítios; filtros não removem do índice.
- G-07: consultas referenciam snapshotId; versão incompatível exige migração/reindexação.

## Exemplo parcial

```json
{
  "kind": "calls",
  "fromId": "sym:controller",
  "toId": "sym:service",
  "resolution": "resolved",
  "evidence": [{
    "fileId": "file:controller",
    "sourceHash": "example",
    "span": {"start": {"line": 42, "column": 5}, "end": {"line": 42, "column": 24}},
    "ruleId": "A-05",
    "adapterVersion": "example",
    "rationale": "binding importado e assinatura resolvida"
  }]
}
```

Exemplo omite id por legibilidade. JSON Schema real valida todos os campos obrigatórios.

## Consultas

Search por tokens/path; neighbors por direção/depth/kinds; path limitado por passos e caminhos; CFG por symbolId; file graph agregado; diagnostics por severidade. Resposta inclui snapshot, total conhecido ou estimativa marcada, truncationReason e cursor quando aplicável. Esquema validado nas fronteiras.
