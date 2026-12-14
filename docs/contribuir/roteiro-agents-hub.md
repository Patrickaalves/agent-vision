# Roteiro: trazer recursos do agents-hub para o agent-vision

Estado: **estudo e roteiro, nada implementado.** Data: 14/12/2026.

Este documento compara os dois projetos, propõe como cada recurso entra no agent-vision e ordena o trabalho em
fases. Antes do código, cada fase ganha uma ADR em `docs/contribuir/decisoes/`, no formato das que já existem.

Recursos pedidos:

1. Loja e tela de Apps
2. Aprovação
3. Cofre de segredos
4. Integração opcional com ai-memory e ai-jail
5. Workflows e Dify
6. Pendências

---

## 1. Resumo

- O agent-vision já tem **cerca de um terço da base**:
  - catálogo de plugins com SHA-256, aprovação separada da instalação e sandbox;
  - credencial guardada só como referência;
  - ai-memory por preset, via `ai-memory call`;
  - aprovação de permissão e perguntas ao vivo no Claude Code;
  - cadeias simples de tarefas (`after`, `review_with`), bots e agendamentos.

  O roteiro **estende** essas peças em vez de copiar o desenho do agents-hub.
- **Três regras do agent-vision mandam no desenho:**
  1. **Plugins não rodam no Windows**, porque o sandbox é o bubblewrap (ADR 0027). Por isso, Loja, Apps e
     Workflows não podem depender de plugin: precisam ser **nativos no daemon** e **declarativos**, sem código de
     terceiros executando.
  2. **"O daemon não guarda tokens de terceiros"** (ADR 0005). O Cofre exige revisar essa ADR.
  3. **O core não tem rede** (ADR 0005). Busca na loja, Dify e status do ai-memory ficam no daemon.
- O agents-hub tem bem mais código nesses assuntos (só o motor de workflows passa de 80 mil linhas). **Não é um
  porte linha a linha.** Trazemos o modelo, os formatos e as regras de segurança, e reaproveitamos o que o
  agent-vision já tem:
  - tarefa, preset, worktree, fila, teto diário, MCP do daemon, entrega ao pai, jobs e eventos no WebSocket.
- Ordem proposta, pela dependência entre os recursos:
  **Cofre → Pendências → Aprovação → Workflows (núcleo) → Loja e Apps → Dify → ai-memory completo → ai-jail.**
  ai-memory e ai-jail são trilhas independentes e podem andar em paralelo a qualquer momento.

---

## 2. O que já existe e o que falta

| Recurso | O agent-vision já tem | Falta | Reaproveitar |
|---|---|---|---|
| **Loja** | Catálogo oficial de plugins embutido no build (`plugins/catalog.json`, `daemon/src/plugins/catalog.rs`), SHA por arquivo, instalação sem rede | Fontes remotas, índice de apps, níveis de confiança, plano de instalação com hash, travamento, remoção segura | `digest.rs`, `dev::Staging`, fluxo `enable` com permissões, `bundle.rs` (importa preset/conexão/skill desligados) |
| **Tela de Apps** | `PluginCatalog.tsx` (um `<details>` nas Configurações), `PluginsPanel.tsx` | Tela própria (Descobrir, Instalados, Fontes, detalhe) | Rotas lazy do `router.tsx`, padrão de `components/bots/` |
| **Aprovação** | Plugin: aprovar ≠ instalar; resumo SHA-256 invalida. Tarefa: `Autonomy::Ask` (efêmero, só Claude Code vivo) | Aprovação durável por hash para workflows e apps, por repositório; tela Aprovações | `plugins/digest.rs`, guarda do token mestre, `scopes.rs` |
| **Cofre** | `CredentialSource` por referência (variável ou comando), `credentials.rs` resolve na hora; exceções em `<dados>/secrets/` | Guardar o valor no chaveiro do sistema; tela Cofre | Encaixe como 3º tipo de `CredentialSource` |
| **ai-memory** | `daemon/src/ai_memory.rs`: ferramentas por preset (leitura/escrita), escopo fixo, conteúdo não confiável | Estado (instalado, servidor, token), tela, ligar hooks/MCP nas CLIs a pedido, handoff no fim da tarefa, resumo no prompt do workflow | `cli_link.rs` (registrar nas CLIs só a pedido) |
| **ai-jail** | Nada (sandbox só para plugins) | Detectar, perfis, envolver `spawn_agent`, falha fechada | Padrão de `sandbox/` e `process::spawn_agent` |
| **Workflows** | `after` (1 dependência), `review_with`, `meta` com namespace, templates, bots, agendamentos | Arquivo de passos, execução com estado por passo, DAG, confirmação, saídas tipadas, retomada, telas | Cada passo de agente vira **uma tarefa comum** via `submit` (como `bot_run`), `client_ref` contra duplicar |
| **Dify** | Nada | Conexão, passo `dify`, lista de apps, gatilhos, proposta de importação | Cofre, `reqwest` (já no daemon), pendências |
| **Pendências** | `AskUserQuestion` ao vivo (ADR 0030), `asks_question` para o pai (ADR 0026), cartões de pedido de bot | Fila **durável** de decisões para a pessoa, de qualquer CLI, com recomendação, grupo e espera | Tabela `TOOLS` (`orchestration.rs`), entrega ao pai (ADR 0022), barramento + WebSocket |

