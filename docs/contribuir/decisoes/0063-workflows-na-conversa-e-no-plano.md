# 0063. Workflows pedidos pela conversa do chamado e pelo plano

- **Estado:** aceita
- **Data:** 2026-12-22
- **Relacionadas:** [0049](0049-workflows-nativos.md) (workflows nativos), [0055](0055-chamados-por-etapas.md)
  (chamados por etapas), [0058](0058-automacoes-e-quadro-num-lugar-so.md) (automações e quadro num lugar só) e
  [0022](0022-entrega-de-subtarefas.md) (entrega ao pai).

## Contexto

Um fluxo comum é "o Claude analisa, outro agent implementa": por exemplo, o Claude Code lê o chamado e escreve o plano,
e o Oh My Pi com o OpenCode faz o código. O workflow (ADR 0049) já descreve isso, com um passo por CLI e a autonomia de
cada passo. Faltavam três coisas:

- **A conversa do chamado não via os workflows da etapa.** O agent só os achava se alguém citasse o nome, e o
  `run_workflow` do MCP procurava o projeto pela pasta da tarefa. Uma conversa aberta na pasta do chamado, fora de
  qualquer projeto, nunca achava um workflow.
- **O teto da conversa barrava o workflow que a pessoa queria.** Uma conversa `edit` pedir um workflow com um passo
  `full` era recusado (`autonomia acima da de quem pediu`). O teto está certo para quem age sozinho, mas aqui a pessoa
  está na frente e pode decidir.
- **Imagem e anexo não chegavam ao workflow.** A conversa recebe prints colados; o workflow não tinha como levá-los
  ao passo que precisa deles.

## Decisão

**A conversa pede e a pessoa decide.** O `run_workflow` chamado por uma conversa (`chat`) que pede mais autonomia do
que a dela não roda nem falha. O daemon guarda o pedido como **pendência com ação** (`workflow_run`): título, passos
com CLI e autonomia, entradas e anexos, com as opções **Rodar** e **Não rodar**. A pessoa responde no cartão que aparece
acima da conversa ou em Decisões; **Rodar** executa a ação no daemon e a resposta que volta ao agent diz se começou.

- **Só a pessoa tira o teto.** A execução confirmada usa a origem `Confirmed`, que vale como pedido da pessoa (sem
  teto, isolamento da conversa, execução ligada a ela). Nada abre essa origem sem a resposta à pendência, e a resposta é
  rota só do token mestre. Tarefa que não é conversa (subtarefa, passo de workflow) continua recusada como antes.
- **O conteúdo confirmado é o que roda.** O pedido guarda o hash do arquivo; se o workflow mudou entre o pedido e o
  clique, nada roda e o motivo volta ao agent. A aprovação de conteúdo (ADR 0048) continua valendo por cima.
- **Todo pedido tem um fim só.** A ação roda uma vez, com o resultado gravado na pendência; corrigir a resposta depois
  que começou é recusado. A queda do daemon entre a resposta e a execução é retomada na reconciliação, só para quem
  escolheu **Rodar**.
- **"Ajustar entradas"** é a mesma opção **Rodar** com outras entradas e anexos
  (`POST /api/pending/{id}/run-workflow`), conferidos de novo antes de rodar.
- **Anexos vão para o primeiro passo `agent`.** A conversa passa os anexos dela pelo nome (ou caminho dentro da pasta
  de anexos dela, nunca de fora); o pedido guarda cópias numa pasta própria; a execução recebe as dela; o primeiro passo
  `agent` do arquivo recebe cópias, como a primeira mensagem de uma tarefa. O formulário de rodar aceita colar,
  arrastar e o clipe, como o Composer.
- **A conversa do chamado roda no projeto do chamado.** Sem projeto na pasta da tarefa, vale o `project_id` do chamado.
  As entradas que o chamado conhece (título, itens, objetivo, pasta, contexto) são preenchidas pelo core
  (`cases::known_input`, a mesma regra do app), e a execução entra no histórico da etapa (`CaseRun` de workflow).
- **O contexto da conversa lista os workflows da etapa**, com os passos, as CLIs, a autonomia e as entradas, e avisa
  quando um pede mais do que a conversa.

**O fim volta a quem pediu.** A execução pedida por uma conversa (direto ou confirmada) e a do plano levam `deliver`;
ao acabar, a tarefa recebe uma mensagem com o estado, os passos e as saídas cortadas, cercadas como dado, como a
entrega de uma subtarefa (ADR 0022). Uma vez só: a marca `delivered_at` é gravada antes do envio e desfeita se o envio
falhar, e a reconciliação entrega o que a queda deixou. Execução antiga, sem `deliver`, nunca é entregue.

**Imagens na resposta.** A resposta de uma pendência aceita anexos (só a primeira, não a correção): vão para a pasta da
tarefa que perguntou e seguem com a mensagem, ou, na confirmação de um workflow, para a pasta da execução e para o passo
refeito (`feedback_attachments`).

**Workflow como item do plano.** Uma tarefa do plano pode levar `workflow: {name, inputs}`. Só a coordenadora a roda,
com `run_workflow` e `work_item` (o `delegate` recusa o item), com as dependências aceitas. A execução usa a origem
`Plan`, sem o teto da coordenadora: a pessoa aprovou o plano vendo os passos e o aviso de autonomia Total. As entradas
do plano valem sobre as que a coordenadora passa. O fim da execução fecha o item (aceito ou em revisão; falha volta a
aberto com o motivo) antes de entregar o fim à coordenadora.

**"Perguntar" no passo do Claude Code.** `permission: ask` abre o passo com a sessão viva no nível `ask`: o que `edit`
não cobre (Bash fora da lista, MCP pessoal, escrita externa) vira pedido de permissão, mostrado no cartão da execução
(também o da conversa que pediu) e na tarefa do passo. Valem as regras da sessão viva (ADR 0028): todo pedido tem fim, e
nenhuma resposta grava configuração na pasta. Só o Claude Code tem esse protocolo: em outra CLI o arquivo não valida
(`ask_needs_claude`), e sem a sessão viva o passo falha com o motivo. Na execução de gatilho, agenda ou bot, sem ninguém
para responder, `ask` vira `edit`. Para a conversa, `ask` conta acima de `edit` (pede o clique) e abaixo de `unattended`.

## Consequências

- O fluxo "analisa com o Claude, implementa com o Oh My Pi" roda a partir da conversa do chamado sem dar autonomia
  total à conversa: só o passo que precisa recebe, e só depois do clique.
- O pedido usa a infraestrutura das pendências (Decisões, contagem de "pedem atenção", prazo, série), sem tela nova
  para aprovar.
- Ação de pendência passou a ser executada pelo core (`run_answered_action`), não só registrada. Ação nova desse tipo
  entra ali, com o mesmo cuidado de um fim só.
