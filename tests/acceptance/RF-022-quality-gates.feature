# language: pt
# Fonte: specs/product.md (RF-022) e specs/features/013-implementacao-gates/spec.md (P2 a P6).
# Como em RF-021, os agentes são simulados: cada gate registra um resultado programado com a ferramenta real
# record_gate_result, e quem decide o estado é o servidor. O hook é o programa real do plugin, com a entrada
# que o Claude Code manda.
# Ajustes de forma, sem mudar o sentido: os quatro gates sempre rodam (P2), então "o gate X falhou" é uma
# iteração em que os outros três passam.

Funcionalidade: Quality gates com correção automática e escalada
  Como Tech Lead
  Quero que nenhuma implementação chegue ao checkpoint 2 sem testes, revisão, segurança e critérios verificados
  Para confiar no que vai para revisão

  Contexto:
    Dado o projeto "Pagamentos" mapeado ao projeto "PAG" do Jira
    E o template "feature" com os obrigatórios "Contexto", "Regras de negócio" e "Critérios de aceite"
    E que estou logado no CLI no repositório do projeto
    E "PAG-42" implementada, pronta para os quality gates

  Cenário: Todos os gates passam
    Quando os gates rodam na iteração 1 e todos os bloqueantes passam
    Então a tarefa vai para "impl_review"
    E vejo "Implementação pronta para revisão (checkpoint 2). Aprove com /issue-pilot:approve --id PAG-42 ou envie feedback."
    E o status mostra o relatório com testes, revisão, segurança, cada AC com sua evidência e as tarefas executadas

  Cenário: Gate falha e é corrigido
    Quando o "test-runner" falha na iteração 1 com "2 testes falharam"
    Então vejo "test-runner falhou: 2 testes falharam. Corrigindo (iteração 2 de 3)."
    E a tarefa vai para "implementing"
    E depois da correção, os gates rodam na iteração 2

  Cenário: Achado não crítico do code-reviewer
    Quando o "code-reviewer" passa na iteração 1 com um achado "minor"
    Então a tarefa vai para "impl_review"
    E o status mostra "[minor] src/pix.ts:12 Nome pouco claro."

  Cenário: Achado crítico do code-reviewer
    Quando o "code-reviewer" falha na iteração 1 com um achado "critical"
    Então a tarefa vai para "implementing"
    E o code-reviewer não pode ser registrado como aprovado com um achado crítico
    E depois da correção, os gates rodam na iteração 2

  Cenário: AC sem evidência
    Quando o "acceptance-verifier" não encontra evidência para AC-3
    Então vejo "acceptance-verifier falhou: AC-3 sem evidência. Corrigindo (iteração 2 de 3)."
    E a tarefa vai para "implementing"

  Cenário: Limite estourado
    Quando o "security-auditor" falha nas iterações 1, 2 e 3
    Então a tarefa vai para "escalated"
    E vejo "Os quality gates falharam 3 vezes. A tarefa foi escalada para você."
    E um comentário no Jira e o status mostram o que falhou em cada iteração

  Cenário: Verificação de segurança sem instalar nada
    Dado que o gitleaks e o osv-scanner não estão instalados
    E que a branch acrescenta ao lockfile o pacote "left-pad" "1.3.0"
    Quando o security-auditor roda
    Então vejo "Dependências verificadas: package-lock.json."
    E o gate termina com "passed" e a tarefa vai para "impl_review"

  Cenário: Segredo num commit da branch
    Dado que o gitleaks e o osv-scanner não estão instalados
    E um commit da branch com um token do GitHub
    Quando o security-auditor roda
    Então o gate termina com "failed" e a tarefa vai para "implementing"
    E o relatório aponta "src/config.txt:2" e não mostra o segredo

  Cenário: Dependência vulnerável nova
    Dado que o gitleaks e o osv-scanner não estão instalados
    E que a branch acrescenta ao lockfile o pacote "minimist" "1.2.0"
    Quando o security-auditor roda
    Então o gate termina com "failed" e a tarefa vai para "implementing"
    E o status mostra "minimist 1.2.0: GHSA-xvch-5gv4-984h"

  Cenário: Dependências que o Issue-Pilot não sabe ler
    Dado que o gitleaks e o osv-scanner não estão instalados
    E que a branch muda só o "pom.xml"
    Quando o security-auditor roda
    Então o gate termina com "passed" e a tarefa vai para "impl_review"
    E o status mostra "Dependências não verificadas: pom.xml. Confira-as com a ferramenta do projeto ou instale o osv-scanner: https://google.github.io/osv-scanner/installation/"

  Cenário: Base de vulnerabilidades fora do ar
    Dado que o gitleaks e o osv-scanner não estão instalados
    E que a branch acrescenta ao lockfile o pacote "left-pad" "1.3.0"
    E que o osv.dev não responde
    Quando o security-auditor roda
    Então vejo "Não foi possível consultar o osv.dev para verificar as dependências."
    E o gate termina com "error" e a tarefa vai para "escalated"
    E um comentário no Jira diz que o gate não pôde rodar

  Cenário: Hook bloqueia push sem gates
    Dado que o "test-runner" falhou na iteração 1
    Quando o agente tenta "git push" da branch da tarefa
    Então o hook bloqueia com "Push bloqueado: os quality gates da iteração 2 ainda não passaram."

  Cenário: Hook libera o push depois dos gates
    Dado que todos os gates passaram
    Quando o agente tenta "git push" da branch da tarefa
    Então o hook não bloqueia

  Cenário: Sessão interrompida nos gates
    Dado que só o "test-runner" e o "code-reviewer" foram registrados e a sessão caiu
    Quando rodo o dev da tarefa de novo
    Então vejo "Retomando os quality gates (iteração 1 de 3)."
    E só o "security-auditor" e o "acceptance-verifier" estão pendentes

  Cenário: Aprovação do checkpoint 2 ainda indisponível
    Dado que todos os gates passaram
    Quando rodo "/issue-pilot:approve --id PAG-42"
    Então vejo "A aprovação do checkpoint 2 ainda não está disponível nesta versão do plugin."
    E a tarefa vai para "impl_review"