---

## 3. Regras do agent-vision que valem para tudo

- **Processo** só por `av_core::process` (`spawn`, `spawn_agent`, `Tree::adopt`). **Caminho** só por
  `av_core::paths`. **Shell** só por `av_core::shell`. O que faltar no Windows fica marcado `PENDENTE` e listado em
  `docs/comecar/windows.md`.
- **git** só por `git2`.
- **Banco:**
  - SQLite com JSON na coluna `data` (ADR 0002), `init()` com `CREATE TABLE IF NOT EXISTS`;
  - os bancos que já existem precisam continuar abrindo;
  - a tarefa grava pelo caminho certo (`update_task` / `save_task_state`).
- **Tipos para o app:** `#[derive(ts_rs::TS)]` só no core e `cargo bindings`; o teste `core_ts_em_dia` confere.
- **Rotas:**
  - toda rota nova ganha decisão em `scopes.rs::ROUTES` e entra em `docs/referencia/api-rest.md` (o teste `docs`
    confere);
  - variável `AV_*` nova entra em `docs/referencia/ambiente.md`.
- **Ferramentas MCP:**
  - toda ferramenta nova entra na tabela `TOOLS`, que é a fonte única para Claude, Codex, Oh My Pi e Antigravity;
  - a skill embutida (`agent_vision_skill.md`) e `docs/referencia/mcp.md` são atualizadas junto.
- **Segredo nunca** vai para log, banco, argv, evento ou resposta da API.
- **Decisão humana** só pela rota do token mestre. Token de tarefa e MCP **nunca** aprovam nem respondem.
- **Operação longa** vira job (ADR 0017).
- **App:** i18n em `en` e `pt`; tokens de cor do tema; ícones `lucide`; testes `*.agent.test.tsx`.
- **Convenções:** commits em Conventional Commits, em português; docs atualizadas no mesmo commit; CI com
  `-D warnings` no Linux e no Windows.

---

## 4. Decisões do dono

**Respondidas em 14/12/2026:**

- **D1:** desenvolver no fork e **depois propor ao projeto original**. Consequência: cada fase precisa ser um PR que
  o Pedro aceite sozinho. Isso pede:
  - ADR no formato do projeto;
  - Conventional Commits em português, **sem gitmoji e sem trailer `Passo:`** no histórico que vai para o
    original;
  - docs e testes no mesmo PR;
  - nada específico do agents-hub (pastas `.agents-hub/`, specs do hub) nos PRs.
- **D7:** fazer **os dois sentidos do Dify** (o agent-vision chama o Dify, e o Dify chama o agent-vision pelos
  gatilhos). A fase 6b deixa de ser adiada.
- **D2 a D6:** seguem a recomendação abaixo.

Tabela original das perguntas, com a recomendação:

