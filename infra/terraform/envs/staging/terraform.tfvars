github_repository = "luigimqf/issuepilot"

# Domínio provisório (ADR-0006). Troque aqui e no .env antes do lançamento.
public_hostname = "staging.issue-pilot.example"

# Sem hosted zone, o ambiente fica em HTTP no DNS do ALB: issue-pilot.example não recebe certificado.
# Com o domínio definitivo no Route 53, preencha o id da zona para ativar HTTPS e o registro DNS.
route53_zone_id = null
