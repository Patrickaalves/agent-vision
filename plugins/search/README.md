# Pesquisar

Plugin oficial do agent-vision que pesquisa e substitui texto nos arquivos de um projeto, de um espaço de trabalho ou de todos os projetos, no estilo do **Search** do VS Code. O botão fica na faixa da esquerda.

```sh
av plugin install-official search
av plugin enable search
```

## Pesquisar

Escreva no campo **Pesquisar**: os resultados aparecem enquanto você digita, agrupados por arquivo. Clique numa linha para abrir o arquivo nela, no editor do centro.

- `Aa` diferencia maiúsculas de minúsculas, `ab` só acha a palavra inteira e `.*` liga a expressão regular.
- `•••` mostra os **arquivos a incluir** e **a excluir**, separados por vírgula: `src` vale para a pasta em qualquer nível, `*.ts` para qualquer pasta e `./src` só para a da raiz.
- No topo: atualizar, limpar, ver como árvore de pastas e recolher tudo.
- O **×** de uma linha a tira da lista, e ela fica fora do **Substituir tudo**.

No teclado: setas, `Enter` para abrir, `Delete` para tirar da lista e `Shift+F10` para o menu, que também copia e cita na conversa.

## Onde pesquisar

O seletor do topo da janela diz onde a pesquisa acontece:

- **Projeto atual** ou **Espaço atual**: segue o app. Com um espaço de trabalho escolhido no topo do app, pesquisa nos projetos dele.
- **Todos os projetos**: todos os cadastrados no agent-vision.
- Um **espaço de trabalho** ou uma **pasta**: fica ali, seja qual for a tela aberta.

Com mais de um projeto, os resultados vêm agrupados por projeto e aparecem conforme cada um termina. Um projeto que está dentro de outro mostra os arquivos dele uma vez só. Se um deles falhar, a tela diz qual, e os outros continuam.

## Substituir

A seta à esquerda do campo mostra **Substituir**. A lista passa a mostrar o texto que sai e o que entra. Dá para trocar uma ocorrência, um arquivo, uma pasta, um projeto ou tudo, que pede confirmação e diz em quantos projetos vai mexer.

- `AB` preserva as maiúsculas: `foo`, `Foo` e `FOO` viram `bar`, `Bar` e `BAR`.
- Com expressão regular, `$1` é o primeiro grupo, `$&` o texto encontrado, e `\n` e `\t` valem.
- **Não há desfazer aqui.** Confira pelo [Git](../git/README.md). Um arquivo que mudou depois da pesquisa não é alterado, e a tela avisa.

## O que fica de fora

- Os arquivos que o git ignora, os binários, os que não são UTF-8 e os maiores que 1 MiB. A tela diz quantos arquivos de texto ficaram de fora.
- Expressões que passam de uma linha, `lookahead`, `lookbehind` e referência a grupo na busca (`\1`).
- O que você ainda não salvou no editor: a pesquisa lê o disco.
- O editor de pesquisa do VS Code (**Open New Search Editor**).

A lista vai até 2.000 ocorrências por projeto. Entre vários, a pesquisa para no projeto em que a soma chega a esse número, e a tela avisa. Um arquivo acima de 256 KiB abre só para ler.

## Permissões e peso

`projects:read`, `files:search` e `files:replace`: ele lê as linhas encontradas e troca texto nos arquivos dos projetos, mas não abre um arquivo inteiro nem alcança o que o git ignora. Não tem rede, e as ferramentas dele não chegam aos agents. Os motivos estão na [ADR 0097](../../docs/contribuir/decisoes/0097-pesquisa-por-plugin-e-edicao-de-arquivos.md).

Desligado, não roda nada. Ligado, é um processo do Node à parte, que só começa quando você o abre. Quem lê os arquivos é o daemon, uma pesquisa por vez.

## Configurações

- **Pesquisar enquanto digita**: desligado, a pesquisa só começa com `Enter`.
- **Nunca pesquisar em**: padrões somados aos da tela, como `*.lock`.

## Mudar o plugin

Depois de mudar qualquer arquivo, rode na raiz do repositório e commite o resultado:

```sh
node --test plugins/search/tests/*.test.ts
(cd app && pnpm exec tsc -p ../plugins/search)
python3 scripts/plugin-catalog.py
```
