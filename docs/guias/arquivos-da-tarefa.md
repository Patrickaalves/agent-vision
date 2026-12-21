# Arquivos da tarefa

Na tela da tarefa, o painel **Arquivos** mostra o que a tarefa mudou e abre os arquivos em modo de leitura ao lado
da conversa. Esta página cobre o painel, o editor, o **Pedir ao agent** e o que fica guardado entre
aberturas do app.

## Painel Arquivos

- O painel vem fechado; o botão ao lado dos detalhes abre e fecha. Em **Configurações → Editor**, **Painel de
  arquivos ao abrir uma tarefa** faz ele começar aberto.
- Fica ao lado da conversa quando há largura e abaixo dela quando não há. Arraste a divisória para mudar o
  tamanho, que fica guardado. A caixa de mensagem segue a largura da coluna da conversa.
- **Nesta tarefa** mostra o diff entre a worktree e o commit de partida, com atualização enquanto o painel
  está aberto.
- Em **Todos**, expanda a árvore para abrir um arquivo.
- Tarefas sem worktree abrem na pasta compartilhada e não atribuem as mudanças dessa pasta ao agent. Ver
  [Worktrees](../conceitos/worktrees.md).

## Editor

Escolher um arquivo abre uma aba no editor, que divide a área central com a conversa, com divisória
ajustável. Por padrão os dois ficam lado a lado (a conversa à esquerda, o editor junto do painel de
arquivos) e voltam a empilhar quando a janela fica estreita. Em **Configurações → Editor → Editor e
conversa** dá para escolher **Empilhados** (editor em cima, conversa embaixo).

O editor é o Monaco, o mesmo do VS Code, com realce de sintaxe, busca, minimapa e as cores do tema do app.
Ele só é carregado quando o primeiro arquivo abre.

- **Ver arquivo** mostra o conteúdo atual. **Ver diff** compara o original e a versão atual, ambos em modo de leitura.
- Para editar, use **Abrir no editor** no menu do arquivo. A pasta aberta é a da tarefa ou do projeto.
- O editor abre arquivos de texto UTF-8 de até 256 KiB.
- **Referenciar no chat** insere o caminho e, quando houver uma seleção no editor, o intervalo de linhas na
  próxima mensagem.

## Markdown formatado

Um arquivo `.md`, `.markdown` ou `.mdx` abre **formatado**, como a prévia do VS Code: títulos, tabelas, listas e blocos de
código. O alternador **Formatado | Código** na barra da aba, ou `Ctrl+Shift+V` (`⌘⇧V` no macOS), troca para o editor com
o texto puro e volta. A escolha vale para todos os arquivos Markdown e fica guardada (`av.markdownView`).

- A prévia mostra o texto do editor, inclusive o que ainda não foi salvo.
- Um link relativo para outro arquivo (`[guia](docs/guia.md)`, `../README.md`) abre esse arquivo numa aba nova; caminho
  começando por `/` é da raiz do projeto, como no GitHub. Link `https:` abre no navegador.
- Imagens relativas aparecem nos arquivos da tarefa e do chamado; nos do projeto, fica o texto alternativo.
- O leitor de arquivos do chamado (janela **Explorador**) tem o mesmo alternador; lá, **Código** é o texto puro, só
  leitura.

## Pedir ao agent

**Pedir ao agent** (na barra da aba, no menu de contexto do editor ou com `Ctrl+Shift+A`, `⌘⇧A` no macOS)
abre o **Delegar tarefa** no projeto do arquivo, com o prompt já começado:

- o caminho e as linhas (`` Em `src/app.ts:L10-L20`: ``), relativo à pasta do projeto mesmo numa
  worktree;
- o trecho selecionado num bloco de código;
- uma linha vazia para o pedido.

Sem seleção vai a linha do cursor. Trechos acima de 200 linhas são cortados, com aviso no próprio prompt.

## O que fica guardado

O app guarda as abas e a mensagem ainda não enviada das 40 tarefas ou projetos mais recentes
em `av.workspace`. Ao reabrir uma aba, o app lê o arquivo do disco.

**Antes de atualizar**, abra os arquivos com alterações pendentes na versão anterior e copie o
conteúdo para arquivos separados. Confira as cópias antes de fechar o app. A nova versão não
recupera rascunhos de código e pode sobrescrever o armazenamento das abas.

## Fechar o app

O desktop pede confirmação se fechar o daemon embutido interromper tarefas ou serviços.
Com o daemon externo, os processos continuam. Veja
[Daemon e app](../comecar/daemon-e-app.md).
