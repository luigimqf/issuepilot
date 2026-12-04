# O que o pipeline precisa saber do ambiente, lido por infra/scripts/deploy-ecs.sh.
# Parâmetro String do SSM (gratuito); não contém segredo.
resource "aws_ssm_parameter" "deploy" {
  name        = "${local.param_prefix}/deploy"
  description = "Configuracao de deploy lida pelo GitHub Actions"
  type        = "String"

  value = jsonencode({
    cluster        = aws_ecs_cluster.this.name
    familyPrefix   = local.name
    services       = ["api", "worker", "web"]
    subnets        = aws_subnet.public[*].id
    securityGroups = [aws_security_group.tasks.id]
    ecrRegistry    = local.ecr_registry
    migrateLogs    = aws_cloudwatch_log_group.app["migrate"].name
    appUrl         = local.app_url
  })
}

# `${param_prefix}/deployed-revision` (SHA implantado) é escrito pelo próprio pipeline ao fim de
# cada deploy, fora do Terraform. Na ausência dele, o pipeline trata o deploy como o primeiro.
