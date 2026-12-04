# Recursos da conta, compartilhados pelos ambientes:
# - provedor OIDC do GitHub Actions (sem chave de acesso de longa duração no GitHub);
# - repositórios ECR (a mesma imagem testada em staging é promovida para produção);
# - papel do GitHub que publica imagens (só a partir da `main`);
# - AWS Budgets com alerta em 80% e 100% do teto mensal.

terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  # Bucket via `terraform init -backend-config="bucket=issue-pilot-tfstate-<ACCOUNT_ID>"` (infra/README.md).
  backend "s3" {
    key            = "shared/terraform.tfstate"
    region         = "sa-east-1"
    dynamodb_table = "issue-pilot-tfstate-lock"
    encrypt        = true
  }
}

provider "aws" {
  region = var.region

  default_tags {
    tags = {
      Project   = "issue-pilot"
      ManagedBy = "terraform"
      Stack     = "shared"
    }
  }
}

locals {
  apps = toset(["api", "worker", "web", "migrate"])
}

# --- OIDC do GitHub Actions ---------------------------------------------------------------

resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
}

# --- ECR ---------------------------------------------------------------------------------

resource "aws_ecr_repository" "app" {
  for_each = local.apps

  name = "issue-pilot/${each.key}"
  # Tag = SHA do commit; imutável para que produção rode exatamente o que passou em staging.
  image_tag_mutability = "IMMUTABLE"

  image_scanning_configuration {
    scan_on_push = true
  }

  encryption_configuration {
    encryption_type = "AES256"
  }
}

resource "aws_ecr_lifecycle_policy" "app" {
  for_each   = aws_ecr_repository.app
  repository = each.value.name

  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Mantém as ${var.ecr_images_to_keep} imagens mais recentes (rollback por SHA)"
      selection = {
        tagStatus   = "any"
        countType   = "imageCountMoreThan"
        countNumber = var.ecr_images_to_keep
      }
      action = { type = "expire" }
    }]
  })
}

# --- Papel do GitHub que publica imagens --------------------------------------------------

data "aws_iam_policy_document" "build_trust" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    # Só jobs sem environment rodando na `main` (push ou workflow_dispatch na main).
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values   = ["repo:${var.github_repository}:ref:refs/heads/main"]
    }
  }
}

resource "aws_iam_role" "github_build" {
  name               = "issue-pilot-github-build"
  description        = "GitHub Actions: build e push das imagens no ECR (só a partir da main)"
  assume_role_policy = data.aws_iam_policy_document.build_trust.json
}

data "aws_iam_policy_document" "build" {
  statement {
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }

  statement {
    actions = [
      "ecr:BatchCheckLayerAvailability",
      "ecr:BatchGetImage",
      "ecr:CompleteLayerUpload",
      "ecr:DescribeImages",
      "ecr:GetDownloadUrlForLayer",
      "ecr:InitiateLayerUpload",
      "ecr:PutImage",
      "ecr:UploadLayerPart",
    ]
    resources = [for repo in aws_ecr_repository.app : repo.arn]
  }
}

resource "aws_iam_role_policy" "github_build" {
  name   = "ecr-push"
  role   = aws_iam_role.github_build.id
  policy = data.aws_iam_policy_document.build.json
}

# --- Orçamento ---------------------------------------------------------------------------

resource "aws_budgets_budget" "monthly" {
  name         = "issue-pilot-mensal"
  budget_type  = "COST"
  limit_amount = tostring(var.monthly_budget_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  dynamic "notification" {
    for_each = [80, 100]

    content {
      comparison_operator        = "GREATER_THAN"
      threshold                  = notification.value
      threshold_type             = "PERCENTAGE"
      notification_type          = "ACTUAL"
      subscriber_email_addresses = [var.alert_email]
    }
  }
}
