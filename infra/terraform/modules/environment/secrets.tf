# Segredos no Secrets Manager, injetados nas tasks do ECS como variáveis de ambiente.
# Três segredos JSON por ambiente (cada segredo custa US$ 0,40/mês; um por variável sairia caro):
#   <ambiente>/runtime   gerado aqui: URLs do banco (app_user, migrator) e do Redis, cookie do WorkOS,
#                        token do Platform Admin
#   <ambiente>/db-admin  gerado aqui: URL do usuário master do RDS, só para a task db-bootstrap
#   <ambiente>/external  criado vazio; os valores (WorkOS, Claude API, Voyage, Jira, GitHub App,
#                        Sentry) são preenchidos à mão no console da AWS
# Os valores gerados ficam também no estado do Terraform (bucket privado, criptografado, só TLS).

resource "random_password" "workos_cookie" {
  length  = 64
  special = false
}

resource "random_password" "platform_admin_token" {
  length  = 64
  special = false
}

locals {
  db_host = aws_db_instance.this.address

  runtime_secret = {
    DATABASE_URL           = "postgresql://app_user:${random_password.db_app_user.result}@${local.db_host}:5432/issue_pilot?sslmode=require"
    DATABASE_MIGRATOR_URL  = "postgresql://migrator:${random_password.db_migrator.result}@${local.db_host}:5432/issue_pilot?sslmode=require"
    REDIS_URL              = "rediss://:${random_password.redis_auth.result}@${aws_elasticache_replication_group.this.primary_endpoint_address}:6379"
    WORKOS_COOKIE_PASSWORD = random_password.workos_cookie.result
    PLATFORM_ADMIN_TOKEN   = random_password.platform_admin_token.result
  }
}

resource "aws_secretsmanager_secret" "runtime" {
  name                    = "${local.name}/runtime"
  description             = "Gerado pelo Terraform: banco, Redis, cookie do WorkOS e token do Platform Admin"
  recovery_window_in_days = 7
}

resource "aws_secretsmanager_secret_version" "runtime" {
  secret_id     = aws_secretsmanager_secret.runtime.id
  secret_string = jsonencode(local.runtime_secret)
}

resource "aws_secretsmanager_secret" "db_admin" {
  name                    = "${local.name}/db-admin"
  description             = "Gerado pelo Terraform: usuario master do RDS (so pnpm db:bootstrap)"
  recovery_window_in_days = 7
}

resource "aws_secretsmanager_secret_version" "db_admin" {
  secret_id = aws_secretsmanager_secret.db_admin.id
  secret_string = jsonencode({
    DATABASE_ADMIN_URL = "postgresql://issue_pilot_admin:${random_password.db_admin.result}@${local.db_host}:5432/issue_pilot?sslmode=require"
  })
}

# Sem aws_secretsmanager_secret_version: o valor é colocado à mão e o Terraform nunca o vê.
resource "aws_secretsmanager_secret" "external" {
  name                    = "${local.name}/external"
  description             = "Preenchido a mao: chaves ${join(", ", var.external_secret_keys)}"
  recovery_window_in_days = 7
}
