# Alarmes do CloudWatch → SNS → e-mail (specs/requisitos-nao-funcionais.md, Observabilidade).
# Aqui ficam os que dependem só de métricas da AWS. Fila de sync parada, ingestão falhando, webhooks
# rejeitados e consumo de IA dependem de métricas que a aplicação ainda não publica (ver infra/README.md).

resource "aws_sns_topic" "alerts" {
  name = "${local.name}-alerts"
}

resource "aws_sns_topic_subscription" "email" {
  count = var.alert_email == null ? 0 : 1

  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

# Taxa de 5xx (ALB + targets) acima de 2% em 5 min.
resource "aws_cloudwatch_metric_alarm" "http_5xx_rate" {
  alarm_name          = "${local.name}-5xx-acima-de-2pct"
  alarm_description   = "Taxa de respostas 5xx acima de 2% em 5 minutos"
  comparison_operator = "GreaterThanThreshold"
  threshold           = 2
  evaluation_periods  = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  ok_actions          = [aws_sns_topic.alerts.arn]

  metric_query {
    id          = "rate"
    expression  = "IF(requests > 0, 100 * (FILL(elb5xx, 0) + FILL(target5xx, 0)) / requests, 0)"
    label       = "5xx (%)"
    return_data = true
  }

  dynamic "metric_query" {
    for_each = {
      requests  = "RequestCount"
      elb5xx    = "HTTPCode_ELB_5XX_Count"
      target5xx = "HTTPCode_Target_5XX_Count"
    }

    content {
      id = metric_query.key

      metric {
        namespace   = "AWS/ApplicationELB"
        metric_name = metric_query.value
        period      = 300
        stat        = "Sum"
        dimensions  = { LoadBalancer = aws_lb.this.arn_suffix }
      }
    }
  }
}

# Health check do ALB: nenhum target saudável por 3 minutos.
resource "aws_cloudwatch_metric_alarm" "no_healthy_targets" {
  for_each = aws_lb_target_group.app

  alarm_name          = "${local.name}-${each.key}-sem-target-saudavel"
  alarm_description   = "Nenhuma task saudavel atras do ALB (${each.key})"
  namespace           = "AWS/ApplicationELB"
  metric_name         = "HealthyHostCount"
  statistic           = "Minimum"
  period              = 60
  evaluation_periods  = 3
  comparison_operator = "LessThanThreshold"
  threshold           = 1
  treat_missing_data  = "breaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  ok_actions          = [aws_sns_topic.alerts.arn]

  dimensions = {
    LoadBalancer = aws_lb.this.arn_suffix
    TargetGroup  = each.value.arn_suffix
  }
}

# Espaço livre do banco abaixo de 2 GiB.
resource "aws_cloudwatch_metric_alarm" "db_free_storage" {
  alarm_name          = "${local.name}-db-pouco-espaco"
  alarm_description   = "RDS com menos de 2 GiB livres"
  namespace           = "AWS/RDS"
  metric_name         = "FreeStorageSpace"
  statistic           = "Minimum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "LessThanThreshold"
  threshold           = 2 * 1024 * 1024 * 1024
  alarm_actions       = [aws_sns_topic.alerts.arn]

  dimensions = {
    DBInstanceIdentifier = aws_db_instance.this.identifier
  }
}
