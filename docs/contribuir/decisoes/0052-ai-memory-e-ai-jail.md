# 0052. ai-memory e ai-jail opcionais

- **Estado:** aceita
- **Data:** 2026-12-14

## Contexto

O agent-vision já passa as ferramentas do ai-memory às tarefas, por preset: o daemon chama
`ai-memory call` na pasta da tarefa e a CLI resolve servidor, token e projeto
(`crates/daemon/src/ai_memory.rs`). Falta mostrar se o programa e o servidor estão de pé, deixar a
pessoa ligar os hooks e o MCP nas CLIs, registrar o fim da tarefa na memória e usar o resumo num
workflow. Do ai-jail não há nada: o sandbox de hoje ([0011](0011-plugins-fora-do-processo-e-identidades.md))
é só o dos plugins, que conversa por JSON-RPC, e não serve a uma CLI de agent com uma pasta de projeto.

As duas são ferramentas externas, opcionais e de licença própria (o ai-jail é GPL): a pessoa decide
instalar e usar, e o agent-vision não depende de nenhuma delas. Quatro regras do projeto mandam no
desenho:

- O core não tem rede ([0005](0005-core-sem-rede.md)): toda sonda HTTP fica no daemon.
- O daemon é o dono dos processos ([0001](0001-daemon-dono-dos-processos.md)): a sonda, o handoff e o
  embrulho do ai-jail rodam nele, e encerrar continua sendo pela árvore de processos.
- Linux e Windows são nativos ([0027](0027-linux-e-windows-nativos.md)). O ai-jail precisa do
  bubblewrap e só existe no Linux; no Windows a tela e o preset mostram que está indisponível. O
  ai-memory funciona nos dois.
- As pastas das CLIs são somente leitura ([0008](0008-sessoes-locais-somente-leitura.md)), com exceção
  só a pedido; ligar o ai-memory nelas segue o padrão do `cli_link.rs`
  ([0013](0013-conexoes-e-skills-no-daemon.md)), e quem escreve é a própria CLI do ai-memory. O Claude
  Code pode manter a sessão viva entre turnos ([0028](0028-sessao-viva-do-claude-code.md)): o handoff
  convive com isso, e o ai-jail tem de envolver também o processo vivo e o PTY do terminal.

## Decisão

**O agent-vision sonda e usa as duas ferramentas quando elas existem e quando a pessoa pede, e
continua igual sem nenhuma delas.** O ai-memory segue sendo chamado pela CLI; o ai-jail é um embrulho
de argv em volta da CLI de uma tarefa de preset isolado, só no Linux.

### ai-memory

- **Sonda só em loopback.** O daemon (`ai_memory_status.rs`) procura o binário (`AV_AI_MEMORY_BIN` ou
  `ai-memory` no `PATH`), roda `--version` (prazo de 3 s) e chama `GET <url>/admin/status` (prazo de
  2 s) só em endereço de loopback, sem proxy e sem seguir redirecionamento. A URL padrão é
  `http://127.0.0.1:49374`; outra vai em `AV_AI_MEMORY_URL`, e endereço fora de loopback é recusado.
  Da resposta só entram versão e contagens. O token nunca é lido pelo daemon: a CLI o resolve. O
  estado é `off` (integração desligada nas Configurações), `not_installed`, `server_down`,
  `needs_token` ou `ready`, cada um com o texto do que fazer, em `GET /api/ai-memory/status` (só o
  token mestre).
- **Tela "Memória".** Cartão com o estado e o que fazer, servidor (iniciar e parar o contêiner
  Docker, quando há Docker, adotando o contêiner existente; a criação usa a imagem fixada por digest)
  e checkup; matriz por CLI dizendo se o MCP e os hooks estão ligados; e o interruptor do handoff.
