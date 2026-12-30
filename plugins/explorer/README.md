# Explorador de arquivos

Plugin oficial do agent-vision com a árvore de arquivos dos projetos, no estilo da do VS Code. O botão fica na faixa da esquerda.

```sh
av plugin install-official explorer
av plugin enable explorer
```

## O que faz

- **Navegar**: árvore com ícones por tipo e as cores do git (**M** modificado, **A** adicionado, **U** novo, **D** apagado, **!** em conflito). A pasta com mudança dentro leva um ponto.
- **Abrir**: o arquivo abre no editor do centro, ao lado da tela atual. O menu do botão direito também mostra o que mudou, abre no editor externo, cita na conversa e copia o caminho.
- **Procurar** um arquivo pelo nome.
- **Criar, renomear e excluir**: `rotas/api.ts` cria a pasta junto. Excluir pede confirmação e manda para a lixeira do sistema.
- **Teclado**: setas, `Enter`, `F2` para renomear, `Delete` para excluir e `Shift+F10` para o menu.

## Qual pasta aparece

O seletor do topo da janela decide:

- **Projeto atual** (padrão): segue o projeto da tela ou da conversa aberta. Sem nenhuma, vale o projeto do espaço de trabalho, se ele tiver um só.
- **Uma pasta da lista**: fica nela enquanto você navega pelo app, inclusive depois de reabrir.
- **Escolher outra pasta…**: abre o **Adicionar projeto**. A pasta entra na lista de projetos do app, porque o daemon só lê pastas cadastradas.

Com **Projeto atual** e nenhum projeto aberto, como na visão geral com **Todos os projetos**, a janela mostra as pastas para você escolher.

## Ícones

Vêm do [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme) (licença MIT, em `icons/`). Para mudar um, use **Trocar ícone** no menu: vale para a extensão ou só para aquele nome, com um ícone do tema ou um SVG seu. **Voltar ao padrão** desfaz. 

Em **Mais opções** (`…`), no topo, escolha o tema: **Material Icon Theme**, **Simples** (uma cor) ou **Sem ícones**, que deixa só os nomes.

## Permissões

`projects:read`, `files:read` e `files:write`. O plugin vê nomes e o estado no git, e nunca o conteúdo: quem lê o arquivo é o app. Não tem rede. As ferramentas dele servem só à tela e não chegam aos agents.

## Peso

Desligado, não roda nada. Ligado, é um processo do Node à parte, que só começa quando você o abre. A tela pede as pastas abertas e desenha só as linhas à vista. As mudanças do disco são procuradas a cada 3 segundos, só com a janela aberta: dá para mudar o intervalo ou desligar.

## Mudar o plugin

`icons/material.json` é gerado por `scripts/explorer-icons.py`: não o edite. Depois de mudar qualquer arquivo, rode na raiz do repositório e commite o resultado:

```sh
node --test plugins/explorer/tests/*.test.ts
(cd app && pnpm exec tsc -p ../plugins/explorer)
python3 scripts/plugin-catalog.py
```
