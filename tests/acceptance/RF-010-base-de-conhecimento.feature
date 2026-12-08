# language: pt
# Fonte: specs/product.md (RF-010) e specs/features/006-base-conhecimento/spec.md.
# Os cenários sem papel declarado rodam como PO (um dos papéis que envia à base de conhecimento no PRD).
# "E, ao terminar, …" da spec aparece aqui como "E ao terminar, …": o Gherkin exige espaço depois de "E".

Funcionalidade: Base de conhecimento
  Como Tech Lead
  Quero enviar documentos da empresa (PDF e Markdown)
  Para que a IA os use como contexto, sempre citando a fonte

  Contexto:
    Dado o tenant "Acme" com um usuário Tenant Admin

  Cenário: Upload e indexação de PDF
    Dado que sou PO
    Quando envio "politica-lgpd.pdf" (tipo "compliance", escopo "tenant")
    Então vejo o documento com status "Na fila" ou "Indexando"
    E ao terminar, o status muda para "Indexado"
    E um evento "knowledge.document_indexed" é gravado

  Cenário: Busca cita a fonte
    Dado "politica-lgpd.pdf" v1 indexado
    Quando busco "posso logar CPF?" para o repositório "acme/payments"
    Então recebo trechos com a citação "politica-lgpd.pdf · versão 1"

  Cenário: Isolamento na busca
    Dado um documento indexado em "Globex"
    Quando um usuário de "Acme" busca pelo mesmo assunto
    Então nenhum trecho de "Globex" é retornado

  Cenário: Escopo de projeto
    Dado um documento com escopo no projeto "Checkout"
    Quando busco para um repositório do projeto "Pagamentos"
    Então esse documento não aparece

  Cenário: Nova versão substitui na busca
    Dado "guia-api.md" v1 indexado
    Quando envio a versão 2 e ela é indexada
    Então a busca só retorna trechos da versão 2
    E a versão 1 continua listada no histórico

  Cenário: Formato não suportado
    Quando envio "planilha.xlsx"
    Então vejo "Formato não suportado. Envie PDF ou Markdown."

  Cenário: Arquivo grande demais
    Quando envio um PDF acima do limite
    Então vejo "Arquivo muito grande. O limite é 20 MB."

  Cenário: PDF sem texto
    Dado um PDF escaneado sem texto extraível
    Quando a ingestão roda
    Então o documento fica "Falhou" com "Não encontramos texto neste PDF. Envie uma versão com texto selecionável."

  Cenário: Regras sugeridas a partir do documento
    Dado "politica-lgpd.pdf" do tipo "compliance" indexado
    Então a IA sugere regras como "Nunca registrar dados pessoais em logs"
    E elas aparecem em "Sugeridas pela IA" na tela de Regras, citando o documento e a versão

  Cenário: Developer não envia documentos
    Dado que sou Developer
    Quando chamo POST /knowledge/documents
    Então recebo 403 com code "FORBIDDEN"