| # | Decisão | Recomendação | Por quê |
|---|---|---|---|
| D1 | **Onde vive o código:** só no fork, ou proposto ao projeto original (Pedro Mossi; os 701 commits atuais são dele)? | Desenvolver no fork, uma branch e uma ADR por fase, em PRs pequenos. Adicionar o remoto `upstream` para continuar recebendo as atualizações dele. Propor upstream só o que fizer sentido para ele (Cofre e Pendências são candidatos). | Divergir muito do original torna cada atualização dele um conflito. Módulos novos e isolados diminuem isso. |
| D2 | **Workflows:** módulo nativo do daemon ou plugin (como a ADR 0011 sugere)? | **Nativo.** | Plugin não roda no Windows, que é a sua máquina. Nativo reaproveita tarefa, preset, worktree, fila e custo. |
| D3 | **Formato dos workflows e apps:** compatível com o agents-hub ou próprio? | **Compatível com um subconjunto** do YAML v3 do agents-hub e do `app.yaml`. O que não for suportado é recusado com mensagem clara. | Os workflows e apps que você já tem passam a servir nos dois. Exige um crate de YAML (dependência nova, escolhida na ADR). |
| D4 | **Cofre:** chaveiro do sistema operacional? | **Sim**, pelo crate `keyring` (Credential Manager no Windows, Secret Service no Linux). Sem chaveiro, a alternativa é uma variável de ambiente definida pela pessoa; nunca um arquivo. | É o mesmo modelo do agents-hub. Revisa a ADR 0005 de forma explícita. |
| D5 | **O que é um "app" aqui?** | **Pacote declarativo:** skills, presets, conexões MCP, modelos de tarefa, workflows e guias de ferramenta. Plugin executável continua no caminho atual (só Linux). Telas declarativas do agents-hub ficam fora da v1. | Instalar app não executa código de terceiros, então funciona no Windows sem sandbox. |
| D6 | **ai-jail:** prioridade? | **Baixa.** Detectar e mostrar o estado em todas as plataformas; isolar só no Linux. | O ai-jail não roda no Windows nativo, e o agent-vision não suporta macOS. |
| D7 | **Gatilho de entrada do Dify** (o Dify chamando o agent-vision): agora ou depois? | **Depois** (fase 6b). Começar só com "o agent-vision chama o Dify". | Exige ouvir fora de `127.0.0.1` (o Dify roda em Docker), o que pede uma ADR de segurança própria. |

---

## 5. Desenho por recurso

### 5.1 Cofre

**O que é:** guardar o valor do segredo no chaveiro do sistema operacional. O banco guarda só o nome.

**Core e daemon**
- `CredentialSource::Vault { name }`, resolvido em `daemon/src/credentials.rs`, com o mesmo cache e a mesma
  invalidação por 401/403 que já existem.
- Conexões, plugins, fontes da loja e Dify passam a aceitar `vault:<nome>` sem mudar o resto.
- Novo módulo `daemon/src/vault.rs`:
  - `set`, `delete`, `exists` e `list` (só nomes);
  - nome em `^[A-Za-z][A-Za-z0-9_-]{0,63}$` ou escopado como `<fonte>/<app>/<nome>`.
- Tabela `vault_names` (nome, data de criação) e `uses()`, que varre conexões, fontes, workflows e Dify para mostrar
  onde cada nome é usado e quais faltam.
- Migrar as chaves que hoje ficam em `<dados>/secrets/` (narração, diário, benchmarks) é **opcional**, numa
  segunda etapa.

**Rotas (só token mestre)**
- `GET /api/vault`: nomes, usos e faltando.
- `PUT /api/vault/{name}` com `{value, confirm_name}`.
- `DELETE /api/vault/{name}`: devolve os usos que o segredo tinha.

**App:** painel "Cofre" nas Configurações, com lista, "definido: sim/não", "usado por" e diálogo para definir ou
trocar. O valor nunca volta do servidor.

**Fora:** prova de presença com WebAuthn (o agents-hub tem; aqui o token mestre mais a confirmação bastam na v1).

**ADR:** "Cofre no chaveiro do sistema", revisando a 0005.

### 5.2 Pendências (decisões para a pessoa)

**O que é:** uma fila durável onde qualquer agente (de qualquer CLI) pede uma decisão, com opções, a recomendação
e o motivo. A pessoa responde no app, quando puder.

**Diferente do que já existe:**
- `AskUserQuestion` e `Autonomy::Ask` continuam como estão: são **dentro do turno**, ao vivo e só no Claude Code.
- A pendência é **fora do turno**: o agente segue ou termina, e a resposta volta depois.

**Modelo:** `store/pending.rs`, tabela `pending`, com JSON em `data` e colunas indexadas: `project_id`, `state`,
`dedupe_key`, `group_key`, `task_id`, `seq`. Campos vindos do agents-hub:

