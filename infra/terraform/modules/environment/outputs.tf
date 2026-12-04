output "app_url" {
  description = "APP_URL do ambiente (variável APP_URL do environment no GitHub)."
  value       = local.app_url
}

output "alb_dns_name" {
  value = aws_lb.this.dns_name
}

output "github_deploy_role_arn" {
  description = "Variável AWS_DEPLOY_ROLE_ARN do environment no GitHub."
  value       = aws_iam_role.deploy.arn
}

output "external_secret_name" {
  description = "Segredo a preencher à mão no Secrets Manager (JSON com as chaves de external_secret_keys)."
  value       = aws_secretsmanager_secret.external.name
}

output "external_secret_keys" {
  value = var.external_secret_keys
}

output "ecs_cluster" {
  value = aws_ecs_cluster.this.name
}

output "db_endpoint" {
  value = aws_db_instance.this.address
}
