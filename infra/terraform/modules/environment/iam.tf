# Papéis: execução das tasks (ECR, logs, segredos), aplicação (S3 e KMS dos tenants) e deploy do
# GitHub Actions (só jobs do environment homônimo no GitHub, que em produção exige aprovação).

data "aws_iam_policy_document" "ecs_tasks_trust" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

# --- Execução: puxar imagem, escrever logs, ler segredos ---------------------------------

resource "aws_iam_role" "execution" {
  name               = "${local.name}-ecs-execution"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_trust.json
}

resource "aws_iam_role_policy_attachment" "execution" {
  role       = aws_iam_role.execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

data "aws_iam_policy_document" "execution_secrets" {
  statement {
    actions = ["secretsmanager:GetSecretValue"]
    resources = [
      aws_secretsmanager_secret.runtime.arn,
      aws_secretsmanager_secret.external.arn,
      aws_secretsmanager_secret.db_admin.arn,
    ]
  }
}

resource "aws_iam_role_policy" "execution_secrets" {
  name   = "secrets"
  role   = aws_iam_role.execution.id
  policy = data.aws_iam_policy_document.execution_secrets.json
}

# --- Aplicação (api e worker): documentos no S3 e envelope encryption no KMS --------------

resource "aws_iam_role" "task" {
  name               = "${local.name}-app"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_trust.json
}

data "aws_iam_policy_document" "task" {
  statement {
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.knowledge.arn]
  }

  statement {
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:DeleteObjectVersion"]
    resources = ["${aws_s3_bucket.knowledge.arn}/tenants/*"]
  }

  statement {
    actions   = ["kms:Decrypt", "kms:Encrypt", "kms:GenerateDataKey", "kms:DescribeKey"]
    resources = [aws_kms_key.tenant_data.arn]
  }
}

resource "aws_iam_role_policy" "task" {
  name   = "tenant-data"
  role   = aws_iam_role.task.id
  policy = data.aws_iam_policy_document.task.json
}

# --- Deploy pelo GitHub Actions ----------------------------------------------------------

data "aws_iam_policy_document" "deploy_trust" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [data.aws_iam_openid_connect_provider.github.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    # O GitHub só emite este "sub" para jobs que declaram `environment: <ambiente>`; as regras de
    # proteção do environment (revisor obrigatório, só a main) valem antes de o job rodar.
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values   = ["repo:${var.github_repository}:environment:${var.environment}"]
    }
  }
}

resource "aws_iam_role" "deploy" {
  name               = "${local.name}-github-deploy"
  description        = "GitHub Actions: migracoes e deploy no ECS de ${var.environment}"
  assume_role_policy = data.aws_iam_policy_document.deploy_trust.json
}

locals {
  ecs_arn_prefix = "arn:aws:ecs:${var.region}:${local.account_id}"
  ssm_arn_prefix = "arn:aws:ssm:${var.region}:${local.account_id}:parameter"
}

data "aws_iam_policy_document" "deploy" {
  # RegisterTaskDefinition/DescribeTaskDefinition não aceitam restrição por recurso.
  statement {
    actions   = ["ecs:RegisterTaskDefinition", "ecs:DescribeTaskDefinition"]
    resources = ["*"]
  }

  statement {
    actions   = ["ecs:UpdateService", "ecs:DescribeServices"]
    resources = ["${local.ecs_arn_prefix}:service/${aws_ecs_cluster.this.name}/*"]
  }

  statement {
    actions = ["ecs:RunTask"]
    resources = [
      "${local.ecs_arn_prefix}:task-definition/${local.name}-migrate:*",
      "${local.ecs_arn_prefix}:task-definition/${local.name}-db-bootstrap:*",
    ]

    condition {
      test     = "ArnEquals"
      variable = "ecs:cluster"
      values   = [aws_ecs_cluster.this.arn]
    }
  }

  statement {
    actions   = ["ecs:DescribeTasks"]
    resources = ["${local.ecs_arn_prefix}:task/${aws_ecs_cluster.this.name}/*"]
  }

  statement {
    actions   = ["iam:PassRole"]
    resources = [aws_iam_role.execution.arn, aws_iam_role.task.arn]

    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["ecs-tasks.amazonaws.com"]
    }
  }

  statement {
    actions   = ["ecr:DescribeImages"]
    resources = [for repo in data.aws_ecr_repository.app : repo.arn]
  }

  statement {
    actions = ["ssm:GetParameter"]
    resources = concat(
      ["${local.ssm_arn_prefix}${local.param_prefix}/*"],
      var.promote_from_environment == null ? [] : [
        "${local.ssm_arn_prefix}/issue-pilot/${var.promote_from_environment}/deployed-revision",
      ],
    )
  }

  statement {
    actions   = ["ssm:PutParameter"]
    resources = ["${local.ssm_arn_prefix}${local.param_prefix}/deployed-revision"]
  }
}

resource "aws_iam_role_policy" "deploy" {
  name   = "ecs-deploy"
  role   = aws_iam_role.deploy.id
  policy = data.aws_iam_policy_document.deploy.json
}