- **Conteúdo:**
  - `kind` (`question` ou `design`);
  - `title` (até 120) e `context` (até 4000);
  - `options[{label, detail, recommended}]` (até 8, A–H) e `recommendation_reason`;
  - `allow_other`, `attachments` (PNG copiado e conferido) e `due_at`.
- **Ligações:** `dedupe_key`, `replaces` (rodada anterior) e `group{key, title, order}`.
- **Estado:** `open`, `answered`, `cancelled` ou `expired`.
- **Resposta:** `answer{form, option, text, by, at}`, `followed_recommendation` (calculado pelo daemon) e
  `answer_history`.
- **Deduplicação:** índice único `(project_id, dedupe_key)` enquanto a pendência está aberta ou vencida.

**Regra herdada:** o daemon corta e avisa, mas não recusa. Texto longo e falta de recomendação viram aviso. Só
recusa por limite (abertas por tarefa, criações por hora) ou por pedido inválido.

**Ferramentas MCP**, na tabela `TOOLS` e em inglês, como as demais:
- `pending_create`, `pending_recommend`, `pending_status`, `pending_wait` (curta, no máximo 50 s), `pending_cancel`.
- **Nenhuma ferramenta responde.**

**Melhor que no agents-hub:**
- **A identidade é a tarefa**, provada pelo token dela, e não um nome declarado.
- Quando a pessoa responde, o daemon **entrega a resposta à tarefa como mensagem** e abre um turno, como a
  entrega de subtarefa (ADR 0022/0026). O agente não precisa ficar esperando com long-poll.
- Opcional: a tarefa espera em `WaitReason::Decision`, como já faz com `Permission`.

**Rotas**
- Leitura: `GET /api/pending` (filtros), `/api/pending/count`, `/api/pending/{id}`, `/api/pending/series/{key}`.
- Escrita, só token mestre: `POST /api/pending/{id}/answer|correct|cancel` e `POST /api/pending/follow-recommendations`.

**Eventos:** `pending_created`, `pending_answered` e `pending_cancelled` no barramento. O WebSocket só atualiza o
cache (ADR 0009). Notificação do sistema pelo Tauri.

**App:**
- tela "Decisões" com filtros, contagem na barra superior e cartão "Precisa de você" na Home;
- formulário com o contexto primeiro, depois a recomendação com o motivo e o botão principal, depois as opções
  com o efeito de cada uma, "Outra" em texto livre e corrigir em até 2 minutos;
- série por grupo ("Pergunta 3 de 8");
- botão "Seguir todas as recomendações".

**Ganchos:** o passo `confirm` dos workflows, a importação do Dify e a aprovação de app podem abrir pendência em vez
de inventar uma fila própria.

**Fora na v1:** Telegram e outros canais (depois, via Dify).

**ADR:** "Pendências: decisões duráveis pedidas pelos agents".

### 5.3 Aprovação

**O que é:** nada que um arquivo de fora traga, como workflow, app ou fonte de loja, age antes de a pessoa aprovar
**aquele conteúdo exato**.

**Modelo:** tabela `approvals`:
- `kind` (`workflow`, `app` ou `source`), `subject` (caminho relativo ou id), `scope` (`repo` ou `folder`);
- `repo_key` (raiz do repositório principal, por `git2`, para valer também nas worktrees), `sha256`;
- `approved_at`, `revoked_at` e `summary` (o que foi mostrado).

**O que invalida:** qualquer byte do arquivo, menos a lista de campos cosméticos que a ADR definir. Revogar
também invalida.

**Teto de permissão:** o workflow declara a autonomia máxima de cada passo. Na execução, a autonomia do preset é
**limitada** a esse teto. Assim, editar um preset não amplia o que um workflow aprovado faz, mesmo que o preset não
entre no hash.

**Portão:** `approval_check(kind, subject, hash)` antes de executar ou instalar.
- Política por projeto: `ask` (padrão), `never` ou `always`.
- Workflow da pasta de dados do usuário (global) é confiável por padrão, como no agents-hub.

**Rotas (só token mestre):** `GET /api/approvals`, `GET /api/approvals/{id}/summary`,
`POST /api/approvals/approve {hash, confirm}`, `POST /api/approvals/{id}/revoke`.

