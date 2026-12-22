# 0054. Workflows nativos

- **Data:** 2026-12-14
- **Estado:** aceita (substitui, para workflows, a sugestão de plugin da
  [0011](0011-plugins-fora-do-processo-e-identidades.md))

## Contexto

O agent-vision executa uma tarefa com preset, worktree, fila, teto diário, custo e conversa ao vivo, e
encadeia duas tarefas com `after` (uma dependência) e `review_with`. Isso não cobre pipelines com vários
passos, cada um numa CLI, modelo e esforço próprios, com entradas, saídas, dependências e uma parada para
confirmação humana.

A [0011](0011-plugins-fora-do-processo-e-identidades.md) resolveu que extensões de fora são plugins fora do
processo, com sandbox obrigatório. Para workflows isso não serve: o sandbox é o bubblewrap, só do Linux, e
plugins ficam bloqueados no Windows ([0027](0027-linux-e-windows-nativos.md)). Além disso, um plugin que
disparasse tarefas teria de reimplementar o envio, a fila, as worktrees, o teto e a leitura do resultado, e
guardaria um estado que não sobrevive à queda do daemon. Workflow é um arquivo declarativo, não código de
terceiros: não precisa de sandbox, e sim do portão de aprovação por conteúdo e de um teto de autonomia.

Um motor de workflows completo é grande demais para vir inteiro: o desenho aqui é um subconjunto pequeno,
compatível com o schema v3 do formato YAML de workflows já em uso (aceita `version: 2` ou `3`), ampliado em
etapas; o que não for suportado é recusado com mensagem clara.

## Decisão

**Workflow é um arquivo YAML declarativo, lido, validado e executado pelo próprio daemon; cada passo
`agent` é uma tarefa comum.** O código novo fica isolado em `core/src/workflows/` (spec, validação,
interpolação), `manager/workflows.rs` (execução) e `store/workflows.rs` (estado).

### Cada passo é uma tarefa

1. **O passo `agent` é criado por `submit`**, como a execução de um bot, com `meta` `workflow.run` e
   `workflow.step` (namespace só do daemon) e `client_ref` `workflow:<run>:<step>`. O `client_ref`
   idempotente ([0011](0011-plugins-fora-do-processo-e-identidades.md)) garante que uma repetição da subida
   ou do avanço não abra duas tarefas para o mesmo passo.
2. **O passo escolhe preset ou `agent`/`model`/`effort`**, e `worktree: true` usa as worktrees de sempre. A
   autonomia é a do preset **limitada ao `permission` do passo**, o teto de autonomia do workflow
   ([0053](0053-aprovacao-por-conteudo.md)): editar o preset nunca amplia o que o workflow aprovado pode
   fazer.
3. **O resto sai de graça:** custo e teto diário, fila e limites ([0023](0023-fila-de-subtarefas.md)),
   conversa ao vivo, eventos, tela da tarefa e a regra de `Task.status` ([0021](0021-status-e-o-estado-do-trabalho.md)):
   o passo termina quando a tarefa assenta. O `max_parallel` do DAG só limita quantos passos prontos abrem
   de uma vez.
4. **O avanço vem do fim do turno, sem processo próprio.** O gancho fica em `Manager::close_turn`, o lugar
   único onde o turno termina ([0022](0022-entrega-de-subtarefas.md)): grava estado e saída do passo, solta
   os próximos cujo `needs` satisfez ou encerra a execução. Não há polling nem laço em segundo plano.

### Estado durável e retomada

- Duas tabelas no banco, com JSON na coluna `data` e `CREATE TABLE IF NOT EXISTS`; banco existente continua
  abrindo.
- `workflow_runs`: `running`, `succeeded`, `failed`, `cancelled`, `waiting_human`, `halted_budget`. Guarda o
  workflow, o hash do YAML, o projeto, as entradas, o início, o fim e o erro.
- `workflow_step_runs`: `pending`, `running`, `succeeded`, `failed`, `skipped`, `cancelled`, com o id da
  tarefa, saída em texto e JSON com teto, hash da saída, início, fim e erro. Gravar o mesmo passo duas vezes
  não duplica a linha.
- Falha de um passo falha a execução e cancela os pendentes; `cancel` cancela as tarefas vivas; `timeout` é
  por passo e `limits.max_duration` por execução. O teto diário pode parar a execução em `halted_budget`,
  para retomar depois.
