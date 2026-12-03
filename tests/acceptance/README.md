# Testes de aceite

São o "juiz" do projeto: escritos a partir dos critérios de aceite do PRD **antes** do código. Uma feature só está pronta quando os testes dela passam.

- Um arquivo `.feature` por requisito ou jornada (ex. `RF-001-cadastro.feature`).
- O agente traduz cada cenário para o runner escolhido na constituição (playwright-bdd: cenários de UI no console via Playwright e cenários de API/CLI com fixtures de request).
- Nunca altere um cenário para o teste passar; altere o código. Se o cenário estiver errado, corrija primeiro a spec.
