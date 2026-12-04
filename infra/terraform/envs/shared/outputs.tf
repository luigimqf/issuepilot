output "github_build_role_arn" {
  description = "Variável de repositório AWS_BUILD_ROLE_ARN no GitHub."
  value       = aws_iam_role.github_build.arn
}

output "github_oidc_provider_arn" {
  value = aws_iam_openid_connect_provider.github.arn
}

output "ecr_repository_urls" {
  value = { for name, repo in aws_ecr_repository.app : name => repo.repository_url }
}
