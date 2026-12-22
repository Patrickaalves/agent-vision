---
id: automacoes
title_en: Automations
category: automation
order: 5
icon: Blocks
routes: ["/automations", "/automations/runs"]
keywords: [bots, workflows, dify, execuções, automations, runs]
---

# Automações

`#/automations` reúne tudo o que trabalha por você: os [bots](bots.md), os [workflows](../workflows.md) e os apps do
[Dify](../integracoes/dify.md). O porquê do desenho está na
[ADR 0062](../../contribuir/decisoes/0062-automacoes-e-quadro-num-lugar-so.md).

## O que é cada peça

| Peça | Serve para | Quando age |
| --- | --- | --- |
| **Bot** | um agent com uma missão, com quem você também conversa | quando você pede, num evento ou numa hora marcada |
| **Workflow** | vários passos em ordem, cada um no modelo certo | quando você roda, numa hora marcada ou pelo gatilho de um bot |
| **App do Dify** | algo que você já montou no Dify | dentro de um passo de workflow |

O bot sabe **quando** agir e o workflow sabe **como** fazer. Para juntar os dois, use a ação **Roda um workflow** no
[gatilho do bot](bots.md#rodar-um-workflow).

## As partes da área

- **Automações:** a lista, com um cartão por peça: o que faz, quando age, a última execução e os botões. Há busca,
  filtro por tipo e por projeto.
- **Execuções** (`#/automations/runs`): as dos bots, as dos workflows e as das tarefas agendadas, numa lista só. As abas
  **Ao vivo** e **Histórico** são dos [workflows](../workflows.md#no-app).
- **Agenda:** os [agendamentos](agendamentos.md) de bots, tarefas e workflows.
- **Agents** e **Vínculos:** os [cadastros que os bots usam](bots.md#a-área-de-bots).
- **Dify:** a ligação com o Dify e os apps.
- **Loja:** os [apps prontos](loja.md), e o caminho para as telas que eles trazem.

## Criar

**Nova automação** pergunta o que você quer que aconteça e abre o assistente certo: descrever e deixar a IA montar,
vários passos em ordem, alguém que reage sozinho, algo com hora marcada, um app do Dify ou algo pronto da loja. Com a
lista filtrada por um tipo, o botão cria direto aquele tipo.

Os endereços antigos `#/bots` e `#/workflows` continuam valendo e levam para cá.
