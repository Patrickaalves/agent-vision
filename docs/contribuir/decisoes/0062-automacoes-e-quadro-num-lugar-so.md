# 0062. Automações e quadro num lugar só

- **Estado:** aceita
- **Data:** 2026-12-17
- **Complementa:** [0024](0024-quadro-plano-trabalho-e-execucoes.md), [0034](0034-bots-genericos-vinculos-e-agendamentos.md) e [0059](0059-chamados-por-etapas.md)

## Contexto

O menu chegou a 14 itens, e seis deles respondiam à mesma pergunta, "o que roda sozinho ou a um clique": Bots, Agenda,
Workflows, Dify, Apps e Telas de apps. Cada um nasceu com a própria lista, os próprios modelos, o próprio "novo" e o
próprio histórico. O estudo comparou o que cada peça faz:

| | Bots | Workflows | Dify | Apps |
|---|---|---|---|---|
| O que é | Um agent com missão | Passos encadeados | App pronto, de fora | Pacote que instala os outros |
| Pedido na hora | Sim | Sim, com formulário de entradas | Dentro de um passo | Não |
| Horário | Sim (Agenda) | Sim (aba Agendados) | Pelo workflow | Não |
| Evento (PR, falha, item novo) | **Sim** | Não | Só o que o Dify chama | Não |
| Vários passos e modelos por custo | Não | **Sim** | Sim, lá fora | Não |
| Aprovação do conteúdo | Não precisa | **Sim, pelo hash** | Pelo workflow | Na instalação |
| Histórico | Últimas na tela do bot | Abas Ao vivo, Execuções e Histórico | No Dify | Não |

Duas repetições eram evidentes: os agendamentos de workflow apareciam na Agenda sem poder ser editados ali, e as
execuções ficavam em dois lugares. E faltava o principal: o bot sabe **quando** agir e o workflow sabe **como** fazer,
mas um não chamava o outro.

No quadro, o mesmo desenho. Quadro e Chamados liam a mesma fonte de itens e os dois tinham uma coluna "Entrada", então
o mesmo item aparecia como novo nas duas telas.

## Decisão

**Automações** é um item só do menu, com uma navegação comum: Automações, Execuções, Agenda, Agents, Vínculos, Dify e
Loja. O menu passa de 14 para 8 itens.

- A lista reúne bots, workflows e apps do Dify no mesmo cartão: o que é, o que faz, quando age e o que dá para fazer
  agora. Há uma busca, um filtro por tipo e um de projeto. "Nova automação" começa pelo que a pessoa quer, não pelo
  nome da peça.
- Execuções junta as dos bots, as dos workflows e as das tarefas agendadas. A Agenda passa a editar os três tipos.
- **O gatilho de um bot pode rodar um workflow** (`run_workflow`). A pessoa confirma o conteúdo ao salvar, como no
  agendamento, e valem as regras dos dois lados:
  - o workflow do projeto que mudou desde a confirmação não roda até ser confirmado de novo;
  - o teto por hora do bot conta as duas formas de execução, e nada dispara pelo passado;
  - a autonomia de um passo não passa de `edit`, porque quem dispara é um evento, sem ninguém olhando;
  - só dados curtos e conferidos do evento entram nas entradas (número, repositório, endereço, id). Título e erro são
    texto de terceiros e ficam de fora: o passo os lê na fonte;
  - a tarefa de um workflow aberto por bot que falha não dispara `task_failed`, senão os dois entrariam em laço.

**Quadro** ganha a visão Chamados, ao lado de Plano, Trabalho e Execuções, com a busca e o projeto em comum. O item que
já é um chamado aparece com o selo dele na Entrada do Trabalho, e a tarefa de um chamado leva ao chamado.

Os endereços antigos (`#/bots`, `#/workflows`, `#/cases`) continuam valendo e levam ao lugar novo.

## Automações dentro da orquestração

A central de orquestração acompanha também as automações, para o que roda e o que espera a pessoa ficarem num lugar só:

- **Execuções juntas.** Acima dos planos, as execuções de workflow rodando ou esperando uma pessoa e as de bots e da
  agenda, lidas das mesmas listas das Execuções. As que esperam alguém contam como atenção.
- **Automação como passo do plano.** O plano dispara um workflow ou um bot pelo comando dele (`run_workflow` e
  `ask_bot` em `POST /api/plans/{id}`), com a mesma conferência de versão dos outros comandos. O workflow guarda quem
  pediu (`WorkflowRun.task`: a tarefa, pelo MCP, ou a coordenadora, pelo painel) e o estado do plano lista os ligados a
  ele. O bot não precisa de vínculo novo: a execução dele já é subtarefa da coordenadora e entrega o resultado a ela
  (ADR 0022). Disparar pelo painel é pedido da pessoa: o workflow roda sem o teto da coordenadora, e o de um plano
  isolado continua isolado.

O resultado de um workflow não volta à coordenadora sozinho, como volta o de uma subtarefa: ela o consulta com
`workflow_status`. Entregar o fim de uma execução à tarefa que a pediu fica para depois.

## O que ficou separado, e por quê

- **Os dados.** Bot, workflow, agendamento, item planejado e chamado seguem sendo coisas próprias. Fundir mudaria o
  formato de quem já usa, sem ganho na tela: o que confundia era procurar em vários lugares. O workflow ainda é um
  arquivo, com aprovação pelo conteúdo, e o bot é um cadastro.
- **O chamado e o item planejado.** O chamado anda por etapas que a pessoa muda e tem pasta própria; o item planejado
  anda sozinho, pelo estado das tarefas.
- **Aprovações e Decisões.** São o que espera a pessoa, de qualquer origem, e precisam estar à vista.

## Alternativas

- *Só agrupar num menu suspenso:* menos itens à vista, as mesmas telas e as mesmas repetições.
- *Transformar todo bot em workflow:* perderia a conversa com o bot e obrigaria a aprovar um arquivo para pedir algo
  simples.
