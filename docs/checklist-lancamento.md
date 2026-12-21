# Checklist antes do primeiro deploy em produção

## Produto
- [ ] Todos os requisitos marcados `MVP` em `specs/product.md` estão concluídos
- [ ] Todas as "perguntas em aberto" do PRD foram respondidas ou adiadas conscientemente
- [ ] Textos revisados por um humano (ortografia, tom)

## Qualidade
- [ ] CI verde na `main`
- [ ] Testes de aceite de todas as jornadas passando em staging
- [ ] Console testado em desktop nos navegadores definidos em `specs/requisitos-nao-funcionais.md`
- [ ] Plugin testado na versão mínima suportada do Claude Code

## Segurança e privacidade
- [ ] Segredos de produção diferentes dos de staging
- [ ] HTTPS, cabeçalhos de segurança e rate limit ativos
- [ ] Política de privacidade e termos de uso publicados
- [ ] Fluxo de exclusão/exportação de dados (LGPD), se aplicável
- [ ] Dependências sem vulnerabilidades críticas conhecidas

## Operação
- [ ] Backup automático configurado **e uma restauração testada**
- [ ] Rastreamento de erros e alerta de queda ativos
- [ ] Procedimento de rollback testado ao menos uma vez
- [ ] Alerta de custo configurado no provedor
- [ ] Domínio, e-mail transacional (SPF/DKIM) e DNS conferidos

## Específico do seu produto
- [ ] Teste de isolamento RLS passando para **todas** as tabelas de negócio, com dois tenants
- [ ] Papel `app_user` sem `BYPASSRLS` e sem `UPDATE`/`DELETE` em `domain_events`
- [ ] Credenciais de integração criptografadas por tenant no KMS de produção; nenhuma rota as devolve
- [ ] Busca vetorial filtrando por tenant e escopo (teste com documentos de dois tenants)
- [ ] Webhooks do Jira e do GitHub com assinatura verificada e idempotência
- [ ] Teste de prompt injection: tarefa e documento com instruções maliciosas não alteram regras nem comportamento
- [ ] Varredura de segredos ativa antes de entregar contexto ao modelo
- [ ] Jornada J2 completa (tarefa → PR mergeado) executada num tenant de staging com Jira e GitHub reais
- [ ] Rotina de exclusão de tenant (LGPD) testada em staging
- [ ] Anonimização de usuário sob pedido (LGPD) e expurgo dos eventos de auditoria com mais de 5 anos: decididos e, se entrarem no lançamento, feitos com ADR própria (`domain_events` recusa `UPDATE` e `DELETE`; a tela Auditoria mostra o nome atual do usuário)
- [ ] Revogação de token de CLI testada (o comando seguinte falha)
- [ ] Faixa de versões do plugin compatíveis com a API publicada
- [ ] Domínio `issuepilot.com.br` no ar: hosted zone no Route 53, servidores DNS trocados no Registro.br (registros existentes recriados antes), `route53_zone_id` nos `terraform.tfvars`, callbacks do Jira, GitHub App e WorkOS apontando para `https://app.issuepilot.com.br`
- [ ] AWS Budgets configurado em 80% e 100% de US$ 350/mês (infraestrutura AWS; as APIs pagas, teto de US$ 150, são acompanhadas nos painéis dos fornecedores)
- [ ] Ferramentas do `security-auditor` (gitleaks, osv-scanner) documentadas no README do plugin
