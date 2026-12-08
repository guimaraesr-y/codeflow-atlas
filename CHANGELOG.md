# Changelog

## Unreleased

- Approved v0.1 design; initialized TypeScript workspaces, versioned Zod graph contracts and validation, doctor CLI and synthetic fixture.
- Static index preview: safe bounded discovery, virtual TypeScript compiler host, JS/TS symbols, imports, calls and evidence, experimental index CLI.
- Project-aware JS/TS resolution, inherited config, explicit workspace packages, heritage and references, callback/union candidates and isolated compiler subprocess with input/output/time/heap budgets.
- Python static analyzer via isolated stdlib worker: scopes, imports, functions/classes, inferred methods/constructors, async, source spans, partial failure handling and mixed-language graph.
- Local control-flow graphs for JavaScript, TypeScript and Python, including branches, short-circuit, loops, return/throw, try/catch/finally and conservative unsupported nodes.
- Snapshot-scoped graph queries: ranked search with cursor, bounded BFS neighbors/path, file aggregation, CFG and diagnostics, plus CLI commands.
- No persistent storage or UI yet.
