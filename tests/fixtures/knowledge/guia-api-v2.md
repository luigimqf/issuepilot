# Guia de API

## Paginação

Toda listagem usa paginação por cursor: o parâmetro é `cursor`, devolvido em `nextCursor`, e o tamanho
máximo da página é 200 itens.

## Erros

Erros seguem o formato `{ code, message, details }`. A mensagem vem em português, pronta para exibir.

## Versionamento

A versão da API vai no cabeçalho `Accept-Version`.
