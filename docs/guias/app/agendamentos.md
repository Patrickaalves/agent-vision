---
id: agendamentos
title: Agenda
title_en: Schedules
category: automation
order: 20
icon: CalendarDays
routes: ["/schedules"]
keywords: ["agendar", "agendamento"]
---

# Agendamentos

Um agendamento roda algo numa hora marcada, de uma vez ou sempre: pede a um [bot](bots.md), abre uma tarefa
comum num projeto ou roda um [workflow](#workflows-agendados). Ficam na **Agenda**, em
[Automações](automacoes.md) (ou **Abrir agendamentos** na
[paleta](atalhos-e-paleta.md)), num lugar só para o app inteiro. O **Como funciona** da Agenda resume o fluxo em
três passos e começa aberto enquanto não há agendamento.

## Criar

**Novo agendamento**:

- **Nome**: o que aparece na lista e no título da tarefa.
- **Quando**: o diálogo mostra a recorrência por extenso ("Dias úteis às 09:00").
  - **Uma vez**: data e hora.
  - **A cada N**: minutos, horas ou dias; no mínimo 15 minutos.
  - **Diário**: hora local do computador, com os dias da semana (atalhos **Todo dia**, **Dias úteis** e
    **Fins de semana**).
  - **Mensal**: dia de 1 a 28 e hora.
- **O que roda**:
  - **Um bot**: o bot e o pedido. Vazio, vale a missão do bot.
  - **Uma tarefa**: o projeto, o preset (sem preset, o agent padrão) e o pedido.
- **Recuperar execução perdida**: se a hora passou com o daemon desligado (ou com o computador suspenso), roda
  uma vez quando ele voltar. Desligado, a vez que atrasou mais de 2 minutos é perdida: a lista mostra o aviso e o
  agendamento segue para a próxima.
- **Pular se a anterior ainda roda** (ligado por padrão): não abre outra execução em cima da anterior; a lista
  mostra que pulou.

Enquanto você edita, o diálogo mostra as **próximas 5 execuções**, já no seu fuso. No horário de verão, a hora
que não existe passa para a próxima válida, e a hora repetida roda uma vez.

## Acompanhar

No alto, um resumo diz quantos agendamentos estão ligados e qual roda primeiro ("2 ligados · próxima: Relatório
da manhã, em 20 min"). Logo abaixo, **Próximos 7 dias** mostra cada dia (Hoje, Amanhã, depois o dia da semana) com
os agendamentos que rodam nele e as horas; mais de quatro vezes no mesmo dia viram a contagem ("24 execuções"). As
datas vêm do daemon (`GET /api/schedules/agenda`), pela mesma regra do relógio. A lista separa os agendamentos de **Bots** e os de **Tarefas** e mostra, em cada um, a
recorrência em frase ("Dias úteis às 09:00"), o alvo, a próxima execução e a última, com o estado e o link da
tarefa. Dá para ligar e desligar, **Rodar agora** e editar. **Histórico** abre as últimas dez execuções, com o
estado ao vivo, quando rodaram, o custo e o link de cada tarefa. A execução de
um agendamento é uma tarefa como as outras, marcada com o agendamento de origem.

Um agendamento **Uma vez** se desliga depois de rodar. Apagar o bot ou o projeto do alvo desliga na hora os
agendamentos que apontavam para ele, com o motivo na lista; para religar, escolha outro alvo (desligar e apagar
continuam funcionando). Apagar o preset de um agendamento de tarefa só o deixa sem preset: ele segue ligado, com
o agent padrão do projeto.

## Workflows agendados

Um agendamento também roda um [workflow](../workflows.md), com as entradas fixas. Ele se cria e se edita na
própria Agenda, no grupo **Workflows** (**Agendar um workflow**): o projeto, o workflow, quando roda (com as próximas datas)
e as entradas, geradas do workflow. Ele entra no resumo e nos próximos 7 dias, como os outros.

- **Salvar confirma a versão de agora do arquivo**, que o diálogo mostra pelo começo do hash. O workflow do projeto
  só roda enquanto o arquivo for essa versão: se mudar, o agendamento **para e pede reconfirmação** (estado
  «Precisa reconfirmar», sem rodar nem pelo **Rodar agora**). **Reconfirmar** mostra a versão confirmada e a de
  agora e leva ao editor para ler a mudança; confirmar grava a versão nova. Se o arquivo mudar de novo enquanto você
  lê, a reconfirmação é recusada.
- O workflow global é do próprio usuário: roda com o conteúdo que tiver na hora.
- A aprovação por conteúdo continua valendo: sem ela, o disparo não roda e o motivo fica na linha; aprovar é na tela
  **Aprovações**.
- A execução aberta é uma execução de workflow comum, marcada com o agendamento: aparece em **Execuções** com
  «Agendamento» em quem pediu, e o **Histórico** da linha mostra as últimas dez.
- Agendamentos de workflow não entram na exportação de configuração: a confirmação vale para o conteúdo desta
  máquina.

## O daemon

O daemon confere os agendamentos a cada 15 segundos enquanto está de pé; com o daemon embutido do app, isso só
acontece com o app aberto. Para que os agendamentos rodem sem o app, deixe o `av daemon` rodando (ver
[Daemon e app](../../comecar/daemon-e-app.md)). `AV_SCHEDULES=0` desliga os agendamentos (ver
[Variáveis de ambiente](../../referencia/ambiente.md)).

A agenda simples do diálogo de delegar (**Agendar** com **Repetir todo dia**) continua valendo para uma tarefa
só; para o que se repete, use os agendamentos.

As rotas estão em [API REST](../../referencia/api-rest.md#agendamentos).
