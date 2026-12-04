variable "region" {
  type    = string
  default = "sa-east-1"
}

variable "github_repository" {
  description = "Repositório no formato dono/nome; só ele pode assumir os papéis do GitHub Actions."
  type        = string
}

variable "ecr_images_to_keep" {
  type    = number
  default = 50
}

variable "monthly_budget_usd" {
  description = "Teto mensal da conta AWS para o AWS Budgets (alertas em 80% e 100%)."
  type        = number
  # specs/requisitos-nao-funcionais.md (Custo): teto de infraestrutura AWS de US$ 350. Os US$ 150 de
  # APIs pagas (Claude, Voyage, WorkOS) não passam pela AWS e o AWS Budgets não os enxerga.
  default = 350
}

variable "alert_email" {
  description = "E-mail que recebe os alertas do AWS Budgets. Passe por TF_VAR_alert_email."
  type        = string
}
