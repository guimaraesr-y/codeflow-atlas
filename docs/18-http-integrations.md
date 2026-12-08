# 18 — Integrações HTTP cross-language (5c)

O motor identifica chamadas fetch globais não sombreadas (JS/TS) e APIs importadas requests/httpx (Python) com URL HTTP(S) literal, verbo estático e path literal. Cria fronteira HTTP externa; não faz requisição de rede. Sem configuração explícita não conecta a entrada local.

## Configuração opt-in

Arquivo codeflow.config.json na raiz do workspace, lido pela descoberta segura, sem executar conteúdo. Exemplo:

\`\`\`json
{
  "services": [
    {"origin": "https://api.example.test", "root": "backend"},
    {"origin": "http://frontend.test", "root": "frontend"}
  ]
}
\`\`\`

Cada origem canônica única mapeia a uma raiz relativa de serviço (ou "." para todo o workspace). O arquivo deve estar incluído na descoberta; configurações aninhadas não definem serviços. Sem traversal, credenciais, query string, fragmento ou origem duplicada. Config inválida gera diagnóstico e não cria links. Config entra no hash de cache. Não prova que o serviço está implantado; é uma declaração fornecida pelo usuário.

## Associação

Exige origem configurada, path literal exato (inclusive trailing slash), verbo HTTP exato e entrada na raiz configurada da outra linguagem. O resultado é http_candidate inferido com evidência do cliente e do ponto de entrada, hash da configuração e contrato nos atributos. Múltiplas entradas compatíveis geram ambiguous com candidateGroupId compartilhado, sem eleger um alvo. A fronteira externa original permanece; consultas podem filtrar resolução/tipo. A associação roda depois de mesclar fatos atuais, não fica gravada nas partições individuais.

Não há associação por nome, host desconhecido, path parcial ou prefixo dinâmico. ANY, parâmetros de rota, query strings, credenciais, URLs calculadas, Axios, instâncias Session/Client, fetch options spreads, métodos dinâmicos e eventos/brokers não são modelados neste recorte. Não implica execução real, reachability, middleware ou prefixos externos; path de entrada pode ser local ao framework. Metadados HTTP podem conter hosts e paths sensíveis. Não armazena query strings no contrato. Limites: 100 serviços, 1000 operações por arquivo no cliente, 100k comparações e 10k links no orquestrador. O ciclo 5 mantém lacunas de cobertura e eventos.

Testes: ambos os sentidos entre TS/Python, serviço incorreto, raiz incorreta, ausência de config, ambiguidade, método/path divergentes, clientes sombreados e config insegura. Index-0.8 invalida caches antigos.