**App:** tela "Aprovações" com Pendentes e Aprovados. Ela junta workflows, apps e fontes, e mostra os plugins que
estão em `needs_approval`, com link para o painel atual. O resumo mostra:
- passos, CLIs e autonomia máxima;
- escritas declaradas;
- segredos pedidos (pelo nome).

**Rascunho e instalado:** o agente só grava rascunho (pasta `drafts`). Adotar e aprovar são cliques da pessoa.
"Testar uma vez" fica para depois.

**ADR:** "Aprovação por conteúdo para workflows e apps", generalizando o resumo SHA-256 dos plugins (ADR 0011).

### 5.4 Workflows

**O que é:** um arquivo YAML com passos encadeados, cada um numa CLI, modelo e esforço próprios, com entradas,
saídas, dependências e confirmação humana.

**Execução nativa**, em `core/src/workflows/` (spec, validação, interpolação), `manager/workflows.rs` (execução) e
`store/workflows.rs`:
- **Cada passo `agent` é uma tarefa comum** criada por `submit`:
  - `meta` `workflow.run`/`workflow.step` (namespace só do daemon) e `client_ref` `workflow:<run>:<step>`, para a
    queda do daemon não duplicar o passo;
  - preset ou `agent`/`model`/`effort`/`autonomy` no passo;
  - `worktree: true` usa as worktrees que já existem;
  - custo, teto diário, fila de subtarefas (ADR 0023) e conversa ao vivo saem de graça.
- **Estado durável:**
  - `workflow_runs`: `running`, `succeeded`, `failed`, `cancelled`, `waiting_human`, `halted_budget`;
  - `workflow_step_runs`: `pending`, `running`, `succeeded`, `failed`, `skipped`, `cancelled`, com o id da tarefa.
- O avanço é guiado pelo **fim do turno da tarefa** (`close_turn`), sem processo próprio. Ao reiniciar, uma
  `reconcile` retoma de onde parou.
- **Retomada:** execução nova que pula os passos `succeeded` cujo hash da saída confere. Se o YAML mudou, recusa.

**Subconjunto do YAML v3, por etapas**

| Etapa | Recursos |
|---|---|
| 4a | `version`, `name`, `title`, `description`, `inputs` (`string`, `text`, `path`, `choice`, `bool`); passos `agent` e `confirm`; `needs` (DAG) com `max_parallel`; interpolação `{{ inputs.x }}`, `{{ steps.x.output }}`, `steps.x.json.a`, `project.dir`, `git.diff` (por `git2`) com dado externo dentro de `<data>`; `output.format` `text`/`json` com `schema`; `timeout`, `limits.max_duration`; `permission` como teto de autonomia |
| 4b | `when:`, `retry`, `on_error`, `outputs` tipadas, `for_each`, passos `http` (daemon, com cofre) e `command` (argv literal, por `av_core::process`, sem shell), `reduce` |
| 4c | Editor visual (React Flow / `@xyflow/react`, dependência nova no app), explicar, modelos prontos, "Testar uma vez" |
| depois | reserva de CLI (fallback), economia/baseline, A/B, `mcp-tool`, conectores `uses:` |

**Confirmação humana:** o passo `confirm` abre uma **pendência** (5.2) com Aprovar, Refazer e Rejeitar. A execução
fica em `waiting_human` e o relógio do prazo para.

**Trava contra laço:** uma tarefa de workflow não inicia outro workflow (`meta` herdada).

**Validação:** erros com código, linha, coluna e "como consertar". Campo desconhecido é erro, com sugestão do nome
certo.

**MCP:** `list_workflows`, `run_workflow`, `workflow_status`, `workflow_wait` (curta) e `workflow_validate`.
Nenhuma ferramenta aprova.

**Rotas:** `/api/workflows` (listar, ler e gravar YAML, validar, executar), `/api/workflow-runs` (listar,
detalhe, cancelar, retomar) e `/api/workflow-drafts` (adotar).

**App:** área "Workflows" com Biblioteca (formulário de execução), Execuções (linha do tempo por passo, com link
para a tarefa de cada passo), Rascunhos e, na 4c, Editor.

**Onde ficam os arquivos:** `<projeto>/.agent-vision/workflows/*.yaml` (projeto, exige aprovação) e
`<dados>/workflows/` (global). O conteúdo do projeto é não confiável: a leitura passa por `nofollow`.

