# 0101. Servidor MCP, skill, preset e workflow da loja ficam com quem já cuida deles

- **Status:** aceita
- **Data:** 2026-12-31

## Contexto

A [loja](0099-loja-com-catalogo-assinado.md) entregava aparência e [plugins](0100-plugins-pela-loja.md). Faltava o que as pessoas mais trocam entre si:
servidores MCP configurados, skills, presets e workflows. Nada disso roda por ser instalado, mas tudo muda o que um agent faz ou alcança, e a pessoa
costuma editar o que recebe. O app já guarda cada um num lugar: as conexões ([0013](0013-conexoes-e-skills-no-daemon.md)), a biblioteca de skills, os presets
e a pasta de workflows.

## Decisão

- **A loja só entrega.** Instalar cria uma conexão, uma skill, um preset ou um workflow comum, no lugar de sempre. Não há uma segunda lista, e o que veio da
  loja se edita como o resto. A loja guarda no `package.json` dela o que criou e o resumo de cada texto.
- **A pessoa lê antes.** `POST /api/store/plan` baixa, confere e devolve os textos inteiros, sem mudar nada. Numa versão nova, a tela mostra só o que muda.
  Texto com caractere invisível é recusado, porque esconderia uma instrução.
- **Nada age ao chegar.** A conexão entra desligada e sem segredo, a skill não vale em lugar nenhum, e o preset e o workflow esperam ser escolhidos.
- **O que a pessoa mudou é dela.** Se o resumo do texto é outro, a atualização mantém o dela, a não ser que ela peça a troca. O que ela apagou não volta. CLI,
  modelo, credencial e onde cada coisa vale nunca são trocados.
- **Servidor MCP só com `https` ou versão exata** (`npx -y pacote@1.2.3`, `uvx pacote==1.2.3`). Uma versão nova do mesmo comando mantém a conexão ligada. Se mudar
  o comando, o endereço ou para onde vai a chave, ou se o pacote liberar mais uma ferramenta ou tratar outra como leitura, ela volta desligada.
- **O preset diz o nível do modelo, e não a CLI** ([0051](0051-niveis-de-modelo.md)). O workflow também, e só tem passo de agent, confirmação e junção: os outros
  executariam algo sem um agent no meio. Ele não cita preset nem skill pelo nome, que aqui podem ser outros.
- **Um pacote tem uma classe só** (aparência, o que instrui, servidor MCP ou plugin), porque a loja pergunta coisas diferentes de cada uma.
- **Retirado do ar**, o servidor desliga e não liga de novo, e a skill deixa de chegar aos agents. O preset e o workflow só agem quando alguém os escolhe, e a
  loja avisa. Uma versão corrigida libera, mas não religa.

## Alternativas

- **Uma pasta da loja, lida junto com a do usuário.** Atualizar seria só trocar arquivos, mas editar pediria copiar antes, e cada tela passaria a ter duas origens.
- **Uma tabela no banco com o original de cada item.** Permitiria juntar as duas edições linha a linha. O resumo basta para saber se a pessoa mexeu, e escolher
  entre os dois textos é mais claro que receber uma mistura.
- **O registro oficial de MCP como fonte.** Está em prévia, e traria milhares de servidores que ninguém daqui conferiu.

## Consequências

- O app não sugere mais servidores fixos no código: o Context7 vem da loja, e o Sentry e o Playwright deixam de ser sugeridos. O diálogo **Adicionar** ainda
  sugere os dos plugins ligados, e qualquer servidor pode ser cadastrado à mão.
- Renomear uma conexão ou skill não a solta da loja, porque a origem vai junto. Um workflow renomeado à mão, na pasta, vira só da pessoa.
- Remover o pacote apaga o que está como a loja deixou. O que a pessoa editou fica.
- Uma versão do app sem estes tipos ignora os pacotes, sem perder os outros.
- Ficam de fora os modelos de tarefa e os kits (um pacote que lista outros).
