github_repository = "luigimqf/issuepilot"

# Domínio (ADR-0006).
public_hostname = "staging.issuepilot.com.br"

# Sem hosted zone, o ambiente fica em HTTP no DNS do ALB. Na fase B do plano de custo
# (infra/README.md), crie a zona issuepilot.com.br no Route 53 e preencha o id para ativar HTTPS e o DNS.
route53_zone_id = null
