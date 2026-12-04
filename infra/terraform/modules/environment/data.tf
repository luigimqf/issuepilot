# Dados: KMS (chave-mestra dos tenants), RDS PostgreSQL 16, ElastiCache Redis e S3.

# --- KMS ---------------------------------------------------------------------------------

# Chave-mestra do ambiente para dados de tenant: envelope encryption das credenciais de integração
# (KMS_KEY_ID) e SSE-KMS dos documentos no S3. RDS e Secrets Manager usam as chaves gerenciadas da AWS.
resource "aws_kms_key" "tenant_data" {
  description             = "${local.name}: dados de tenant (credenciais de integracao e documentos)"
  enable_key_rotation     = true
  deletion_window_in_days = 30
}

resource "aws_kms_alias" "tenant_data" {
  name          = "alias/${local.name}-tenant-data"
  target_key_id = aws_kms_key.tenant_data.key_id
}

# --- RDS PostgreSQL 16 -------------------------------------------------------------------

# Senhas sem caracteres especiais: entram em URLs de conexão sem escape.
resource "random_password" "db_admin" {
  length  = 40
  special = false
}

resource "random_password" "db_app_user" {
  length  = 40
  special = false
}

resource "random_password" "db_migrator" {
  length  = 40
  special = false
}

resource "aws_db_subnet_group" "this" {
  name       = local.name
  subnet_ids = aws_subnet.private[*].id
}

resource "aws_db_parameter_group" "this" {
  name   = local.name
  family = "postgres16"

  parameter {
    name  = "rds.force_ssl"
    value = "1"
  }
}

resource "aws_db_instance" "this" {
  identifier     = local.name
  engine         = "postgres"
  engine_version = "16"
  instance_class = var.db_instance_class

  allocated_storage     = var.db_allocated_storage_gb
  max_allocated_storage = var.db_max_allocated_storage_gb
  storage_type          = "gp3"
  storage_encrypted     = true

  db_name  = "issue_pilot"
  username = "issue_pilot_admin"
  password = random_password.db_admin.result

  db_subnet_group_name   = aws_db_subnet_group.this.name
  vpc_security_group_ids = [aws_security_group.db.id]
  parameter_group_name   = aws_db_parameter_group.this.name
  publicly_accessible    = false
  multi_az               = false

  # Backup diário + PITR (RPO de 15 min). Janelas em UTC: 03h–04h e dom 04h–05h em São Paulo.
  backup_retention_period   = var.db_backup_retention_days
  backup_window             = "06:00-07:00"
  maintenance_window        = "sun:07:00-sun:08:00"
  copy_tags_to_snapshot     = true
  deletion_protection       = var.db_deletion_protection
  skip_final_snapshot       = var.db_skip_final_snapshot
  final_snapshot_identifier = var.db_skip_final_snapshot ? null : "${local.name}-final"

  auto_minor_version_upgrade   = true
  allow_major_version_upgrade  = false
  apply_immediately            = false
  performance_insights_enabled = false
}

# --- ElastiCache Redis -------------------------------------------------------------------

resource "random_password" "redis_auth" {
  length  = 48
  special = false
}

resource "aws_elasticache_subnet_group" "this" {
  name       = local.name
  subnet_ids = aws_subnet.private[*].id
}

# O BullMQ exige maxmemory-policy=noeviction (o padrão do redis7 descarta chaves e perde jobs).
resource "aws_elasticache_parameter_group" "this" {
  name   = local.name
  family = "redis7"

  parameter {
    name  = "maxmemory-policy"
    value = "noeviction"
  }
}

resource "aws_elasticache_replication_group" "this" {
  replication_group_id = local.name
  description          = "Filas BullMQ e codigos de device flow (${var.environment})"

  engine               = "redis"
  engine_version       = "7.1"
  node_type            = var.redis_node_type
  num_cache_clusters   = 1
  port                 = 6379
  parameter_group_name = aws_elasticache_parameter_group.this.name
  subnet_group_name    = aws_elasticache_subnet_group.this.name
  security_group_ids   = [aws_security_group.redis.id]

  at_rest_encryption_enabled = true
  transit_encryption_enabled = true
  auth_token                 = random_password.redis_auth.result

  automatic_failover_enabled = false
  apply_immediately          = true
}

# --- S3: base de conhecimento ------------------------------------------------------------

resource "aws_s3_bucket" "knowledge" {
  bucket = "${local.name}-knowledge-${local.account_id}"
}

resource "aws_s3_bucket_ownership_controls" "knowledge" {
  bucket = aws_s3_bucket.knowledge.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_public_access_block" "knowledge" {
  bucket                  = aws_s3_bucket.knowledge.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_versioning" "knowledge" {
  bucket = aws_s3_bucket.knowledge.id

  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "knowledge" {
  bucket = aws_s3_bucket.knowledge.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = aws_kms_key.tenant_data.arn
    }
    bucket_key_enabled = true
  }
}

# Versões antigas (inclusive de objetos apagados pela exclusão de tenant) somem em 30 dias.
resource "aws_s3_bucket_lifecycle_configuration" "knowledge" {
  bucket = aws_s3_bucket.knowledge.id

  rule {
    id     = "versoes-antigas"
    status = "Enabled"
    filter {}

    noncurrent_version_expiration {
      noncurrent_days = 30
    }

    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }

  depends_on = [aws_s3_bucket_versioning.knowledge]
}

resource "aws_s3_bucket_policy" "knowledge" {
  bucket = aws_s3_bucket.knowledge.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "DenyInsecureTransport"
      Effect    = "Deny"
      Principal = "*"
      Action    = "s3:*"
      Resource  = [aws_s3_bucket.knowledge.arn, "${aws_s3_bucket.knowledge.arn}/*"]
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
  })

  depends_on = [aws_s3_bucket_public_access_block.knowledge]
}
