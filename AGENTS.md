# AGENTS.md — CodeFlow Atlas

## Autoridade e fase

**IMPLEMENTATION_APPROVED (2026-12-08).** O proprietário aprovou a especificação v0.1 e autorizou ciclos de implementação, teste, revisão, correção e merge. Registrar progresso em docs/08-roadmap.md. Docs são normativas; conflitos exigem ADR, preservando segurança. Exemplos não são implementação.

## Contrato técnico

- Local-first; nunca executar, importar ou instalar dependências do projeto analisado.
- Nó interno precisa de localização real; relação semântica precisa de evidência e estado de resolução. Não inventar alvo ou ordem de execução.
- Separar análise, persistência, consulta e apresentação. Adaptadores independentes da UI.
- Sem IA, serviço externo, telemetria, custo ou mudança de licença sem aprovação.
- Não modificar repositórios analisados, acessar segredos ou expandir escopo de filesystem/rede.
- Validar entradas, aplicar limites, cancelar e preservar último snapshot válido.
- Contratos tipados, testes determinísticos, migrações explícitas; evitar abstrações especulativas.

## Ciclo após aprovação

1. Ler docs e roadmap, selecionar requisitos e critérios de aceite.
2. Criar branch curta, implementar fatia vertical e fixtures/regressões.
3. Executar lint, typecheck, testes unitários, integração, E2E e benchmarks aplicáveis; guardar resultados reais.
4. Revisar diff, precisão, segurança, portabilidade, desempenho e docs.
5. Corrigir, repetir testes, abrir PR com evidências, riscos, comandos e screenshots de UI.
6. Merge apenas com gates verdes, sem bloqueadores, conforme autorização do proprietário. Nunca contornar proteções.
7. Atualizar roadmap/changelog e iniciar próximo ciclo dentro do escopo aprovado.

## Ambiente remoto

Usar ambiente isolado; Desktop Commander autorizado em pasta temporária quando necessário. Reportar máquina, caminho e alterações. Não instalar globalmente, mudar configurações, tocar projetos alheios, expor credenciais ou apagar dados sem autorização.

## Definition of done

Requisitos rastreáveis; testes, docs e exemplos coerentes; acessibilidade; limitações explícitas; nenhuma regressão crítica. Informar bloqueios e testes não executados. Não prometer resolução universal de dispatch dinâmico.
