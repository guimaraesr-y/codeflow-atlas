# Changelog

## Unreleased

- Approved v0.1 design; initialized TypeScript workspaces, versioned Zod graph contracts and validation, doctor CLI and synthetic fixture.
- Static index preview: safe bounded discovery, virtual TypeScript compiler host, JS/TS symbols, imports, calls and evidence, experimental index CLI.
- Project-aware JS/TS resolution, inherited config, explicit workspace packages, heritage and references, callback/union candidates and isolated compiler subprocess with input/output/time/heap budgets.
- Python static analyzer via isolated stdlib worker: scopes, imports, functions/classes, inferred methods/constructors, async, source spans, partial failure handling and mixed-language graph.
- Local control-flow graphs for JavaScript, TypeScript and Python, including branches, short-circuit, loops, return/throw, try/catch/finally and conservative unsupported nodes.
- Snapshot-scoped graph queries: ranked search with cursor, bounded BFS neighbors/path, file aggregation, CFG and diagnostics, plus CLI commands.
- Opt-in SQLite snapshot store, transactional immutable publication, three-snapshot retention, validated language partition reuse, explicit read-only historical queries and full reindex option.
- Framework entry discovery for Express, NestJS and static Next.js routing; React JSX component and handler candidates. Search and flow work from route entry to handler and services.
- Python framework adapters: FastAPI/Flask HTTP decorators, local router/blueprint prefixes, Django literal URLconf, Celery task entries and same-file dispatch candidates.
- Cross-language HTTP candidates via literal fetch/requests/httpx and explicit origin-to-service-root configuration; exact method/path, provenance at both endpoints, ambiguity groups.
- Entry catalog with framework/type/method filters, stable pagination and handler counts; integration-only traversal mode for flow/path/files.
- Loopback Fastify API with one-time bootstrap, session cookie, host/origin/CSRF checks, bounded snapshot queries and hash-verified indexed source reads; CLI open prints a local session URL.
- Browser UI built with React/Vite/React Flow, one-time session bootstrap, catalog/search, graph explorer, directional modes, minimap and node inspector; same-origin static bundle.
- ELK automatic layout in a cancellable Web Worker with bounded fallback; source and edge evidence inspector with hash verification and plain-text line preview.
- File navigator with paginated indexed file and symbol catalogs; workspaces without framework entries open in Files by default.
- Visual CFG, directed path explorer and aggregated cross-file graph with original evidence and bounded display.
- Asynchronous local reindex jobs with a single active job, atomic complete snapshot publication and cancellation that discards results.
- Browser reindex job controls and graph traversal filters by confidence, language, relative path and test/boundary inclusion.
- Reversible file/directory grouping, navigation history, portable snapshot-bound views and JSON/Mermaid/SVG graph exports.
- SQLite v2 persistent view library, durable completed reindex snapshots and diagnostics panel with rejected partial-index details.
- Event contracts, fine-grained dependency invalidation and direct SQL queries remain future work.

- Cycle 8u: CommonJS literal exports/require candidates, virtual relative directory resolution and external provenance; analyzer ts-0.6 / index-0.9, annotated positive/negative sites and pinned Express audit.

- Cycles 8v–8x: conservative CommonJS alias chains, literal object/single-return factory candidates (A-19), pinned source-coordinate semantic oracle and incremental phase/storage profiling; ts-0.8/index-0.11.

- Cycles 8y-8z: Python overload implementation candidates (A-20), declaration-only stubs, typing alias guards and expanded semantic oracle with dynamic boundaries. py-0.6/index-0.13.

- Cycles 9a-9b: transactional retained partition receipts and Python cache keys independent of project JSON; full snapshot/integration recomputation and discovery guards retained.

- Cycle 9c: selective Python reanalysis for unchanged import-independent files, verified prior partition identity, AST/global budget checks, full fallback and reproducible selective benchmark; index-0.14.

- Cycle 9d: reuse unchanged Python namespace/import components on stable module inventory; transitive and cyclic dependencies, topology changes and conservative add/delete fallback; index-0.15.

- Cycle 9e: initial selective TypeScript component reuse for plain explicit modules without project config; static relative imports/reexports, shared boundary merge, full fallback for unsupported shapes; index-0.16.

- Cycle 9f: buffered discovery, one-shot SHA-256, reusable UTF-8 decoder and ctime check; eliminate duplicate worker fact schema parsing while retaining strict graph validation and cache/merge checks.

- Cycle 9g: honor implicit module resolution for explicitly configured TypeScript module kind; retain Atlas defaults without explicit module options, respect overrides and inherited config. Pinned ufo oracle with 107 annotated internal call/constructor sites, explicit partial-index audit; ts-0.9/index-0.17.

- Cycle 9h: share graph relational checks with validated component merges, reduce graph ID/parent traversal allocations, and avoid reparsing digest-checked byte-identical snapshot republications; no schema change.

- Distribution 10a: consolidated progress document; Windows x64 private executable payload and component installer, bundled Node/CPython, optional desktop and user PATH. Public release/signing not performed.

- Distribution 10b: Make commands; private Windows portable CLI/full ZIPs and Linux x64 CLI/full tarballs, split DEBs and AppImage, pinned standalone Python/Tcl/Tk and Node, local WinGet manifest generator. Public release gates remain.
