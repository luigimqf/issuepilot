# ECS Fargate: serviços api, worker e web + tasks avulsas migrate e db-bootstrap (rodadas pelo pipeline).
# Todas as task definitions têm um único container chamado "app" (infra/scripts/deploy-ecs.sh conta com isso).

resource "aws_ecs_cluster" "this" {
  name = local.name

  setting {
    name  = "containerInsights"
    value = "disabled"
  }
}

resource "aws_ecs_cluster_capacity_providers" "this" {
  cluster_name       = aws_ecs_cluster.this.name
  capacity_providers = ["FARGATE", "FARGATE_SPOT"]

  default_capacity_provider_strategy {
    capacity_provider = local.capacity_provider
    weight            = 1
  }
}

resource "aws_cloudwatch_log_group" "app" {
  for_each = toset(["api", "worker", "web", "migrate"])

  name              = "/ecs/${local.name}/${each.key}"
  retention_in_days = var.log_retention_days
}

locals {
  capacity_provider = var.use_fargate_spot ? "FARGATE_SPOT" : "FARGATE"

  # Variáveis não secretas comuns (.env.example). S3 usa a credencial da task role (sem chave de acesso).
  common_env = merge(var.app_config, {
    NODE_ENV                = "production"
    APP_URL                 = local.app_url
    API_URL                 = local.api_url
    MCP_API_URL             = local.api_url
    AWS_REGION              = var.region
    S3_REGION               = var.region
    S3_BUCKET               = aws_s3_bucket.knowledge.bucket
    KMS_PROVIDER            = "aws"
    KMS_KEY_ID              = aws_kms_key.tenant_data.arn
    IDENTITY_PROVIDER       = "workos"
    WORKOS_REDIRECT_URI     = "${local.app_url}/auth/callback"
    JIRA_OAUTH_REDIRECT_URI = "${local.api_url}/integrations/jira/oauth/callback"
  })

  web_external_keys = [
    for key in ["WORKOS_API_KEY", "WORKOS_CLIENT_ID", "SENTRY_DSN"] : key
    if contains(var.external_secret_keys, key)
  ]

  # name => { cpu, memory, image, command, port, env extra, chaves de cada segredo, task role }
  tasks = {
    api = {
      cpu           = var.services.api.cpu
      memory        = var.services.api.memory
      image_repo    = "api"
      command       = null
      port          = 3001
      log_group     = "api"
      extra_env     = { API_PORT = "3001" }
      runtime_keys  = ["DATABASE_URL", "REDIS_URL", "WORKOS_COOKIE_PASSWORD", "PLATFORM_ADMIN_TOKEN"]
      external_keys = var.external_secret_keys
      admin_keys    = []
      task_role     = true
    }
    worker = {
      cpu           = var.services.worker.cpu
      memory        = var.services.worker.memory
      image_repo    = "worker"
      command       = null
      port          = null
      log_group     = "worker"
      extra_env     = {}
      runtime_keys  = ["DATABASE_URL", "REDIS_URL"]
      external_keys = var.external_secret_keys
      admin_keys    = []
      task_role     = true
    }
    web = {
      cpu           = var.services.web.cpu
      memory        = var.services.web.memory
      image_repo    = "web"
      command       = null
      port          = 3000
      log_group     = "web"
      extra_env     = {}
      runtime_keys  = ["WORKOS_COOKIE_PASSWORD"]
      external_keys = local.web_external_keys
      admin_keys    = []
      task_role     = false
    }
    migrate = {
      cpu           = 256
      memory        = 1024
      image_repo    = "migrate"
      command       = ["pnpm", "db:migrate"]
      port          = null
      log_group     = "migrate"
      extra_env     = {}
      runtime_keys  = ["DATABASE_MIGRATOR_URL"]
      external_keys = []
      admin_keys    = []
      task_role     = false
    }
    "db-bootstrap" = {
      cpu           = 256
      memory        = 1024
      image_repo    = "migrate"
      command       = ["pnpm", "db:bootstrap"]
      port          = null
      log_group     = "migrate"
      extra_env     = {}
      runtime_keys  = ["DATABASE_URL", "DATABASE_MIGRATOR_URL"]
      external_keys = []
      admin_keys    = ["DATABASE_ADMIN_URL"]
      task_role     = false
    }
  }

  container_secrets = {
    for name, task in local.tasks : name => concat(
      [for key in task.runtime_keys : { name = key, valueFrom = "${aws_secretsmanager_secret.runtime.arn}:${key}::" }],
      [for key in task.external_keys : { name = key, valueFrom = "${aws_secretsmanager_secret.external.arn}:${key}::" }],
      [for key in task.admin_keys : { name = key, valueFrom = "${aws_secretsmanager_secret.db_admin.arn}:${key}::" }],
    )
  }
}

resource "aws_ecs_task_definition" "app" {
  for_each = local.tasks

  family                   = "${local.name}-${each.key}"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = tostring(each.value.cpu)
  memory                   = tostring(each.value.memory)
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = each.value.task_role ? aws_iam_role.task.arn : null

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }

  container_definitions = jsonencode([merge(
    {
      name      = "app"
      image     = "${data.aws_ecr_repository.app[each.value.image_repo].repository_url}:${var.initial_image_tag}"
      essential = true
      environment = [
        for key, value in merge(local.common_env, each.value.extra_env) : { name = key, value = value }
      ]
      secrets = local.container_secrets[each.key]
      logConfiguration = {
        logDriver = "awslogs"
        options = {
          awslogs-group         = aws_cloudwatch_log_group.app[each.value.log_group].name
          awslogs-region        = var.region
          awslogs-stream-prefix = each.key
        }
      }
      stopTimeout = 30
    },
    each.value.command == null ? {} : { command = each.value.command },
    each.value.port == null ? {} : { portMappings = [{ containerPort = each.value.port, protocol = "tcp" }] },
  )])
}

resource "aws_ecs_service" "app" {
  for_each = toset(["api", "worker", "web"])

  name            = each.key
  cluster         = aws_ecs_cluster.this.id
  task_definition = aws_ecs_task_definition.app[each.key].arn
  desired_count   = var.services[each.key].desired_count
  propagate_tags  = "SERVICE"

  capacity_provider_strategy {
    capacity_provider = local.capacity_provider
    weight            = 1
  }

  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 200

  # Deploy que não estabiliza volta sozinho para a task definition anterior.
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  health_check_grace_period_seconds = each.key == "worker" ? null : 60

  network_configuration {
    subnets          = aws_subnet.public[*].id
    security_groups  = [aws_security_group.tasks.id]
    assign_public_ip = true
  }

  dynamic "load_balancer" {
    for_each = each.key == "worker" ? [] : [1]

    content {
      target_group_arn = aws_lb_target_group.app[each.key].arn
      container_name   = "app"
      container_port   = local.tasks[each.key].port
    }
  }

  # A imagem é trocada pelo pipeline (novas revisões da task definition). Mudou uma variável aqui?
  # O Terraform registra uma revisão nova e o próximo deploy a usa como base.
  lifecycle {
    ignore_changes = [task_definition]
  }

  depends_on = [aws_lb_listener.http, aws_lb_listener_rule.api, aws_ecs_cluster_capacity_providers.this]
}
