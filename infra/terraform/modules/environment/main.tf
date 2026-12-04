# Um ambiente completo do issue-pilot (ADR-0006): rede, RDS PostgreSQL 16 + pgvector, ElastiCache
# Redis, S3, KMS, Secrets Manager, ALB, ECS Fargate (api, worker, web + tasks avulsas de migração),
# papel de deploy do GitHub Actions e alarmes. staging e production chamam este módulo.

terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }
}

data "aws_caller_identity" "current" {}

data "aws_ecr_repository" "app" {
  for_each = toset(["api", "worker", "web", "migrate"])
  name     = "issue-pilot/${each.key}"
}

data "aws_iam_openid_connect_provider" "github" {
  url = "https://token.actions.githubusercontent.com"
}

locals {
  name       = "issue-pilot-${var.environment}"
  account_id = data.aws_caller_identity.current.account_id
  https      = var.route53_zone_id != null

  # URLs públicas: APP_URL e API_URL nunca ficam fixas no código (AGENTS.md).
  app_url = local.https ? "https://${var.public_hostname}" : "http://${aws_lb.this.dns_name}"
  api_url = "${local.app_url}/api"

  ecr_registry = "${local.account_id}.dkr.ecr.${var.region}.amazonaws.com"
  param_prefix = "/issue-pilot/${var.environment}"
}
