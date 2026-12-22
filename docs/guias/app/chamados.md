---
id: chamados
title_en: Cases
category: work
order: 15
icon: Ticket
routes: ["/cases", "/cases/$caseId"]
panels: ["files"]
keywords: [chamado, etapas, explorador, cases, tickets, stages, explorer]
---

# Chamados

A visão **Chamados** do [Quadro](quadro.md) (`#/board?view=cases`; o endereço antigo `#/cases` leva a ela) mostra cada chamado na etapa em que ele está, da análise ao deploy. Serve também para uma análise,
uma PoC ou uma ADR que não tem item na fonte. O porquê do desenho está na
[ADR 0059](../../contribuir/decisoes/0059-chamados-por-etapas.md).

## O quadro

- **Entrada:** os itens das integrações ([GitHub](../integracoes/github.md), [Azure DevOps](../integracoes/azure-devops.md)) dos seus projetos que ainda não são chamados. **Trazer**,
  ou arrastar para uma etapa, abre o cadastro já preenchido.
- **Uma coluna por etapa**, e **Concluído** no fim. Arraste o cartão para mudar a etapa. Se houver passo em aberto, o
  app mostra o que falta e pergunta se você quer mover assim mesmo.
- O cartão mostra os passos cumpridos, há quanto tempo está na etapa e quem você está esperando. Os filtros do topo
  separam o que espera você e o que espera outros.

A busca e o projeto do Quadro valem aqui também. O item que já é um chamado aparece com o selo da etapa na **Entrada** da
visão **Trabalho**, e a tarefa aberta por um chamado mostra o chamado no cabeçalho. Os dois levam a ele.

## Criar um chamado

**Novo chamado** começa pelo **tipo**, que decide o que é perguntado. Só o título é obrigatório.

| Tipo | Pergunta |
| --- | --- |
| **Chamado** | os números ou links dos itens e o objetivo |
| **Análise** | a pergunta a responder, onde olhar e o que entregar |
| **PoC** | a hipótese, como saber que deu certo e os limites |
| **ADR** | a decisão a tomar, o contexto, as opções e os critérios |

As respostas vão para as conversas e os workflows de todas as etapas. Nos tipos que não começam por um item, **Ligar a um item
da fonte** abre o campo dos números; sem itens, a pasta nasce com o título no nome. Os campos de cada tipo se mudam em
**Configurar etapas**, em **Campos do novo chamado**.

Com itens, digite os números (`123`, `AB#123`) ou os links; um chamado pode juntar vários itens. **Ler o título na fonte** busca o
título pela integração. A pasta nasce com os números no nome, dentro da pasta dos chamados.

## Importar uma pasta

**Importar pasta** lista as subpastas que ainda não são chamados. As que não começam com número vêm com o segundo tipo. O título vem do arquivo de
resumo, e a etapa sugerida é a mais adiantada com algum arquivo ou subpasta reconhecido. O que não foi reconhecido vem
desmarcado. Nenhum arquivo é alterado.

## O chamado

O trabalho da etapa escolhida (abas **Conversa**, **Automação** e **Ambientes**) ocupa quase toda a tela. Na mesma linha
das abas, a **barra das etapas** mostra o chamado, um segmento por etapa (as que passaram, a atual e as que faltam) e os
passos feitos da atual. Clicar nela abre o **painel do chamado**, à direita:

- título, objetivo e campos do chamado;
- as etapas, clicáveis para ver o trabalho de outra, e **Ir para** a próxima;
- **Arquivos** e o menu **⋯**, com **Editar** (título, objetivo, itens e projeto) e **Tirar do quadro**;
- os passos da etapa, os comentários, a espera, os itens da fonte, a memória e o histórico.

O painel começa fechado e fica como você deixou, em todos os chamados; o `X` dele, ou a barra de novo, o fecha.

O botão **Arquivos** do painel abre o [Explorador](README.md) (`Alt+8`) na pasta do chamado, em árvore, com
a pasta da etapa atual aberta na primeira vez e um campo de busca; os arquivos fora da etapa aparecem apagados.
Clicar num arquivo (ou Enter) o abre numa **aba** à direita da tela do chamado, como no VS Code: cada arquivo é uma aba,
abrir um já aberto só a ativa, o `X` (ou o clique do meio) fecha, e a divisa entre o chamado e os arquivos se arrasta. As
abas ficam lembradas por chamado; sem nenhuma, a tela fica como sempre. Os arquivos são só de leitura:

