# 25 — Validação local equivalente ao CI

Executar no repositório de desenvolvimento confiável, nunca no repositório analisado:

    npx --yes pnpm@10.20.0 ci:local

A matriz hospedada e a execução local compartilham o mesmo script: instalação frozen-lockfile, lint, typecheck, build/test e doctor. A versão hospedada fixa Node 22.23.2 e Python 3.13 em Windows/Ubuntu. Para equivalência exata, usar essas versões; outras versões suportadas são um teste adicional, não equivalência de ambiente.

Validações adicionais para o candidato:

    npx --yes pnpm@10.20.0 --filter @codeflow/web smoke
    npx --yes pnpm@10.20.0 --filter @codeflow/web benchmark:layout
    npx --yes pnpm@10.20.0 audit
    python benchmarks/memory.py 100
    python benchmarks/memory.py 10000 --runs 5

O smoke usa Edge instalado por padrão (ATLAS_BROWSER_CHANNEL pode selecionar outro Chromium disponível). Os resultados locais devem registrar SHA, SO, runtimes, saída e limitações. Falha de infraestrutura hospedada não prova falha nem sucesso de código. Não alterar proteção de branch nem usar bypass administrativo. Autorização do proprietário para merge com CI local não equivale à certificação de todos os gates de release.