**ADR:** "Workflows nativos" (substitui a sugestão de plugin da ADR 0011 para este caso).

### 5.5 Loja e Apps

**Formato:** `app.yaml` compatível com `agents-hub/app@1`: `id`, `version` SemVer, `items[]`, `requires`,
`permissions`, `secrets` (só nomes) e `config`. Cada tipo de item vira algo que o agent-vision já tem:

| Item do agents-hub | Vira no agent-vision | Observação |
|---|---|---|
| `skill` | skill em `<dados>/skills` (`skills.rs`) | copiar, sem link; não vale em lugar nenhum até marcar |
| `role` | preset | autonomia nunca acima do teto do app |
| `mcp` | conexão (`connections.rs`) | **entra desligada**, segredo como `vault:` |
| `workflow` | workflow (5.4) | passa pela aprovação (5.3) |
| `tool` | guia de instalação + `detect` (sonda fechada de versão) | nunca baixa nem executa instalador |
| `bundle` | resolve os membros | |
| — (novo) `template`, `preset` | modelo de tarefa, preset | itens próprios do agent-vision |
| — (novo) `plugin` | caminho atual de plugins | só Linux, aprovação própria |
| `screen`, `connector` | fora na v1 | |

**Fontes:**
1. O **catálogo oficial embutido** (evolução do `plugins/catalog.json`).
2. **Fontes remotas** (`https` ou pasta local/de rede), com `index.yaml` e SHA-256 por arquivo:
   - níveis `community`, `trusted` e `official`;
   - autenticação da fonte pelo cofre;
   - busca no daemon com cache por hash e `ETag`;
   - o cabeçalho de autenticação é retirado em redirecionamento para outro host.

**Instalação** (como no agents-hub):
1. `POST /api/apps/plan` devolve o plano: o que vem, o que pede, os segredos pelo nome e o `plan_hash`.
2. `POST /api/apps/install {plan_hash, typed_id}`. Se o plano mudou, 409.
3. A gravação é temporária e só fica de vez depois de conferir o hash.
4. O registro vai para a tabela `installed_apps` (versão, hash do manifesto, o que foi criado e o hash de cada
   arquivo).
5. **Remover** apaga só o que ainda tem o hash original e revoga as aprovações.
6. Instalar e atualizar rodam como **job** (ADR 0017).

**App:** item de menu **"Apps"** com:
- Descobrir: grade, busca e filtros;
- Instalados;
- Fontes;
- detalhe com as abas Sobre, O que vem, O que pede, Versões e Origem.

O catálogo de plugins sai do `<details>` das Configurações e passa a morar aqui.

**Fora na v1:** publicar (criar, empacotar, validar) e o equivalente a `app_criar`.

**ADR:** "Loja de apps declarativos".

### 5.6 Dify

**6a, o agent-vision chama o Dify:**
- Configuração: `base_url` (HTTP só em loopback ou rede privada; destino público exige HTTPS), chave da Service API
  por app guardada no cofre.
- Passo `dify` no workflow: `POST /v1/workflows/run` em streaming, entradas e saídas mapeadas e aviso quando o app
  é republicado.
- MCP `dify_apps` e `dify_run`, que só aparecem com o Dify configurado e nunca expõem chave.
- Tela "Dify": conectar, testar e apps prontos.
- A lista completa de apps pela API do console (login do console no cofre) é opcional, depois.

**6b, o Dify chama o agent-vision (gatilhos `on: dify`), decidido para esta rodada (D7):**
- listener separado, com token por gatilho no cofre;
- limite de tamanho e de disparos por hora;
- recusa `Origin` de navegador;
- teto de autonomia;
- ADR de segurança própria.

**Proposta de importação de DSL:** grava a proposta e abre uma pendência "Importar?". A pessoa responde A e o
daemon importa.

**Fora:** subir o Dify por Docker; canais (Telegram, WhatsApp) via Dify.

### 5.7 ai-memory (opcional)

Já existe a ponte de ferramentas por preset. Falta:

- **Estado:** sonda no daemon que encontra o binário (`AV_AI_MEMORY_BIN` ou `PATH`), roda `--version` e chama
  `GET <url>/admin/status` só em loopback, sem seguir redirecionamento.
  - Estados: `off`, `not_installed`, `server_down`, `needs_token`, `ready`.
  - O token **não** é lido pelo daemon; a CLI resolve.
