# My TODO

Agenda pessoal do Agent Vision. Os TODOs ficam no SQLite local em `data/todo.db`. O plugin não solicita rede, credenciais, acesso aos arquivos dos projetos nem escopos da API. Não há acesso por agents ou delegação automática.

## Instalar e abrir

No Linux, use Node.js 22.18+ em `/usr/bin/node`, com suporte a TypeScript e a `node:sqlite`. Não é preciso instalar módulos. Vale o mesmo [sandbox dos demais plugins](../../docs/guias/plugins.md).

1. Abra **Configurações → Plugins → Plugins oficiais** e instale **My TODO**. Pela CLI, use `av plugin install-official todo`. Se o daemon ainda não incluir esta versão, use `av plugin install ./plugins/todo` na raiz do repositório.
2. Confira as permissões e ligue o plugin.
3. Em **Acessos e extensões**, escolha **Substituir ações do rascunho pelas sugestões do plugin**. Revise as quatro ações e aplique as que quiser usar.
4. Abra **Meus TODOs** na barra de projetos ou na paleta. O botão ao lado da entrada encaixa a agenda ao lado da conversa. Para captura rápida, associe uma combinação livre a **todo · Criar TODO** em **Configurações → Atalhos**.

## Usar

**Novo TODO** sugere hoje e prioridade normal. Limpe o vencimento para deixar sem prazo. Separe tags com vírgulas. Use **Ver detalhes** para ler o título e a descrição em Markdown. O campo de descrição é de uma linha. O menu também permite editar, adiar para amanhã (reabre o item) e excluir com confirmação. A caixa de seleção conclui ou reabre o TODO.

Em tarefas encerradas, **Adicionar aos meus TODOs** abre um rascunho com o identificador da tarefa. O vínculo só é salvo ao confirmar. O plugin não lê o conteúdo da conversa.

**Hoje** mostra vencimentos na data local. O progresso inclui todos os itens que vencem hoje, mesmo ao pesquisar ou ocultar concluídos. **Próximos** mostra datas futuras e **Atrasados** mostra pendências anteriores a hoje. Encontre os itens sem data em **Todos**, **Pendentes** ou **Concluídos**. A busca ignora caixa e acentos e inclui categoria, tags e o identificador da tarefa. Cada página mostra até 20 itens.

Em configurações do plugin, escolha a prioridade, a visão inicial, a exibição dos concluídos e o contador de todas as pendências. Para desativar também a consulta periódica, remova `badge` da ação `agenda` nas extensões.

## Desenvolvimento

Na raiz, com as dependências de desenvolvimento do app instaladas, rode

```sh
app/node_modules/.bin/tsc -p plugins/todo
node --test plugins/todo/tests/*.test.ts
av plugin check --run plugins/todo
```

A cópia de `crates/plugin-sdk/ts/av-plugin-sdk.ts` acompanha o pacote para rodar isolado. Depois de mudar arquivos distribuídos, [atualize o catálogo](../README.md).