- Na subida do daemon, uma `reconcile` retoma as execuções `running` pelo estado gravado e pelo `client_ref`
  das tarefas: passo que já tem tarefa não abre outra, e passo que nunca abriu continua de onde parou.
- Retomar cria uma execução nova que pula os passos `succeeded` cujo hash da saída confere com o gravado. Se
  o YAML mudou, a retomada é recusada com o motivo.

### YAML, validação e interpolação

- O arquivo é lido por um crate novo, `serde-saphyr`: serde, YAML 1.2, parser puro em Rust e erro com linha,
  coluna e trecho, feito para não entrar em pânico com entrada malformada. Substitui o `serde_yaml`, arquivado.
- `version` 2 ou 3; `name`, `title`, `description`; `inputs` (`string`, `text`, `path`, `choice`, `bool`);
  `limits` (`max_duration`, `max_parallel` de 1 a 4); `steps` com `id`, `name`, `agent` (`claude`, `codex`,
  `antigravity` → `agy`; `opencode` e `kiro` são recusados como "CLI não suportada"), `preset`, `model`,
  `effort`, `permission` (`read-only`, `edit` ou `unattended`, como teto), `prompt`, `needs`, `timeout`,
  `worktree`, `output` (`format` `text`/`json`, `schema`, `max_chars`). No `confirm`: `message`, `reviews` e
  `on_reject`.
- Interpolação sem recursão: `{{ inputs.x }}`, `{{ steps.x.output }}`, `{{ steps.x.json.a }}`,
  `{{ run.id }}`, `{{ project.dir }}`, `{{ git.diff }}` e `{{ git.diff_stat }}` (por `git2`, com teto de
  tamanho), e os filtros `basename`, `dirname`, `trim` e `json`. Dado externo vai entre `<data>` e `</data>`,
  e um `</data>` dentro do valor é neutralizado.
- A validação devolve problemas com código estável, gravidade, "como consertar", linha e coluna: ids únicos,
  `needs` sem ciclo nem passo inexistente, referência a passo só anterior no grafo, entradas obrigatórias e
  `max_parallel` no intervalo. Campo desconhecido é erro com sugestão do nome mais próximo; campo conhecido
  do schema maior mas ainda não suportado diz "ainda não suportado" com o nome. Limite de tamanho de 256 KiB
  e de profundidade.
- Onde ficam: `<projeto>/.agent-vision/workflows/*.yaml` e `<dados>/workflows/`. O arquivo do projeto é lido
  por `nofollow`, é conteúdo não confiável e passa pela aprovação por conteúdo antes de rodar
  ([0053](0053-aprovacao-por-conteudo.md)); o global é confiável por padrão.

### Subconjunto por etapas

| Etapa | Recursos |
|---|---|
| 4a | `version`, `name`, `title`, `description`, `inputs` (`string`, `text`, `path`, `choice`, `bool`); passos `agent` e `confirm`; `needs` (DAG) com `max_parallel`; interpolação `{{ inputs.x }}`, `{{ steps.x.output }}`, `steps.x.json.a`, `project.dir`, `git.diff` (por `git2`) com dado externo dentro de `<data>`; `output.format` `text`/`json` com `schema`; `timeout`, `limits.max_duration`; `permission` como teto de autonomia |
| 4b | `when:`, `retry`, `on_error`, `outputs` tipadas, `for_each`, passos `http` (no daemon, com o cofre) e `command` (argv literal, por `av_core::process`, sem shell), `reduce` |
| 4c | Editor visual no app (`@xyflow/react`, dependência nova no app), explicar, modelos prontos, "Testar uma vez" |
| depois | reserva de CLI (fallback), economia/baseline, A/B, `mcp-tool`, conectores `uses:` |

### Confirmação humana e trava contra laço

- **O passo `confirm` abre uma pendência** ([0052](0052-pendencias.md)), de `kind` `question`, com Aprovar,
  Refazer e Rejeitar; `reviews` mostra a saída do passo revisado. A execução fica `waiting_human` e o relógio
  do `max_duration` para. Só a rota do token mestre responde: Aprovar segue, Refazer repete o passo revisado
  uma vez e Rejeitar segue o `on_reject`. Nenhuma ferramenta MCP responde.