- **Tela "Memória":**
  - cartão do programa, servidor (iniciar e parar o contêiner Docker, se a pessoa quiser) e checkup;
  - matriz por CLI: MCP ligado? hooks ligados?
- **Ligar nas CLIs, só a pedido:** `ai-memory install-hooks` e `install-mcp`, primeiro em prévia, depois com
  `--apply` após confirmação. O padrão é o de `cli_link.rs`, e o agent-vision **nunca** edita a configuração de
  terceiros à mão.
- **Handoff no fim da tarefa:** `memory_handoff_begin` com fatos (resultado, duração, arquivos alterados), só quando
  os hooks não estão naquela CLI.
- **`{{ memory.brief }}`** no prompt de workflow.
- **Marcador `.ai-memory.toml`:** criar a pedido.
- **Sem ai-memory, nada falha:** vira aviso e a tarefa segue.

### 5.8 ai-jail (opcional, só Linux)

- **Sonda:** binário, versão mínima e `bwrap`. Estados: `unsupported` (Windows, com a sugestão de usar o WSL),
  `not_installed`, `no_bwrap`, `blocked`, `ready`. Teste real com `ai-jail -- true`.
- **Isolamento por preset**, desligado por padrão:
  - envolve `process::spawn_agent` em `#[cfg(unix)]`;
  - perfil `padrao`: rede só para a API, home privada, `.env`/`*.pem`/`*.key` mascarados, variáveis passadas só
    por nome e nunca as que parecem segredo;
  - **falha fechada:** se a pessoa pediu isolamento e não dá, a tarefa não começa.
- **Cuidados:**
  - conferir com a sessão viva do Claude Code (ADR 0028), o PTY do terminal (`Tree::adopt`) e o MCP da tarefa
    (que precisa alcançar o daemon em `127.0.0.1`);
  - não embutir o ai-jail (GPL): só detectar e chamar.
- **ADR** própria.

---

## 6. Roteiro em fases

Tamanho relativo: P (alguns dias), M (1–2 semanas), G (mais de 2 semanas). Cada fase fecha com:
- `cargo test` dos crates tocados e `pnpm` test do app;
- `cargo bindings`;
- docs de referência atualizadas;
- CI verde no Linux e no Windows.

| Fase | Entrega | Depende de | Tam. | Pode correr junto com |
|---|---|---|---|---|
| **0** | Decisões D1–D7; ADRs; remoto `upstream`; crate de YAML escolhido | — | P | — |
| **1** | Cofre: chaveiro, `vault:` em conexões, tela | 0 | P | 2, 7a |
| **2** | Pendências: tabela, MCP, entrega à tarefa, rotas, tela Decisões, contador, notificação | 0 | M | 1, 7a |
| **3** | Aprovação por conteúdo: tabela, portão, tela Aprovações (com os plugins) | 0 | P–M | 2 |
| **4a** | Workflows núcleo: YAML, validação, execução por tarefas, DAG, `confirm` (pendência), retomada, MCP, Biblioteca e Execuções | 2, 3 | G | 7a |
| **5** | Loja e Apps: fontes, índice, plano, instalar e remover, itens skill/preset/conexão/template/workflow, tela Apps | 1, 3 (e 4a para o item workflow) | G | 4b |
| **4b** | Workflows: `when`, `retry`, `for_each`, `http`, `command`, `reduce`, saídas tipadas | 4a | M | 5 |
| **6a** | Dify: conexão, passo `dify`, MCP, tela, proposta de importação | 1, 2, 4a | M | 4c |
| **4c** | Editor visual, explicar, modelos | 4b | M | 6a |
| **7a** | ai-memory: estado, tela, ligar nas CLIs, handoff | 0 | M | qualquer |
| **7b** | ai-memory em workflows (`memory.brief`) | 4a, 7a | P | — |
| **8** | ai-jail no Linux | 0 | M | qualquer |
| **6b** | Gatilhos do Dify (entrada): listener separado, token por gatilho no cofre, limites, teto de autonomia | 6a + ADR de segurança | M | 4c, 7b |

**Paralelismo sugerido:** a fase 0 sozinha. Depois três trilhas: **{1 → 3}**, **{2}** e **{7a}**. Em seguida
**4a**, e então **{4b, 5}** juntas. Cada trilha numa worktree e numa branch.