- **Ligar nas CLIs, só a pedido.** A detecção é a simulação de `ai-memory uninstall --only hooks|mcp`
  sem `--apply`; saída em formato desconhecido é "não sei", nunca "desligado". Ligar é um job
  ([0017](0017-operacoes-longas-como-jobs-e-tela-de-atividade.md)): a prévia roda
  `install-hooks --agent <n>` ou `install-mcp --client <n>` (com `--server-url`) sem `--apply`, e a
  mesma chamada com `--apply` só depois da confirmação. Os nomes das CLIs são `claude-code`, `codex`
  e `antigravity-cli`; o Oh My Pi aparece sem suporte. O agent-vision não edita a configuração das
  CLIs à mão: quem grava, preserva o que não é dele e deixa backup é o próprio ai-memory. Criar o
  `.ai-memory.toml` de um projeto é um pedido à parte, com `workspace` e `project` na raiz do arquivo.
- **Handoff no fim da tarefa.** Quando uma tarefa de um projeto assenta (`is_settled`, nos efeitos de
  `Manager::settled` — não a cada turno) e a CLI dela **não** tem os hooks, o daemon chama
  `memory_handoff_begin` pela ponte que já existe, com o projeto da tarefa fixo, e passa só fatos:
  resultado, duração e até 30 arquivos alterados — nunca o prompt nem a saída. A sessão viva
  ([0028](0028-sessao-viva-do-claude-code.md)) não é fechada nem ganha turno por isso. A opção fica em
  `settings` (`ai_memory.handoff`, ligada por padrão). Falha vira aviso no log da tarefa, nunca erro.
- **Resumo no workflow.** `{{ memory.brief }}` é preenchido pelo daemon com `memory_briefing` pela
  mesma ponte, por um provedor que o core recebe; sem ai-memory vira texto vazio com aviso na
  execução, e entra entre `<data>` como conteúdo não confiável.
- **Nada falha sem ai-memory.** A ponte de ferramentas, a sonda, a tela, o handoff e o resumo
  degradam para aviso ou "fora do ar"; a tarefa segue.

### ai-jail

- **Só no Linux; no Windows, indisponível.** A sonda (`ai_jail.rs`) procura o binário
  (`AV_AI_JAIL_BIN`, `PATH` e `~/.local/bin`), lê a versão (mínima 2.4.2) e as opções do `--help`,
  confere o `bwrap` e faz o teste real `ai-jail --no-save-config -- true` (15 s, traduzindo o
  bloqueio do AppArmor). Os estados são `unsupported` (Windows, com a sugestão de usar o WSL),
  `not_installed`, `no_bwrap`, `blocked` e `ready`, em `GET /api/ai-jail/status` (só o token
  mestre). O agent-vision **não embute nem instala** o ai-jail (licença GPL): só detecta e chama o
  binário; o sandbox dos plugins ([0011](0011-plugins-fora-do-processo-e-identidades.md)) continua
  sendo outro.
- **Isolamento por preset, desligado por padrão.** O preset ganha `isolation: ai-jail`, que a tarefa
  copia no envio como os demais campos. Em `#[cfg(unix)]`, `process::spawn_agent` envolve a CLI com
  `ai-jail --no-save-config --private-home --agent-state`, rede só para a API do agente, `--mask` de
  `.env`, `.env.*`, `*.pem` e `*.key`, `--env NOME` só para as variáveis que não parecem segredo, e
  `-- <cli> <args>`. É o perfil único desta versão (`padrao`); só entra opção que o `--help` lista.
  Se falta uma proteção pedida pelo perfil, o embrulho é recusado. O `AV_MCP_TOKEN` da própria
  tarefa é a exceção à regra de não passar nome que parece segredo: ele é gerado para aquela tarefa,
  vive com o processo e só abre `/mcp/{id}` ([0011](0011-plugins-fora-do-processo-e-identidades.md),
  [0028](0028-sessao-viva-do-claude-code.md)); sem ele o MCP da tarefa não funciona. Chaves e tokens
  da pessoa continuam de fora, e a pasta de login de uma CLI só entra pelo caminho específico que o
  `--help` oferece, nunca a pasta pessoal inteira.
