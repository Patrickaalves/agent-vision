# Git

Plugin oficial do agent-vision com as mudanças do projeto e o grafo dos commits, no estilo do **Source Control** do VS Code. O botão fica na faixa da esquerda.

```sh
av plugin install-official git
av plugin enable git
```

## O que mostra

- **A branch atual** e quantos commits há para enviar (↑) e receber (↓), pela última busca que o git fez no remoto.
- **Mudanças**: os arquivos diferentes do último commit. Clique num deles para ver o diff no editor do centro.
- **Grafo**: os commits com as trilhas das branches e dos merges. O anel grande é o commit atual, e o anel com um ponto é um merge. Azul é a branch atual, roxo a remota dela e laranja a principal do remoto.
- **Um commit**: clique nele para abrir a mensagem inteira e os arquivos que ele mudou. Clicar num arquivo abre a versão de agora, e não a do commit.

Por padrão o grafo traz a branch atual, a remota dela e a principal. O primeiro botão do topo mostra **todas as branches**, e o alvo leva ao commit atual. O histórico vem de 100 em 100 commits, até 2.000.

O menu do botão direito copia o hash, a mensagem ou o caminho, e cita na conversa. No teclado: setas, `Enter` e `Shift+F10`.

O seletor do topo escolhe entre o projeto atual e uma pasta fixa, [como no Explorador](../explorer/README.md#qual-pasta-aparece). Cada janela tem a sua escolha.

## Só leitura

O plugin não faz commit, push, pull nem troca de branch. Use o terminal ou peça ao agent. O motivo está na [ADR 0096](../../docs/contribuir/decisoes/0096-grafo-do-git-por-plugin.md).

## Permissões e peso

`projects:read` e `files:read`: ele vê commits, branches e nomes de arquivos, e nunca o conteúdo. Não tem rede, e as ferramentas dele não chegam aos agents.

Desligado, não roda nada. Ligado, é um processo do Node à parte, que só começa quando você o abre. Com a janela aberta, ele procura mudanças a cada 5 segundos, ou menos vezes se o repositório demora a responder. O histórico só é percorrido de novo quando uma branch muda.

## Mudar o plugin

O desenho das trilhas é calculado em `layout.ts`, sem tela. Depois de mudar qualquer arquivo, rode na raiz do repositório e commite o resultado:

```sh
node --test plugins/git/tests/*.test.ts
(cd app && pnpm exec tsc -p ../plugins/git)
python3 scripts/plugin-catalog.py
```
