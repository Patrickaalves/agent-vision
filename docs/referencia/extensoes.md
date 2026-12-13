# Extensões de plugins

Com o token mestre, leia a política em `/api/plugins/{id}/extensions` e envie o objeto completo por PUT. Campos ausentes voltam ao padrão. Mudanças reiniciam o processo. Para revogar tudo, envie `{}`.

## Credenciais

Exemplo de política para um plugin de confiança que precisa autenticar no GitHub.

```json
{"credentials":{"github":{"from":"env","var":"GITHUB_TOKEN"}}}
```

Também aceita `{"from":"command","command":["pass","show","github"]}`. O comando roda como o usuário do daemon, fora do sandbox. Só cadastre comandos confiáveis. Até oito referências. O daemon entrega cada valor em `initialize.credentials` pelo stdin, pois o bubblewrap expõe os argumentos de ambiente. O plugin recebe o segredo em claro e pode copiá-lo ou transmiti-lo. Confira o código inclusive ao atualizar. Não devolva segredos em resultados ou logs.

## Ferramentas

O daemon inclui em `tools/call.context` os campos `task_id`, `agent`, `project_id` e `preset_id`. Os dois últimos podem ser nulos. Argumentos do modelo ficam separados em `arguments`.
