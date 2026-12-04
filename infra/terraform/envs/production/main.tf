# Produção: deploy manual com aprovação (.github/workflows/deploy-production.yml, environment
# "production" protegido no GitHub). Promove a mesma imagem que passou em staging.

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

  # Bucket via `terraform init -backend-config="bucket=issue-pilot-tfstate-<ACCOUNT_ID>"` (infra/README.md).
  backend "s3" {
    key            = "production/terraform.tfstate"
    region         = "sa-east-1"
    dynamodb_table = "issue-pilot-tfstate-lock"
    encrypt        = true
  }
}

provider "aws" {
  region = "sa-east-1"

  default_tags {
    tags = {
      Project     = "issue-pilot"
      ManagedBy   = "terraform"
      Environment = "production"
    }
  }
}

variable "github_repository" {
  type = string
}

variable "public_hostname" {
  type = string
}

variable "route53_zone_id" {
  type    = string
  default = null
}

variable "alert_email" {
  description = "Passe por TF_VAR_alert_email."
  type        = string
  default     = null
}

module "environment" {
  source = "../../modules/environment"

  environment              = "production"
  github_repository        = var.github_repository
  public_hostname          = var.public_hostname
  route53_zone_id          = var.route53_zone_id
  alert_email              = var.alert_email
  promote_from_environment = "staging"

  vpc_cidr = "10.30.0.0/16"

  db_instance_class        = "db.t4g.small"
  db_backup_retention_days = 30
  db_deletion_protection   = true
  db_skip_final_snapshot   = false

  redis_node_type = "cache.t4g.micro"

  use_fargate_spot = false
  services = {
    api    = { cpu = 256, memory = 512, desired_count = 1 }
    worker = { cpu = 256, memory = 512, desired_count = 1 }
    web    = { cpu = 256, memory = 512, desired_count = 1 }
  }
}

output "app_url" {
  value = module.environment.app_url
}

output "github_deploy_role_arn" {
  value = module.environment.github_deploy_role_arn
}

output "external_secret_name" {
  value = module.environment.external_secret_name
}

output "external_secret_keys" {
  value = module.environment.external_secret_keys
}

output "alb_dns_name" {
  value = module.environment.alb_dns_name
}
