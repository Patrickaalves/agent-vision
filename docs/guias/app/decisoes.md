---
id: decisoes
title_en: Decisions
category: monitoring
order: 50
icon: Signpost
routes: ["/decisions", "/decisions/series/$key"]
keywords: [pendências, decisões, perguntas, pending, decisions, questions]
---

# Decisões

A tela **Decisões** (`#/decisions`) junta as decisões que as tarefas pediram a você: as pendências. Um agent
pede uma pendência quando chega a uma escolha que não é dele (qual caminho de uma migração, qual de três
desenhos); ele segue com o resto ou termina, e a sua resposta volta à tarefa como mensagem, mesmo que o
processo ou o daemon tenham reiniciado. Como funciona por dentro está na
[decisão 0052](../../contribuir/decisoes/0052-pendencias.md).

O número na navegação diz quantas esperam você, somando os [pedidos do assistente](#pedidos-do-assistente) (em
vermelho quando alguma decisão venceu). O aviso de decisão nova é
uma notificação do sistema, desligada por padrão ([Notificações](notificacoes.md)).

## Pedidos do assistente

Com o filtro **Abertas**, o topo da tela mostra as mudanças que o [assistente](assistente.md) pediu e que esperam
o seu clique, de todas as conversas, as mais antigas primeiro. Cada pedido traz o que faz, por que pede o clique,
**Aprovar**, **Recusar** e **Abrir conversa**. É a mesma resposta da conversa: responder num lugar fecha o pedido
no outro, e o que passou do prazo some da lista.

## A lista

O topo diz quantas esperam você e quantas venceram. Os filtros:

- **Tipo**: Tudo, Perguntas ou Desenhos, cada um com a contagem.
- **Estado**: Abertas (inclui as vencidas), Respondidas ou Canceladas.
- **Projeto** e **Pedida por** (a tarefa que perguntou): aparecem quando há mais de um para escolher.

Nas abertas, as vencidas vêm primeiro e depois da mais antiga para a mais nova. Cada linha mostra o número
(`#12`), o título, o tipo, a tarefa que pediu (com o link para ela), há quanto tempo, quantas opções e qual a
recomendada. **Seguir a recomendação** abre o resumo da resposta com a opção recomendada; **Responder** abre
o detalhe na própria linha. Nas fechadas, a linha diz quando foi respondida (ou cancelada), o que você
escolheu, se seguiu a recomendação e se a tarefa já leu a resposta.

A decisão presa a uma ação do sistema leva a marca **dispara uma ação**: é o caso da proposta de importar um
app no Dify, em que só a resposta indicada importa ([Dify](../integracoes/dify.md#proposta-de-importação-por-pendência)).

**Seguir todas as recomendações** responde, de uma vez, cada pergunta aberta que tem recomendação. O resumo
lista o que entra (com a opção) e o que fica de fora, com o motivo: desenho (precisa ser visto) ou sem
recomendação. Se o agent trocou a recomendação depois que a tela abriu, aquela fica de fora.

## Séries

Um agent pode juntar várias decisões do mesmo assunto num grupo («Migração do banco: pergunta 3 de 8»). Na
lista, duas ou mais abertas do mesmo grupo viram **um cartão da série**, com o título, os números
(`#47–#54`), quantas perguntas e desenhos, quantas têm recomendação, a barra do que já foi respondido na
série inteira e a lista do que falta (cada uma com a recomendação; as puladas aparecem marcadas).

- **Responder em sequência** abre a série (`#/decisions/series/<chave>`) na primeira que falta. Lá, uma por
  vez, o botão principal diz o que grava e para onde vai («Enviar B e ir para a #50»); **Pular por agora**
  deixa a decisão aberta para depois (só neste navegador; a tarefa não fica sabendo), e o **Resumo** mostra
  as respondidas, as puladas e as que faltam.
- **Seguir as recomendações do grupo** faz o mesmo que o «seguir todas», só com as da série; as puladas
  ficam de fora.

## O detalhe

O detalhe mostra o contexto, as imagens (clique para ampliar; as setas trocam de imagem dentro da janela), a
recomendação da IA com o motivo e as opções com o efeito de cada uma. **Outra** aceita a resposta com as
suas palavras; no desenho, **Pedir ajuste** exige o comentário do que mudar. O envio só libera com uma opção
marcada (ou o texto escrito), e passa sempre pelo resumo antes de gravar.

Ao lado, o bloco **Pedido** diz a tarefa que pediu, o projeto, quando, o prazo e a série. Uma decisão que
substitui outra (uma nova rodada) diz o número da anterior, com **Ver a #n**, que a abre em destaque no topo
(`#/decisions?open=<n>`), mesmo que já tenha saído da lista. A ação do sistema, quando há, diz o que a
resposta dispara e, depois, o resultado.

Respondida, a decisão mostra a resposta, se seguiu a recomendação, como chegou à tarefa e, por 2 minutos,
**Corrigir a resposta** (a correção também vai à tarefa). As respostas anteriores ficam no histórico.
**Cancelar esta pendência** pede confirmação e aceita um motivo opcional (até 200 caracteres), que a tarefa
lê junto com o cancelamento.

Título, contexto, opções e motivo são escritos pelo agent: a tela os mostra como texto puro, sem formatação
nem links, e as imagens são a cópia que o daemon guardou quando o agent pediu.