- **Uma tarefa de workflow não inicia outro workflow.** A `meta` `workflow.run` é só do daemon e acompanha a
  tarefa do passo e o que ela delegar; `run_workflow` recusa uma tarefa que já a carrega. É a trava contra
  laço e contra um workflow que se chama em cadeia.

### MCP, rotas e app

- **MCP:** `list_workflows`, `run_workflow`, `workflow_status`, `workflow_wait` (curta, até 50 s) e
  `workflow_validate`. Nenhuma ferramenta aprova.
- **Rotas:** `/api/workflows` (listar, ler e gravar YAML, validar, executar), `/api/workflow-runs` (listar,
  detalhe, cancelar, retomar) e `/api/workflow-drafts` (adotar). Adotar rascunho é só do token mestre.
- **App:** área "Workflows" com Biblioteca (formulário de execução gerado das `inputs`), Execuções (linha do
  tempo por passo, com link para a tarefa de cada passo), Rascunhos e, na 4c, Editor. Depois vieram Ao vivo,
  Agendados e Histórico (abaixo).

### Agendados e histórico

- **Agendar um workflow é um alvo dos agendamentos** ([0034](0034-bots-genericos-vinculos-e-agendamentos.md)),
  `ScheduleTarget::Workflow` com as entradas fixas, e não um gatilho próprio: o relógio, a recorrência, o `catch_up`
  e o `skip_if_running` são os mesmos. O disparo passa pelo portão de sempre, com origem `schedule`.
- **O do projeto só roda com o conteúdo que a pessoa confirmou** (`approved_hash`, o hash que ela viu ao salvar).
  Mudou, o disparo não abre nada e pede reconfirmação; reconfirmar confere o hash visto contra o de agora. A
  aprovação por conteúdo continua valendo por cima disso: aprovar o conteúdo novo não reconfirma o agendamento.
- **O histórico não tem tabela própria:** é montado na leitura de `approvals`, `workflow_runs` e das pendências das
  confirmações. A execução passa a guardar quem pediu (`origin`) e o agendamento (`schedule`).

## Alternativas descartadas

- **Plugin de workflow** ([0011](0011-plugins-fora-do-processo-e-identidades.md)): não roda no Windows
  ([0027](0027-linux-e-windows-nativos.md)) e reimplementaria tarefa, fila, worktree e custo.
- **Um processo próprio do motor:** duplicaria o estado das tarefas, e uma queda deixaria motor e tarefas
  discordando; o fim do turno já é o lugar único de assentamento ([0022](0022-entrega-de-subtarefas.md)).
- **Um job ([0017](0017-operacoes-longas-como-jobs-e-tela-de-atividade.md)) ou uma subtarefa por passo:** job
  não tem preset, worktree nem conversa, e subtarefa precisa de um pai, que a execução não é. Tarefa comum
  serve para os dois papéis.
- **Formato próprio:** os arquivos que a pessoa já tem não serviriam. O subconjunto do schema v3 aceita o
  que cabe e recusa o resto com o nome do campo.
- **Continuar com o `serde_yaml` ou um dos seus forks:** o original foi arquivado, e os forks continuam com o
  mesmo parser (libyaml transpilado); o `serde-saphyr` é YAML 1.2, em Rust puro, com a posição e o trecho do
  erro.

## Consequências

- Os passos aparecem no quadro, na Atividade, no Uso e nas notificações como qualquer tarefa; cancelar,
  inspecionar e abrir a conversa de um passo não precisam de nada novo.
- Um arquivo de projeto novo ou alterado só roda depois de aprovado, e o teto de autonomia do passo limita o
  preset; o workflow global não pede aprovação, mas continua limitado pelo `permission` de cada passo.
- O core continua sem rede: o passo `http` da etapa 4b fica no daemon e resolve segredo pelo cofre, e o
  passo `command` usa `av_core::process` com argv literal, sem shell.
- Dependência nova: `serde-saphyr` no core. As telas do app e as ferramentas MCP entram nas fases seguintes
  sem mudar o modelo de execução; a etapa 4c traz `@xyflow/react` só no app.
- Fica para depois, fora do núcleo 4a: `when`, `retry`, `on_error`, `for_each`, `http`, `command`, `reduce` e
  saídas tipadas (4b); editor visual, explicar, modelos prontos e "Testar uma vez" (4c); reserva de CLI,
  economia/baseline, A/B, `mcp-tool` e conectores `uses:`.
