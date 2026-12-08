variable "environment" {
  description = "staging ou production."
  type        = string

  validation {
    condition     = contains(["staging", "production"], var.environment)
    error_message = "environment deve ser staging ou production."
  }
}

variable "region" {
  type    = string
  default = "sa-east-1"
}

variable "github_repository" {
  description = "dono/nome do repositório; o papel de deploy só aceita jobs do environment homônimo."
  type        = string
}

# --- Domínio -----------------------------------------------------------------------------

variable "public_hostname" {
  description = "Host público do ambiente (ex.: staging.issuepilot.com.br)."
  type        = string
}

variable "route53_zone_id" {
  description = <<-EOT
    Hosted zone do Route 53 que responde por public_hostname. Com ela: certificado ACM, HTTPS e
    registro DNS. Sem ela (null), o ambiente fica em HTTP no DNS do ALB, sem certificado.
  EOT
  type        = string
  default     = null
}

# --- Rede --------------------------------------------------------------------------------

variable "vpc_cidr" {
  type = string
}

# --- Banco -------------------------------------------------------------------------------

variable "db_instance_class" {
  type = string
}

variable "db_allocated_storage_gb" {
  type    = number
  default = 20
}

variable "db_max_allocated_storage_gb" {
  type    = number
  default = 100
}

variable "db_backup_retention_days" {
  type = number
}

variable "db_deletion_protection" {
  type = bool
}

variable "db_skip_final_snapshot" {
  type = bool
}

# --- Redis -------------------------------------------------------------------------------

variable "redis_node_type" {
  type    = string
  default = "cache.t4g.micro"
}

# --- ECS ---------------------------------------------------------------------------------

variable "services" {
  description = "Tamanho e quantidade de tasks por serviço (cpu em unidades, memory em MiB)."
  type = map(object({
    cpu           = number
    memory        = number
    desired_count = number
  }))

  validation {
    condition     = alltrue([for name in ["api", "worker", "web"] : contains(keys(var.services), name)])
    error_message = "services precisa de api, worker e web."
  }
}

variable "use_fargate_spot" {
  description = "Serviços em FARGATE_SPOT (~70% mais barato, pode ser interrompido). Bom para staging."
  type        = bool
  default     = false
}

variable "initial_image_tag" {
  description = <<-EOT
    Tag usada só na primeira task definition criada pelo Terraform. Depois, quem troca a imagem é o
    pipeline (infra/scripts/deploy-ecs.sh), e o Terraform ignora a task definition do serviço.
  EOT
  type        = string
  default     = "initial"
}

variable "log_retention_days" {
  type    = number
  default = 30
}

# --- Configuração da aplicação -----------------------------------------------------------

variable "app_config" {
  description = "Variáveis não secretas da aplicação (.env.example). As de URL, banco, S3 e KMS são calculadas."
  type        = map(string)
  default = {
    LOG_LEVEL                                       = "info"
    CLI_DEVICE_CODE_TTL_SECONDS                     = "600"
    CLI_DEVICE_POLL_INTERVAL_SECONDS                = "5"
    CLI_TOKEN_TTL_DAYS                              = "90"
    EMBEDDINGS_PROVIDER                             = "voyage"
    EMBEDDINGS_MODEL                                = "voyage-3.5"
    EMBEDDINGS_DIMENSIONS                           = "1024"
    ANTHROPIC_MODEL                                 = "claude-sonnet-5-5"
    RULE_CONFLICT_TIMEOUT_MS                        = "15000"
    PLUGIN_MIN_VERSION                              = "0.1.0"
    SPEC_GENERATING_TIMEOUT_MINUTES                 = "120"
    SYNC_MAX_ATTEMPTS                               = "8"
    RATE_LIMIT_PER_TOKEN_PER_MINUTE                 = "600"
    RATE_LIMIT_DEVICE_FLOW_PER_IP_PER_MINUTE        = "10"
    RATE_LIMIT_DEVICE_APPROVAL_PER_USER_PER_MINUTE  = "10"
    KNOWLEDGE_SEARCH_RATE_LIMIT_PER_USER_PER_MINUTE = "30"
    # A API fica atrás do ALB: o IP do cliente (limite por IP) vem do X-Forwarded-For dele.
    TRUST_PROXY_HOPS = "1"
  }
}

variable "external_secret_keys" {
  description = <<-EOT
    Chaves do segredo "<ambiente>/external" no Secrets Manager, preenchido à mão no console.
    Toda chave listada aqui precisa existir no JSON do segredo (pode ser string vazia), senão a task não sobe.
  EOT
  type        = list(string)
  default = [
    "WORKOS_API_KEY",
    "WORKOS_CLIENT_ID",
    "ANTHROPIC_API_KEY",
    "VOYAGE_API_KEY",
    "JIRA_OAUTH_CLIENT_ID",
    "JIRA_OAUTH_CLIENT_SECRET",
    "GITHUB_APP_ID",
    "GITHUB_APP_SLUG",
    "GITHUB_APP_PRIVATE_KEY",
    "GITHUB_APP_WEBHOOK_SECRET",
    "GITHUB_APP_CLIENT_ID",
    "GITHUB_APP_CLIENT_SECRET",
    "SENTRY_DSN",
  ]
}

# --- Promoção e alertas ------------------------------------------------------------------

variable "promote_from_environment" {
  description = "Ambiente cuja revisão implantada este ambiente pode ler para promover (production ← staging)."
  type        = string
  default     = null
}

variable "alert_email" {
  description = "E-mail inscrito no tópico SNS de alarmes (null = sem inscrição)."
  type        = string
  default     = null
}
