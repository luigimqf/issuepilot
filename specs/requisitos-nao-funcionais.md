# Requisitos não funcionais

> Números concretos. "Rápido" não é testável; "p95 < 300 ms" é.
> Valores aprovados em 2026-12-01.

## Desempenho
- **Tempo de resposta da API (p95):** < 300 ms em leituras; < 1 s em escritas (efeitos externos ficam assíncronos).
- **Validação de conflito no servidor (p95):** < 15 s (inclui a chamada à Claude API).
- **Busca na base de conhecimento (p95):** < 800 ms.
- **Ingestão de documento:** PDF de até 20 MB indexado em < 5 min.
- **Carregamento da primeira tela do console (LCP, banda larga):** < 2,5 s.
- **Sincronização de status com o issue tracker:** refletida no Jira em < 1 min (p95).
- **Usuários simultâneos esperados no primeiro ano:** até 50.
- **Volume de dados esperado no primeiro ano:** até 20 tenants, 500 usuários, ~5.000 tarefas, ~10.000 documentos (~500 mil chunks).

## Disponibilidade e recuperação
- **Disponibilidade alvo:** 99,5% (API e console).
- **Backup:** RDS com backup automático diário e PITR; retenção de 30 dias em produção e 7 dias em staging. Bucket S3 com versionamento.
- **Perda máxima de dados tolerada (RPO):** 15 min.
- **Tempo máximo para voltar ao ar (RTO):** 4 h.
- **Degradação:** se o Jira ou o GitHub estiverem fora, a pipeline interna continua; sincronizações ficam pendentes e são reprocessadas (8 tentativas, espera exponencial até 1 h). Se a Claude API estiver fora, feedback e `save_spec` falham com mensagem clara e podem ser repetidos; nada é aceito sem validação.

## Segurança
- **Autenticação:** console via WorkOS AuthKit; plugin/MCP via token de CLI emitido por device flow (RFC 8628), válido por 90 dias, renovado no uso e revogável no console. SSO/SAML fora do MVP.
- **Autorização:** RBAC com 5 papéis base e permissões restritas por projeto; multi-tenant com Postgres RLS em toda tabela de negócio.
- **Dados sensíveis armazenados:** credenciais de integração (envelope encryption com AWS KMS, chave de dados por tenant, nunca devolvidas pela API); tokens de CLI (só hash SHA-256); documentos da empresa (S3 com SSE-KMS, prefixo por tenant).
- **Prompt injection:** conteúdo de tarefas, comentários e documentos tratado como dado, delimitado e nunca concatenado a instruções.
- **Segredos fora do LLM:** varredura de segredos em todo contexto servido pela API/MCP e antes de qualquer chamada à Claude API ou à Voyage.
- **Menor privilégio:** tokens de integração com escopo mínimo; o dev só vê tarefas e projetos aos quais tem acesso.
- **Webhooks:** assinatura verificada com o segredo do app de cada fornecedor (GitHub: HMAC-SHA256 com o segredo do GitHub App; Jira: JWT assinado com o client secret do app OAuth) antes de ler o banco, e idempotência por id de entrega (ADR-0008).
- **Limite de requisições (rate limit):** 600 req/min por token de CLI. Device flow: 10 req/min por IP para iniciar o fluxo e para consultas com `deviceCode` desconhecido; a consulta de um código válido é limitada pelo próprio código (intervalo de 5 s, `SLOW_DOWN`); 10 consultas ou confirmações de código por minuto por usuário no console. Busca na base de conhecimento: 30 buscas por minuto por usuário. Acima do limite, 429 `RATE_LIMITED` com `Retry-After`.
- **Auditoria:** toda transição de estado, checkpoint aprovado, versão de spec, feedback (aceito, recusado, mudança de escopo, override), resultado de gate, pedido e decisão de override, decisão de mudança de escopo, mudança de regra, de papel, de integração, de mapeamento e de configuração do tenant, emissão e revogação de token de CLI. Registro: quem (inclusive agente e em nome de quem), o quê, quando, em qual versão da spec, com qual regra citada.

## Privacidade e LGPD
- **Dados pessoais coletados e base legal:** nome e e-mail dos usuários dos tenants e ids de conta no Jira/GitHub (execução de contrato). Dados pessoais mínimos; nenhum dado pessoal em logs.
- **Exclusão de conta e exportação de dados:** exclusão de todos os dados por tenant no MVP (banco, vetores e objetos no S3), com aprovação humana; anonimização de usuário sob pedido. Exportação de dados: Depois.
- **Retenção de dados:** eventos de auditoria 5 anos; logs 30 dias; entregas de webhook 30 dias; documentos enquanto ativos (arquivados saem da busca e são apagados com o tenant).
- **Região de hospedagem dos dados:** Brasil, AWS sa-east-1. Chamadas à Claude API e à Voyage AI enviam apenas o trecho necessário, após a varredura de segredos.
- **Métricas por pessoa:** pós-MVP; agregado por equipe por padrão, por pessoa só se o tenant habilitar.

## Acessibilidade e compatibilidade
- **Nível de acessibilidade:** WCAG 2.2 AA no console.
- **Navegadores e dispositivos:** console em desktop; últimas 2 versões de Chrome, Edge, Firefox e Safari.
- **Plugin:** compatível com a versão do Claude Code que suporta plugins com commands, agents, skills, hooks e `.mcp.json`; versão mínima do plugin definida em `PLUGIN_MIN_VERSION` e checada pelo `/issue-pilot:doc`.
- **Idiomas:** só pt-BR no MVP.
- **Fuso e formatos:** UTC no banco; America/Sao_Paulo e dd/mm/aaaa HH:mm na UI.

## Observabilidade
- **Logs:** JSON estruturado com `tenant_id` e `request_id`, sem dados pessoais nem tokens; CloudWatch Logs, retenção de 30 dias.
- **Métricas e alertas (CloudWatch Alarms):** fila de sincronização parada > 10 min; taxa de 5xx > 2% em 5 min; jobs de ingestão falhando > 3 em 15 min; webhooks rejeitados por assinatura > 10 em 15 min; consumo diário de IA acima de 150% da média.
- **Rastreamento de erros:** Sentry (API, worker, web).

## Custo
- **Teto mensal de infraestrutura:** US$ 350 (AWS: staging + produção pequenos).
- **Teto mensal de APIs pagas (incluindo IA):** US$ 150 (Claude API, Voyage AI, WorkOS).
- **Controle:** alerta de orçamento no AWS Budgets em 80% e 100%; `ai_usage_records` permite ver o custo de IA por tenant e por tarefa.