- **Falha fechada.** Pedido o isolamento e indisponível — sem o binário, sem `bwrap`, bloqueado,
  faltando opção, no Windows —, a tarefa não começa e diz por quê. Nunca roda sem o isolamento que a
  pessoa pediu. No Windows o campo existe no preset e recusa com "indisponível".
- **Cabe na sessão viva, no terminal e no MCP.** O processo da sessão viva do Claude Code
  ([0028](0028-sessao-viva-do-claude-code.md)) também vai embrulhado, inclusive quando reabre; o
  terminal de uma tarefa isolada abre o PTY já com o `ai-jail` no comando (a árvore entra por
  `Tree::adopt_agent`), e o MCP da tarefa continua alcançando o daemon em `127.0.0.1`. A conferência
  com o ai-jail instalado precede o uso; o que não funcionar sob o embrulho não roda sem isolamento.
- **Interface.** Cartão "Isolamento" nas Configurações com o estado e o que fazer, e o campo "Isolar
  com ai-jail" no formulário do preset, desabilitado com o motivo quando indisponível.

## Alternativas descartadas

- **Usar `ai-memory status` na sonda.** Com o servidor parado ele sai com código 1 e escreve em
  stderr; ler a versão pelo `--version` e o servidor pelo `/admin/status` é mais estável.
- **O daemon ler o token do ai-memory.** Duplicaria as regras da CLI e poria um segredo no daemon e
  no log; a CLI já resolve servidor, token e projeto.
- **Editar as configurações das CLIs à mão.** A CLI do ai-memory já preserva o que não é dela e
  deixa backup; um formato de terceiro lido e escrito pelo daemon quebraria a cada versão.
- **Handoff por HTTP direto ao servidor.** Precisaria do token e de outra chamada de rede; usar a
  ponte `ai-memory call` mantém escopo fixo e nenhuma credencial no daemon.
- **Embutir o ai-jail ou reimplementar o isolamento com `bwrap`.** O ai-jail é GPL, e o sandbox de
  plugins tem outro formato; detectar e chamar o binário instalado é o suficiente.
- **Ligar o ai-jail por padrão, ou seguir sem ele quando falta.** Por padrão, quebraria as tarefas
  de quem não o tem; seguir sem ele daria uma falsa sensação de isolamento.

## Consequências

- Sem ai-memory, nada quebra: as ferramentas continuam vindo pela ponte quando a CLI responde, e as
  funções novas viram aviso ou estado "fora do ar".
- Nenhuma dependência nova: a sonda HTTP usa o cliente que o daemon já tem, e o ai-jail é só argv.
- Variáveis novas (`AV_AI_MEMORY_URL`, `AV_AI_JAIL_BIN`) entram em `docs/referencia/ambiente.md`; as
  rotas de ai-memory e ai-jail são só do token mestre (fora da tabela de escopos) e entram em
  `docs/referencia/api-rest.md`. Os tipos que vão para o app são gerados por ts-rs e o
  `cargo bindings` é rodado junto.
- Ligar hooks ou MCP nas CLIs é a terceira exceção de escrita nas pastas das CLIs
  ([0008](0008-sessoes-locais-somente-leitura.md)), só a pedido, depois de prévia e confirmação, e
  feita pelo ai-memory — nunca pelo agent-vision.
- O handoff só sai quando o trabalho assenta e a CLI não tem hooks; com a sessão viva, um turno que
  termina e a conversa continua não gera handoff. O que sai são fatos da tarefa, sem prompt nem
  saída, e a opção `ai_memory.handoff` desliga isso.
- No Windows o ai-jail fica sempre em `unsupported`; quem pedir um preset isolado recebe a recusa.
  No Linux, preset sem `isolation` não muda em nada.
- Fica para depois: perfis e seletores próprios do ai-jail, instalar o ai-jail, servidor nativo do
  ai-memory (fora Docker) e ligar o ai-memory nas CLIs além das que o programa suporta.
