# ADR-0005 — Autenticação B2B

- **Status:** aceita
- **Data:** 2026-12-01
- **Decisor:** Luigi

## Contexto

O console precisa de login, organizações (tenants) e convites por e-mail; o Enterprise futuro pede SSO/SAML e SCIM. O plugin precisa autenticar o dev por device flow (`/issue-pilot:login`) e o MCP server precisa de um token por dev com escopo de tenant.

## Opções consideradas

| Opção | Prós | Contras |
|---|---|---|
| WorkOS AuthKit | Feito para B2B: organizações, convites, SSO/SAML/SCIM prontos | Fornecedor externo; SSO cobrado por conexão |
| Keycloak (self-hosted) | Gratuito; device flow nativo; dados onde quisermos | Mais um serviço para operar e manter |
| Clerk Organizations | Ótima DX com Next.js | Menos focado em SSO enterprise; custo por MAU/organização |
| Próprio | Controle total | Convites, reset, MFA e SSO por nossa conta |

## Decisão

Escolhemos **WorkOS AuthKit** para o console: organização WorkOS ↔ tenant (1:1), convites e sessão do console via WorkOS.

Para o CLI, a **API emite os próprios tokens**: implementa o OAuth 2.0 Device Authorization Grant (`POST /cli/device-authorizations`, confirmação no console autenticado pelo WorkOS, `POST /cli/tokens`). O token de CLI é opaco, guardado só como hash, ligado a (tenant, usuário), revogável no console e usado pelo MCP server em todas as chamadas à API.

## Consequências

- **Positivas:** SSO/SCIM futuros sem retrabalho; o fluxo do CLI não depende de recursos específicos do provedor.
- **Negativas / riscos aceitos:** dependência de fornecedor externo para identidade do console; precisamos manter o fluxo de device authorization e a gestão de tokens.
- **O que precisaria acontecer para revermos:** exigência de self-hosting/residência de dados, ou custo do WorkOS fora do orçamento.