- **Markdown:** formatado; **Formatado | Código** (ou `Ctrl+Shift+V`) mostra o texto puro e volta, e um link relativo abre
  o outro arquivo do chamado numa aba ([Markdown formatado](../arquivos-da-tarefa.md#markdown-formatado)).
- **Imagem:** ajustada à área. **100%** mostra o tamanho real, com rolagem; **−** e **+** (ou `Ctrl`+roda, ou `+`, `−`
  e `0` para ajustar, com a imagem em foco) mudam o zoom; clicar na imagem ou em **Tela cheia** a abre na janela
  inteira, e o `Esc` fecha.
- **O resto:** o texto em fonte fixa. O botão de copiar dá o caminho completo.

O alternador **Chamado | Projeto** da janela troca para os arquivos de um projeto.

### Conversa

Cada etapa tem as suas conversas. A nova já vem com o pedido sugerido e roda na pasta do chamado ou na de um projeto.
**O que vai junto** mostra o texto que o agent recebe: os dados do chamado, os passos em aberto, os arquivos, o que as
conversas, os workflows e os apps anteriores concluíram e os trabalhos parecidos achados na memória.
A conversa já sabe quais workflows estão presos à etapa, com os passos e a autonomia de cada um: peça, por exemplo,
"rode o workflow de correção com este print". Com a conversa em Total, ele roda na hora; com ela só leitura e o
workflow pedindo Total, aparece um cartão acima dela
com **Rodar**, **Ajustar entradas** e **Não rodar** ([pedido de uma conversa](../workflows.md#pedido-de-uma-conversa)).
Com a tela larga, a conversa aberta ocupa a altura que sobra e o campo de mensagem fica sempre à vista: abrir o painel
de baixo (chats e terminais) encolhe o chamado, como no VS Code, e o painel do chamado ganha rolagem própria.

### Automação

- **Workflows:** os da etapa e os modelos prontos para ela. **Usar** cria uma cópia sua na biblioteca global, que você
  edita pelo lápis, e a prende à etapa. Uma etapa pode ter vários. Eles rodam no projeto escolhido. Cada um mostra os
  passos com a CLI e a autonomia (Total fica destacada), e o formulário de rodar aceita imagens e arquivos (colar,
  arrastar ou **Anexar**), que vão para o primeiro passo de agent.
- **Apps do Dify:** os que têm chave na [ligação com o Dify](../integracoes/dify.md). A saída fica guardada no chamado.

**[Pedir para a IA](../workflows.md#pedir-para-a-ia)** cria um workflow para a etapa e já o prende nela.

As entradas com estes nomes já vêm preenchidas: `titulo`, `pasta`, `contexto`, `itens`, `id`, `url` e `objetivo` (ou
`title`, `folder`, `context`, `items`, `number`, `link` e `goal`).

| Etapa | Modelo pronto | O que faz |
| --- | --- | --- |
| Análise | `chamado-analise` | Investiga, tenta derrubar a conclusão, espera você e grava `resumo.md` |
| Análise | `comparar-opcoes` | Levanta opções, junta prós e contras em paralelo e recomenda uma |
| Preparação | `chamado-preparacao` | Mapeia o que muda e, depois que você confirma, cria a branch e compila |
| Desenvolvimento | `chamado-desenvolvimento` | Plano, sua confirmação, implementação, testes e revisão |
| Pós-desenvolvimento | `chamado-fechamento` | Confere o que falta e escreve `pr.md` e `resposta.md`, sem publicar |
| Pós-desenvolvimento | `escrever-adr` | Escreve `adr.md` e confere se ela se sustenta |
| Deploy | `chamado-deploy` | Escreve o pedido de deploy, a volta atrás e o roteiro de validação |

### Ambientes

Mostra onde está a versão do que você mudou. No Linux, cada conector é ligado pelo plugin oficial dele (`argocd`,
`aws-logs`, `opensearch`, `postman`; a esteira, pelo `github`), em **Configurações → Plugins → Plugins oficiais**: sem
o plugin, o conector fica desligado ([ADR 0065](../../contribuir/decisoes/0065-integracoes-como-plugins.md)). Ligue antes os conectores em **Configurações → Deploy e
ambientes**: cada um usa o login da própria CLI (`argocd`, `aws`, `postman`) ou a rede (OpenSearch), tem um botão de
teste e, com a sessão vencida, diz o comando de login. No mesmo lugar ficam os ambientes: nome, se é produção, o projeto do
ArgoCD, o valor que a esteira espera, o índice de log e o perfil da AWS, escolhido entre os que a CLI já tem. `{product}` vira o produto do serviço. **Detectar ambientes** preenche a lista pelos nomes que os conectores mostram (projetos
`ambiente-produto` no ArgoCD, perfis da AWS, índices de log), sem mudar o que você já preencheu; confira, ponha o valor da
esteira nos que recebem envio e salve.

**Serviços deste chamado** (o lápis ao lado do título do bloco) diz de onde a imagem sai. Os campos aceitam texto, mas
sugerem ao abrir:

- **Repositório:** os do GitHub dos seus projetos, com o do chamado primeiro, e os dos links do chamado.
- **Branch:** as do projeto nesta máquina, com a atual primeiro; sem o projeto aqui, as do GitHub.
- **Imagem e produto:** do ArgoCD, as imagens dos apps que parecem ser do repositório. Escolher uma preenche os dois. A
  primeira busca leva alguns segundos; sem sessão, o diálogo mostra o comando de login.
- **Pedir para a IA:** lê o chamado (título, itens e os `resumo.md`) e propõe os serviços, com o porquê de cada um. A
  proposta só preenche o formulário: revise e clique em **Salvar**.

Em cada serviço do chamado (repositório, branch, imagem e produto):

- **Esteira:** as últimas snapshots e envios do branch. **Gerar snapshot** e **Enviar** disparam o workflow do GitHub,
  depois de você confirmar.
- **Ambientes:** a versão no ar em cada um, a saúde e a data, com um aviso quando é a do último commit do seu branch. Onde
  o ArgoCD não alcança, a versão sai do log.
- **Produção só consulta:** não há envio para um ambiente marcado como produção.
- **Logs:** do ArgoCD, do OpenSearch ou da AWS, com filtro e período. O comando da busca pode ser copiado e o resultado,
  guardado no chamado. Segredos conhecidos saem mascarados; confira dados pessoais antes de colar em outro lugar.
- **Postman:** roda uma coleção da pasta do chamado. O token vem do cofre e não aparece no resultado.

As conversas e os workflows do chamado também consultam versões, esteira e logs
([ferramentas](../../referencia/mcp.md)), mas nunca enviam.

### Memória

Com o [ai-memory](../integracoes/ai-memory.md) instalado, o andamento vai para uma página por chamado a cada mudança de
etapa e a cada resposta. **Guardar agora** grava na hora. Se a gravação falha, o motivo aparece ali e o trabalho segue.

**Tirar do quadro** apaga só o cadastro; a pasta fica.

## Configurar etapas

- **Tipos de trabalho:** por quais etapas cada um passa. O primeiro é o padrão.
- **Memória:** liga ou desliga e diz o projeto no ai-memory. Vazio, vale o nome da pasta dos chamados.
- **Conversa e skills obrigatórias**, em cada etapa: o pedido sugerido (`{title}`, `{items}`, `{goal}` e `{folder}` são
  trocados), o preset e as [skills](../conexoes.md#skills) que toda conversa carrega antes de começar.
- **Pasta dos chamados:** tem uma subpasta por chamado. Vazia, os chamados ficam sem pasta.
- **Etapa:** nome, descrição e, se quiser, a subpasta dela. Uma etapa com chamado dentro não pode ser tirada.
- **Passo:** com um arquivo, ele se cumpre sozinho quando o arquivo existe em qualquer nível da pasta do chamado. `*`
  vale por qualquer trecho (`*.publicado.md`). Sem arquivo, você marca à mão.

A configuração fica no banco do daemon, só no seu computador.

## Comentários do item

O bloco **Comentários**, na coluna da direita, resume a conversa do item ligado ao chamado na fonte (Azure DevOps ou
GitHub): quantos são e o último. Ele é do chamado, não de uma etapa: fica à vista em qualquer etapa e aba, e relê o item a
cada minuto, então o comentário que um agent publicar no item (por uma skill, por exemplo) aparece sem sair do app.

O ícone de expandir, **Ver os N** ou um clique no último comentário abrem o **painel da conversa**, que desliza da direita
por cima da tela: todos os comentários do mais antigo ao mais novo, com imagens, **Abrir no Azure DevOps** e o campo de
comentar no rodapé. **Comentar** abre o mesmo painel já no campo. **Publicar** pede uma confirmação antes, porque o
comentário fica visível para todos que acompanham o item. A fonte, o item e o projeto saem do chamado.

Aparecem os últimos 10 comentários, os mesmos que vão para o contexto do agent. A fonte é a do projeto do chamado;
sem projeto, a do projeto que contém a pasta do chamado (o Azure DevOps configurado para todos já basta).
