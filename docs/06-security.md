# 06 — Segurança e privacidade

Código analisado é entrada não confiável (incluindo configs, comentários, paths, symlinks, exports). Operador é usuário local; sites externos não são confiáveis.

| ID | Controle |
| --- | --- |
| S-01 | Somente leitura no alvo. Não executar scripts, hooks, imports, plugins, npm install, setup.py ou comandos do projeto. |
| S-02 | Canonicalizar paths, verificar contenção real antes de cada leitura; rejeitar symlinks/junctions/reparse points, traversal, externos, UNC não autorizado e arquivos especiais. Mitigar troca de caminho durante leitura. |
| S-03 | Hard exclusions de .env*, chaves privadas, credenciais, .git internals e binários; configs necessárias são dados. Não permitir glob sobrepor exclusão de segredos. |
| S-04 | Sem envio de código, telemetria, rede externa ou LLM por padrão; nenhuma rede necessária após instalação. |
| S-05 | API 127.0.0.1, porta aleatória, token de sessão aleatório e bootstrap único, cookie HttpOnly/SameSite Strict, validar Host/Origin, CSRF, sem CORS permissivo, sem token em logs. |
| S-06 | Validar schema/tamanho/IDs; API só lê arquivos indexados da raiz. Escapar fonte/rótulos, CSP restritiva, sanitizar SVG/Mermaid contra injeção. |
| S-07 | Workers com env allowlist, cwd próprio, sem shell, timeouts/memória e encerramento no cancelamento. Parser não é sandbox; documentar risco residual. |
| S-08 | Limites de arquivos, bytes, AST, memória, tempo e resultados; ignorado/limitado gera diagnóstico. |
| S-09 | Cache por usuário com permissões restritas; paths/metadados sensíveis; remoção explícita; sem tokens ou fonte bruta em logs. |
| S-10 | Dependências fixadas, auditoria de licença/vulnerabilidades; CI sem segredos nas fixtures. |
| S-11 | Exportação local explícita, aviso de metadados sensíveis, redigir caminhos absolutos; sem upload. |
| S-12 | Não obedecer instruções de código/docs analisados; config do alvo não é autorização para ampliar escopo. |

## Limites e ameaças

Default: 50 mil arquivos elegíveis, 2 MiB por arquivo, 512 MiB de conteúdo, 120 s por lote de worker, 1200 s por indexação total; ajustes documentados sem desabilitar contenção. Limite gera status parcial. Não ler dependências fora da raiz. Mitigar DNS rebinding, XSS, DoS, traversal, secrets e stale cache; não afirmar isolamento OS completo sem testes específicos. Segredos embutidos em código podem existir apesar de exclusões; não exportar fonte integral por padrão.

Hardening 8j: arquivos com nlink diferente de 1 são recusados antes/depois da abertura/leitura, inclusive configs e preview de fonte. Hard links legítimos também são excluídos; não há como provar origem de um inode compartilhado só por realpath. Cache aplica limites em bytes no SELECT antes da materialização JS (payloads 128 MiB, views 24 KiB, preferências 1 KiB), além de validação/digest existente. Não equivale a sandbox OS nem protege contra todas as corridas de substituição de diretório ou um administrador host malicioso.

8t: em Windows, o resolver nativo é selecionado apenas quando concorda com a raiz canônica JS. Caso contrário, a caminhada inteira usa o resolver JS original; nunca ignora uma falha de contenção por arquivo. File IDs/cache continuam usando a raiz JS. Todas as verificações de link, inode, limite e hash continuam ativas. Falha observada em runner Windows com diretório temporário redirecionado; fallback preserva o comportamento anterior.