**Critério de pronto de cada fase:** funciona no **Windows** (sua máquina) e no Linux, sem `PENDENTE` novo que
quebre o fluxo.

---

### 6.1 Fluxo de branches e PRs (decidido em 14/12/2026)

É o fluxo do próprio agent-vision: um PR por recurso, com o CI do GitHub.

- Cada frente integra os seus passos na branch `frente/av-<nome>`. O hub cria essa branch a partir do `master`, e cada
  passo nasce dela e volta para ela.
- O gate local por passo é leve: `clippy --all-targets -D warnings` e o typecheck do app. Os testes completos rodam no
  CI do PR (`rust`, `rust-windows`, `frontend`, `app`, `tauri`).
- Com a frente fechada, o coordenador faz push da branch para o fork e abre o PR para o `master` do fork. O dono aprova o
  merge.
- Depois do merge, o `master` local é atualizado, e as frentes ainda abertas recebem o `master`. Assim, um passo que
  depende de outra frente (por exemplo `av-aprovacao#AP-1` para o `WF-3`) enxerga o código dela.
- Para ir ao projeto original, o PR sai de uma branch nova a partir do `master` dele, sem `.agents-hub/` e sem `docs/specs/`.

## 7. Riscos

- **Divergir do original.** Cada atualização do Pedro pode conflitar em `model.rs`, `store.rs`, `router.tsx` e
  `api.ts` (arquivos grandes e centrais).
  - Mitigação: módulos novos e isolados, poucas linhas nos arquivos centrais, e sincronizar com o `upstream` a
    cada fase.
- **Aceitação no projeto original (D1).** O que o Pedro não aceitar fica só no fork. Para diminuir esse risco:
  - abrir a ADR de cada fase como PR **antes** do código, para ele opinar;
  - começar pelas fases menos polêmicas (Cofre e Pendências).
- **Escopo dos workflows.** O motor do agents-hub é enorme. Sem disciplina no subconjunto (4a, 4b, 4c), a fase 4
  não acaba.
- **Segurança da loja.** É conteúdo de fora:
  - SHA obrigatório, nada liga sozinho, segredos só por nome;
  - leitura de arquivos por `nofollow` e confinada;
  - YAML com limite de tamanho e profundidade.
- **Cofre no Linux sem Secret Service** (servidor, WSL): cair na variável de ambiente, com mensagem clara.
- **ai-jail e a sessão viva do Claude:** a interação com PTY, MCP e Job Object precisa de um spike antes da fase 8.

## 8. Fora do escopo desta rodada

- Publicar na loja e as ferramentas de autoria de app.
- Telas declarativas.
- Canais (Telegram, WhatsApp). Os gatilhos do Dify entram (D7), mas os canais que dependem deles ficam para depois.
- Prova de presença com WebAuthn.
- Economia, A/B e calibração de workflows.
- Subir o Dify por Docker.
- Reserva de CLI entre contas.
- macOS.

## 9. Referências no agents-hub (para quem for implementar)

| Assunto | Specs | Código |
|---|---|---|
| Loja e apps | `docs/specs/loja-de-apps.md`, `publicar-na-loja.md` | `internal/apps/internal/{sources,fetch,install}` |
| Aprovação e cofre | `docs/specs/modelo-de-confianca.md`, `chave-de-acesso-cofre.md` | `internal/trust/`, `internal/platform/vault/vault.go`, `engine/internal/executor/review/approval_hash.go` |
| Pendências | `docs/specs/pendencias-do-dono.md` | `internal/coordination/internal/pending/`, telas em `web/src/features/coordination/pending/` |
| Workflows | `docs/workflows.md`, `docs/specs/motor-workflow.md` | `internal/engine/` (validação em `spec/lint/`, regras em `spec/rules.go`) |
| Dify | `docs/specs/motor-workflow-dify-estudo.md`, `motor-workflow-dify-spike-s.md` | `internal/engine/internal/dify/`, `executor/steps/dify.go` |
| ai-memory | — | `internal/environment/internal/memory/` (`probe.go`, `install.go`, `handoff.go`, `scope.go`) |
| ai-jail | — | `internal/trust/internal/jail/` (`probe.go`, `wrap.go`, `profile.go`, `catalog.go`, `risk.go`) |
