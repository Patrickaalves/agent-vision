# Ambiente e configuração

As variáveis de ambiente que o daemon, a CLI e o app leem, com o padrão de cada uma, e onde ficam as
preferências do app. O daemon lê as variáveis só ao subir: mudou uma, reinicie o daemon (ou o app,
se ele usa o daemon embutido).

## Preferências do app

As preferências do app (idioma, tema, padrões de delegação) não são variáveis de ambiente: ficam em
**Configurações**, no `localStorage` (`av.settings`), e estão em
[Configurações do app](configuracoes-do-app.md). A aba **Sistema** dessa janela mostra, só para leitura,
os valores que o daemon está usando ([Sistema](configuracoes-do-app.md#sistema)); a tabela abaixo diz
quais variáveis aparecem lá.

## Variáveis do daemon

Lidas por `Config::from_env` (`crates/daemon/src/lib.rs`), `Limits::from_env` e `Manager::open`
(`crates/core/src/manager/mod.rs`) e pelos módulos citados. Valor vazio ou inválido vale como
ausente, salvo quando a tabela diz outra coisa.

### Endereço, armazenamento e segurança

| Variável | Padrão | Descrição | Na aba Sistema |
| -------- | ------ | --------- | -------------- |
| `AV_ADDR` | `127.0.0.1:7317` | Endereço do daemon. A CLI `av` também lê (`--addr`). Na porta 0, o sistema escolhe a porta. Fora de loopback, a checagem de `Host` é desligada (ver [Segurança](../conceitos/seguranca.md)). | sim (endereço) |
| `AV_DB` | `~/.local/share/agent-vision/agent-vision.db` (`dirs::data_dir()/agent-vision/agent-vision.db`) | Caminho do banco SQLite. | sim |
| `AV_TOKEN` | vazio (lê o arquivo `token` ao lado do banco) | Token mestre que a CLI `av` manda ao daemon. Sem a variável, a CLI lê o arquivo `token` da pasta de `AV_DB` (ou da padrão), que o daemon cria na primeira subida com modo `0600`. O daemon não lê a variável: o token dele é sempre o do arquivo (ver [Segurança](../conceitos/seguranca.md#token-da-api)). | não (o token nunca aparece) |
| `AV_ALLOWED_ORIGINS` | vazio | Origens extras aceitas no cabeçalho `Origin`, separadas por vírgula. Somam-se às padrão (Vite dev em `http://localhost:1420` e `http://127.0.0.1:1420`, e as do Tauri). | não |
| `AV_PROJECTS` | pasta `projects` ao lado do banco | Onde nascem os [projetos clonados](../guias/app/projeto.md#clonar-do-git) (`projects_dir` de `GET /api/system`). | sim |
| `AV_CLONE_HOSTS` | vazio | Servidores de onde tokens com escopo e plugins podem clonar, separados por vírgula (ex.: `github.com,git.empresa.com`). O nome tem de ser igual, sem a porta. Vazio: só o app e a `av` clonam (`clone_hosts` de `GET /api/system`). | sim |
| `AV_WORKTREES` | pasta `worktrees` ao lado do banco | Onde ficam as worktrees das tarefas isoladas. | sim |
| `AV_PLUGINS_DIR` | `plugins` ao lado do banco | Pasta dos plugins, uma subpasta por plugin (ver [Plugins](../guias/plugins.md)). | sim |
| `AV_SKILLS_DIR` | `skills` ao lado do banco | Biblioteca de [skills](../guias/conexoes.md#skills), uma subpasta por skill com o `SKILL.md` (`skills_dir` de `GET /api/system`). | sim |
| `AV_LIMITS_DIR` | `limits` ao lado do banco | Onde o statusline do Claude Code deixa os limites de cada conta, em `claude_code/<conta>.json` (ver [Statusline](../guias/statusline.md)). | sim |
| `AV_DIFY_HOOKS_ADDR` | `127.0.0.1:7318` | Endereço do listener dos [gatilhos de entrada do Dify](#listener-dos-gatilhos-do-dify) (`on: dify`), um servidor à parte da API. Só aceita loopback ou IP privado (10/8, 172.16/12, 192.168/16, `::1`, `fc00::/7`), nunca `0.0.0.0` nem a porta da API; fora disso o listener não sobe e a tela Dify mostra o erro. Valor que não é `IP:porta` impede a subida do daemon. | sim (`dify_hooks_addr`) |

### Orquestração, fila e custos

| Variável | Padrão | Descrição | Na aba Sistema |
| -------- | ------ | --------- | -------------- |
| `AV_MAX_DEPTH` | `2` | Níveis de subtarefas abaixo da tarefa do usuário. | sim |
| `AV_MAX_SUBTASKS` | `4` | Subtarefas **rodando** ao mesmo tempo, por árvore (nas tarefas dos terminais, por projeto). As outras esperam na fila. Mínimo 1. | sim |
| `AV_MAX_TREE_TASKS` | `50` | Subtarefas criadas por árvore (nas tarefas dos terminais, por sessão) dentro da janela de `AV_TREE_TASKS_WINDOW_HOURS`. Acima, o `delegate` é recusado até as mais antigas saírem da janela. | sim |
| `AV_TREE_TASKS_WINDOW_HOURS` | `24` | Horas para trás em que uma subtarefa criada conta em `AV_MAX_TREE_TASKS`, pela data de criação. `0` conta todas, desde o começo da árvore ou da sessão. | sim |
| `AV_WORK_RETRIES` | `1` | Repetições automáticas por item do plano e coordenadora. Zero desativa. A espera usa `AV_RETRY_DELAY`. | sim |
| `AV_WORK_CORRECTIONS` | `2` | Rodadas de correção por item e coordenadora. Zero desativa. | sim |
| `AV_WORK_TIMEOUT_SECS` | vazio | Prazo de execução de cada turno de uma subtarefa planejada em segundos (1 a 86400). | sim |
| `AV_WORK_FALLBACK_PRESET` | vazio | UUID do preset alternativo para uma [redistribuição](../guias/app/backlog.md#supervisão-de-execuções). Precisa estar liberado para a coordenadora. | sim |
| `AV_MAX_RUNNING` | vazio (sem limite) | Tarefas do usuário rodando ao mesmo tempo por projeto; as demais esperam na fila em ordem de envio. `0` vale como sem limite. | sim |
| `AV_RETRY_DELAY` | `10` | Segundos de espera antes de uma tentativa automática; a espera é esse valor × o número da tentativa (1×, 2× e 3×) (ver [Ciclo da tarefa](../conceitos/ciclo-da-tarefa.md#tentativa-automática)). | sim |
| `AV_PRUNE_DAYS` | vazio (desligado) | Apaga sozinho, ao subir e depois uma vez por dia, as tarefas do usuário encerradas há mais desses dias, com subtarefas e worktrees; as que aguardam revisão ficam. | sim |
| `AV_RESUME_INTERRUPTED` | vazio (desligado) | `1`, `true`, `yes` ou `on` continua sozinho, ao subir, as tarefas do usuário que um reinício do daemon interrompeu, pela sessão da CLI. | sim |

Os limites da orquestração estão explicados em [Orquestração](../guias/orquestracao.md) e os de
custo em [Custos e limites](../conceitos/custos-e-limites.md).

### Sessão viva do Claude Code

O processo do Claude Code que fica aberto entre os turnos de uma tarefa (ver
[Ciclo da tarefa](../conceitos/ciclo-da-tarefa.md#sessão-viva-do-claude-code) e o
[ADR 0028](../contribuir/decisoes/0028-sessao-viva-do-claude-code.md)).

| Variável | Padrão | Descrição | Na aba Sistema |
| -------- | ------ | --------- | -------------- |
| `AV_LIVE_SESSIONS` | `4` | Processos vivos do Claude Code abertos ao mesmo tempo. Cheio, o processo ocioso mais antigo fecha; com todos ocupados, o turno novo abre um processo só para ele, como no modo por turno. `0` desliga a sessão viva: cada turno abre um processo. | sim |
| `AV_LIVE_IDLE_SECS` | `600` | Segundos sem turno até o processo vivo de uma tarefa fechar; o próximo turno abre outro com `--resume`. Mínimo 1. | sim |
| `AV_LIVE_BACKGROUND_SECS` | `9000` | Segundos que uma tarefa espera, depois do fim do turno da CLI, os comandos que ela deixou em segundo plano. Passado o prazo, o daemon os encerra (`stop_task`), grava isso no log e o turno assenta. Fica acima do limite do próprio Claude Code (2 h por comando): é só a rede de segurança. Mínimo 1. | sim |
| `AV_PERMISSION_TIMEOUT_SECS` | `1800` | Segundos que uma [pergunta do agent](../guias/app/tarefa.md#perguntas-do-agent) espera você responder. Passado o prazo, ela é negada com "sem resposta do usuário" e o modelo segue o turno. O tempo máximo da tarefa não corre enquanto ela espera. Mínimo 1. | sim |
| `AV_BOT_RUNS_PER_HOUR` | `10` | Execuções que um [bot](../guias/app/bots.md#eventos) abre por hora a partir de eventos (PR, tarefa que falhou, work item novo), contadas por bot. Acima disso o disparo não abre nada e fica no histórico do bot (o PR é tentado de novo na volta seguinte). Pedido direto e agendamento não contam. `0` desliga o teto. | sim É também o teto do [trabalho contínuo](../guias/app/backlog.md#trabalho-contínuo) de cada projeto (com `0`, até 60 por hora). |
| `AV_ASSISTANT_ACTIONS_PER_HOUR` | `30` | Mudanças que o [assistente](../guias/app/assistente.md#níveis) executa por hora sem a aprovação do usuário, contadas por conversa. Acima disso a ferramenta recusa com o motivo; o que o usuário aprova não conta. `0`: sem teto. |

### Sessões locais e contas

| Variável | Padrão | Descrição | Na aba Sistema |
| -------- | ------ | --------- | -------------- |
| `AV_CLAUDE_HOMES` | vazio | Pastas das contas do Claude Code, separadas por `:` (`;` no Windows), além da principal (`CLAUDE_CONFIG_DIR` ou `~/.claude`, a que as tarefas usam). Sem a variável, o daemon acha `~/.claude` e `~/.claude-*` que têm a pasta `projects`. | sim |
| `AV_SESSION_SCAN_SECS` | `60` | Intervalo da indexação das sessões locais, em segundos; `0` desliga. | sim |
| `AV_WORK_WATCH_SECS` | `300` | Intervalo da [vigia dos work items](../guias/integracoes/azure-devops.md#vigia-do-board), em segundos: relê o board de cada fonte embutida e avisa o que mudou (o item novo dispara os gatilhos `work_item_added` dos [bots](../guias/app/bots.md#eventos)). Mínimo `60`; `0` desliga. | sim |
| `AV_SESSION_WATCH_SECS` | `3` | Intervalo do laço que relê só as sessões locais mexidas nos últimos 10 min, para a tela da sessão, a lista e o mural acompanharem ao vivo; `0` desliga. | sim |

### Conexões

| Variável | Padrão | Descrição | Na aba Sistema |
| -------- | ------ | --------- | -------------- |
| `AV_CREDENTIAL_TTL_SECS` | `300` | Por quantos segundos o daemon guarda em memória o valor de uma credencial vinda de comando ou do cofre ([Conexões](../guias/conexoes.md#credencial)); um 401/403 do servidor descarta antes. `0` roda o comando (ou lê o cofre) a cada uso (`credential_ttl_secs` de `GET /api/system`). | sim |
| `AV_VAULT_<NOME>` | — | Valor de um segredo do cofre quando o daemon não tem chaveiro do sistema (servidor sem Secret Service, WSL). `<NOME>` é o nome do segredo em maiúsculas, com `/` e `-` trocados por `_` (`loja/dify/api-key` vira `AV_VAULT_LOJA_DIFY_API_KEY`). Com chaveiro, a variável é ignorada; sem chaveiro, definir um segredo pelo app devolve erro e o valor tem de vir daqui. |
| `AV_STDIO_IDLE_SECS` | `600` | Segundos sem uso até o daemon encerrar o processo de uma conexão stdio; o próximo uso abre outro. `0` vale o padrão (`stdio_idle_secs` de `GET /api/system`). | sim |
| `AV_CLAUDE_PLAN_TOOLS` | `1` | Com `0`, o Claude Code fica sem as ferramentas de plano (`TaskCreate`, `TaskUpdate`), que a CLI só oferece por padrão a modelos antigos e de onde sai o [plano à vista](../guias/app/tarefa.md#plano-do-agent). |
| `AV_TOOL_OUTPUT_CHARS` | `16000` | Caracteres guardados de cada saída de ferramenta; o que passa é cortado e a conversa mostra o tamanho original. Valores maiores aumentam o banco. |

### Serviços

| Variável | Padrão | Descrição | Na aba Sistema |
| -------- | ------ | --------- | -------------- |
| `AV_SHELL` | no Linux, `$SHELL` ou `/bin/sh`; no Windows, `pwsh` no PATH, senão `powershell`, senão `%COMSPEC%` | Shell dos terminais soltos e dos comandos dos [serviços](../guias/servicos.md#o-shell-que-roda-o-comando). A sintaxe sai do nome: no Linux sempre POSIX (`-l`, `-lc`); no Windows, `pwsh`/`powershell` são PowerShell, `cmd` é o cmd e qualquer outro (o `bash` do Git) é POSIX. No Windows, um nome sem pasta é procurado no PATH (`shell` e `shell_kind` de `GET /api/system`). | sim |
| `AV_SERVICE_STOP_SECS` | `10` | Segundos entre o `SIGTERM` e o `SIGKILL` ao parar um serviço (`service_stop_secs` de `GET /api/system`). O app desktop espera esse tempo mais 8 s ao fechar o daemon embutido. | sim |
| `AV_SERVICE_HEALTH_SECS` | `5` | Segundos entre consultas à `health_url` de um serviço rodando; mínimo 1 (`0` vale o padrão) (`service_health_secs` de `GET /api/system`). | sim |
| `AV_TASK_SERVICES_MAX` | `8` | Quantos serviços de tarefas (os que rodam na [worktree de uma tarefa](../guias/servicos.md#na-worktree-de-uma-tarefa)) ficam de pé ao mesmo tempo; os do projeto não contam (`task_services_max` de `GET /api/system`). | sim |
| `AV_JDK_DIRS` | vazio | Pastas extras, separadas por `:` (`;` no Windows), onde as sugestões de serviço procuram JDKs; cada uma pode ser um JDK ou uma pasta de JDKs. Somam-se a `/usr/lib/jvm`, `~/.sdkman/candidates/java`, `~/.jdks`, `~/.local/share/*` e afins; no Windows, também às pastas dos instaladores em `%ProgramFiles%` (`Java`, `Eclipse Adoptium`, `Microsoft`, `Zulu`, `Amazon Corretto`, `BellSoft`, `Semeru`) (`jdk_dirs` de `GET /api/system`). | sim |

### Programas externos

| Variável | Padrão | Descrição | Na aba Sistema |
| -------- | ------ | --------- | -------------- |
| `AV_CLAUDE_BIN` | `claude` no PATH | CLI do Claude Code. | sim (CLIs de agents) |
| `AV_CODEX_BIN` | `codex` no PATH | CLI do Codex. | sim (CLIs de agents) |
| `AV_OMP_BIN` | `omp` no PATH | CLI do Oh My Pi. | sim (CLIs de agents) |
| `AV_AGY_BIN` | `agy` no PATH | CLI do Google Antigravity. | sim (CLIs de agents) |
| `AV_GH_BIN` | `gh` no PATH | Integração com o GitHub. | sim (Ferramentas das integrações) |
| `AV_AZ_BIN` | `az` no PATH | Integração com o Azure DevOps. | sim (Ferramentas das integrações) |
| `AV_ARGOCD_BIN` | `argocd` no PATH | Conector do ArgoCD ([ambientes](../guias/app/chamados.md#ambientes)). | não (Configurações → Deploy e ambientes) |
| `AV_AWS_BIN` | `aws` no PATH | Conector da AWS. | não (Configurações → Deploy e ambientes) |
| `AV_POSTMAN_BIN` | `postman` no PATH | Conector do Postman. | não (Configurações → Deploy e ambientes) |
| `AV_GITHUB_STATUS_SECS` | `180` | Validade do cache remoto do estado do GitHub, em segundos (`limits.github_status_secs` de `GET /api/system`). Com `0`, o daemon não guarda o resultado remoto entre consultas; requisições simultâneas ainda podem compartilhar uma consulta em andamento. | sim (**Cache do estado do GitHub (AV_GITHUB_STATUS_SECS)**) |
| `AV_BOT_PR_WATCH_SECS` | `300` | Intervalo da vigia dos [bots](../guias/app/bots.md#eventos), em segundos: lista pelo `gh` os PRs dos projetos de origem e dispara os gatilhos de PR. Mínimo `60`; `0` desliga (`bot_pr_watch_secs` de `GET /api/system`). | sim |
| `AV_TASK_PR_WATCH_SECS` | `120` | Intervalo, em segundos, da vigia dos [pull requests das tarefas](../conceitos/worktrees.md#abrir-um-pull-request): consulta pelo `gh` o estado e os checks de cada tarefa com PR aberto. `0` desliga; o mínimo é 30 (`task_pr_watch_secs` de `GET /api/system`). | sim |
| `AV_SCHEDULES` | ligado | Relógio dos [agendamentos](../guias/app/agendamentos.md): a cada 15 s o daemon abre as execuções com a hora marcada vencida, e na subida roda uma vez as que passaram da hora com ele desligado (só as com **Recuperar**). `0` (ou `false`, `off`, `no`) desliga: os agendamentos continuam cadastrados e o **Rodar agora** continua valendo (`schedules_enabled` de `GET /api/system`). | sim |
| `AV_AI_MEMORY_BIN` | `ai-memory` no PATH | CLI do [ai-memory](../guias/integracoes/ai-memory.md), usada pelo plugin oficial e pela integração nativa no Windows: o daemon a chama (`ai-memory call`) para as tarefas de preset com **Consulta o ai-memory**, para o handoff no fim da tarefa e na sonda de estado. Lida ao subir o daemon (`ai_memory_bin` de `GET /api/system`). | sim |
| `AV_AI_MEMORY_URL` | `http://127.0.0.1:49374` | Endereço do servidor do ai-memory para a sonda de estado (`GET /api/ai-memory/status`), que chama `GET <url>/admin/status` com prazo de 2 s, sem proxy e sem seguir redirecionamento. Só `http://localhost` ou `http://127.0.0.1` (com porta opcional), sem caminho nem parâmetros; URL fora de loopback é recusada. Lida ao subir o daemon. | não |
| `AV_ARTIFICIAL_ANALYSIS_API_KEY` | vazio | Chave da API v2 do Artificial Analysis para benchmarks e preços de modelos (`POST /api/benchmarks/refresh`). Alternativa à chave salva pelo app em `secrets/artificial-analysis.key`; a chave salva tem precedência e o valor nunca aparece em respostas ou logs. | sim (só se há chave configurada e a origem) |
| `AV_BENCHMARKS_TTL_HOURS` | `24` | Validade em horas do cache local de benchmarks do Artificial Analysis antes de ser marcado como desatualizado (`benchmarks.ttl_hours` de `GET /api/system`). O daemon nunca atualiza sozinho em segundo plano; `0` marca sempre como desatualizado. | sim |
| `AV_EDITOR` | `code` | Programa e argumentos do **Abrir no editor** (ex.: `zed`, `code -n`, `idea`). Caminho com espaço: o valor inteiro, se for o arquivo do programa, ou entre aspas (`"C:\Program Files\Microsoft VS Code\bin\code.cmd" -n`). | sim |
| `AV_BWRAP_BIN` | `bwrap` no PATH | Só no Linux: o bubblewrap do [sandbox dos plugins](../conceitos/seguranca.md#sandbox-dos-plugins) e o que a sonda do ai-jail confere. Sem ele, ou se o teste real do sandbox falhar, os plugins ficam bloqueados. O daemon testa uma vez, ao subir; instalar depois pede reiniciar (`bwrap_bin` e `plugin_sandbox` de `GET /api/system`). | sim (e o estado do sandbox também na seção **Plugins**) |
| `AV_AI_JAIL_BIN` | `ai-jail` no PATH ou `~/.local/bin/ai-jail` | Só no Linux: nome ou caminho absoluto do ai-jail opcional (o isolamento das tarefas e dos terminais). A sonda de `GET /api/ai-jail/status` procura primeiro aqui, depois no `PATH` e em `~/.local/bin/ai-jail`; no Windows a rota só responde `unsupported`. Lido ao subir o daemon. | não (o estado e o caminho saem em `GET /api/ai-jail/status`) |

### Passada pelo daemon aos agents

| Variável | Descrição |
| -------- | --------- |
| `AV_MCP_URL` | Não é lida pelo daemon: ele a define no ambiente do Oh My Pi com o endpoint MCP da tarefa, e a extensão de orquestração (`omp_extension.ts`) repassa as chamadas para lá. Ver [MCP](mcp.md). |
| `AV_MCP_DELEGATE` | Não é lida pelo daemon: com `1` no ambiente do Oh My Pi, a extensão registra as ferramentas de orquestração (a tarefa pode delegar); sem ela, só `av_tools` e `av_call` ([Autonomia](autonomia.md)). |

### Passada pelo daemon aos plugins

O processo de um plugin não recebe nenhuma variável do daemon: só `PATH`, `HOME` (a pasta `data` dele),
`TMPDIR` e estas (ver [Plugins: manifesto e protocolo](plugins.md#o-processo)).

| Variável | Descrição |
| -------- | --------- |
| `AV_PLUGIN_ID` | O `id` do plugin. |
| `AV_PLUGIN_API` | A versão do protocolo entre daemon e plugin (`1`). |

### Só de teste

| Variável | Descrição |
| -------- | --------- |
| `AV_REAL_PROJECT` | Usada só num teste do core (`service_profiles/java.rs`) que confere a detecção de serviços num projeto real, só lendo: `AV_REAL_PROJECT=/caminho cargo test -p av-core ...`. Sem ela, o teste não faz nada. |
| `AV_REQUIRE_SANDBOX` | Lida só nos testes do sandbox e do hospedeiro de plugins (`cargo test -p av-daemon sandbox`, `cargo test -p av-daemon plugins`, ver [Desenvolvimento](../contribuir/desenvolvimento.md)). Com `1`, um sandbox indisponível (ou o plugin de exemplo não compilado) faz os testes falharem em vez de pular; o CI usa. |

### Listener dos gatilhos do Dify

Decisão 0056: o Dify em contêiner não alcança o `127.0.0.1:7317` da
API, e a API não se abre para a rede: os gatilhos `on: dify` de um workflow chegam por um servidor separado
(`crates/daemon/src/dify/hooks.rs`), em `AV_DIFY_HOOKS_ADDR`.

- **Desligado por padrão:** só sobe com ao menos um gatilho ligado na tela Dify e cai quando o último é desligado.
- **Uma rota só:** `POST /hooks/v1/<id>`, com `Authorization: Bearer <token do gatilho>` e corpo `application/json`
  (um objeto, até 1 MiB). O resto responde 404; o token mestre não vale ali.
- **Token por gatilho:** gerado ao ligar, guardado no cofre (`dify/hook-<hash>/token`) e mostrado uma vez, ao ligar
  ou trocar. Desligar apaga o token.
- **Recusas:** origem fora de loopback ou rede privada e pedido com `Origin` (navegador) → 403; mais de 30 pedidos
  por hora do mesmo IP ou 300 no total → 429; `Content-Type` que não é JSON → 415; corpo acima de 1 MiB → 413;
  token errado, ausente ou de gatilho desconhecido → 401; evento sem o campo mapeado → 400; workflow sem a
  aprovação do conteúdo atual ou com passo acima do `max_permission` do gatilho → 403.
- **Resposta:** sem `wait`, `202 {run_id, status}`; com `wait`, `200 {run_id, status, error?, output?}` quando a
  execução termina (`output` é a saída do último passo que terminou bem, com o filtro de segredos e até 8000
  caracteres) ou `202` com o estado de agora quando o prazo vence ou ela para numa confirmação. A execução segue.
- **Prazos:** cabeçalhos em 5 s, corpo em 10 s, até 32 conexões ao mesmo tempo e uma requisição por conexão.
- **Do Dify em Docker:** no Windows (Docker Desktop), `http://host.docker.internal:7318/hooks/v1/<id>` alcança o
  listener no loopback. No Linux o contêiner não alcança o loopback: ponha `AV_DIFY_HOOKS_ADDR` no IP da rede do
  Docker (em geral `172.17.0.1:7318`) ou use `extra_hosts: ["host.docker.internal:host-gateway"]` no compose do
  Dify com o listener nesse IP.

Cada disparo fica registrado (gatilho, IP, hora, código e a execução ou o motivo da recusa) e aparece em
`GET /api/dify/triggers` (ver [API REST](api-rest.md#dify)).

## Outras variáveis

| Variável | Padrão | Descrição |
| -------- | ------ | --------- |
| `CODE_INDEX_URL`, `CODE_INDEX_TOKEN` | vazio | Servidor e token do code-index, que vencem o arquivo do `code-index login` (ver [code-index](../guias/integracoes/code-index.md)). |
| `CODE_INDEX_BIN` | `code-index` no PATH | Executável externo do plugin Code Index no modo CLI. |
| `CODE_INDEX_CREDENTIALS` | `$XDG_CONFIG_HOME/code-index/credentials.toml` | O arquivo do `code-index login`. |
| `HOME` (Unix), `USERPROFILE` (Windows) | do sistema | A pasta do usuário (o `~` desta página), de onde saem `~/.claude`, `~/.codex`, `~/.omp/agent`, `~/.gemini` (Antigravity) e `~/.config/gh` (no Windows, o `gh` usa `%APPDATA%\GitHub CLI`). Vazia vale como ausente. No Windows o daemon não lê `HOME` (costuma vir do Git Bash, como `/c/Users/...`): sem `USERPROFILE`, usa a pasta do perfil que o sistema informa, a mesma das CLIs. Regra única em `crates/core/src/paths.rs`. |
| `CLAUDE_CONFIG_DIR` | `~/.claude` | Conta principal do Claude Code, a que as tarefas usam. |
| `CODEX_HOME` | `~/.codex` | Pasta do Codex, de onde o daemon lê as sessões e os limites (só leitura). |
| `VITE_AV_ADDR` (UI) | `127.0.0.1:7317` | Endereço do daemon que a UI usa, lido pelo Vite no `pnpm dev` e no build do frontend. Só para a UI no navegador: a CSP do app desktop libera apenas `127.0.0.1:7317`. |

## O que aparece na aba Sistema

Toda variável `AV_*` do daemon aparece na aba **Sistema**, menos `AV_ALLOWED_ORIGINS`, `AV_AI_JAIL_BIN` (que
sai em `GET /api/ai-jail/status`) (e `AV_MCP_URL`, `AV_MCP_DELEGATE`, `AV_PLUGIN_ID`, `AV_PLUGIN_API`, `AV_REAL_PROJECT` e `AV_REQUIRE_SANDBOX`, que não configuram o daemon). As CLIs de agents aparecem pelo
caminho pedido (o valor de `AV_*_BIN` ou o nome padrão), a origem e o caminho achado (`requested`,
`source`, `env_var` e `path` de `GET /api/agents`); `gh`, `az`, o editor e o ai-memory pelo
`GET /api/system/tools`, com os mesmos campos; e o resto pelos campos de `GET /api/system`. Cada linha diz
se o valor é o padrão ou veio do ambiente pelo `env_set` de `GET /api/system`: só os **nomes** das
variáveis da aba que estão definidas (lista fechada em `PANEL_ENV`, `crates/daemon/src/routes/system.rs`,
sem `AV_TOKEN` nem a chave dos benchmarks), nunca os valores. Uma variável nova do daemon ganha um campo
ali, em `SystemInfo` (`app/src/api.ts`, que o teste `system_info_e_health_batem_com_os_tipos_do_app`
compara com a resposta), uma linha em `SYSTEM_FIELDS` (`app/src/lib/system-fields.ts`, de onde saem o
grupo, a ajuda e a busca), o nome em `PANEL_ENV` e o valor no `SystemPanel` (ver
[Desenvolvimento](../contribuir/desenvolvimento.md#configurações-junto-com-a-funcionalidade)).
