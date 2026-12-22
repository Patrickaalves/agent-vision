# 0052. Pendências: decisões duráveis pedidas pelos agents

- **Estado:** proposta
- **Data:** 2026-12-14

## Contexto

O agent-vision já tem duas maneiras de um agent esperar o usuário, e as duas acontecem **dentro do turno**:

- **A aprovação** (`Autonomy::Ask`, [0028](0028-sessao-viva-do-claude-code.md)) e **a pergunta do `AskUserQuestion`**
  ([0030](0030-perguntas-plano-e-fila-na-conversa.md)) são um `can_use_tool` aberto na sessão viva do Claude Code:
  a CLI está parada esperando, o pedido só existe no `live::Actor` e some se o processo cair. Só vale para tarefa do
  usuário, sem pai, do Claude Code.
- **A pergunta da subtarefa** ([0026](0026-subtarefa-pergunta-e-avisa-quem-delegou.md)) é o fim do turno com
  "Pergunta:", e quem responde é a tarefa que a delegou, não uma pessoa.

Falta o caso comum de quem trabalha com vários agents: o agent chega a uma **decisão que não é dele** (qual caminho
de uma migração, se mantém ou remove uma API, qual das três opções de desenho) e precisa de uma pessoa, mas **não
deve ficar parado esperando**. Ele pode seguir com o que não depende da resposta, ou terminar. A pessoa responde
quando abrir o app, daqui a horas, e a resposta tem de voltar ao agent mesmo que o processo, a sessão e até o daemon
tenham reiniciado. Isso vale para qualquer CLI (Codex, Oh My Pi, Antigravity também), em tarefa de qualquer nível, e
para o que o próprio daemon quiser pedir a uma pessoa (a confirmação de um workflow, a proposta de uma importação, a
aprovação de um app: [0053](0053-aprovacao-por-conteudo.md), [0054](0054-workflows-nativos.md)).

## Decisão

**A pendência é um registro durável de uma decisão que uma pessoa precisa tomar**, criado por um agent (ou pelo
daemon), respondido só pelo usuário, e cuja resposta **volta à tarefa que perguntou**. Ela não substitui nada que
existe: é o terceiro caminho, **fora do turno**.

| | Aprovação e `AskUserQuestion` (0028, 0030) | Pergunta da subtarefa (0026) | Pendência (esta ADR) |
| --- | --- | --- | --- |
| Quando | no meio do turno, a CLI parada | no fim do turno | a qualquer momento; o agent segue ou termina |
| Quem responde | o usuário | a tarefa que delegou | o usuário |
| Dura | até o processo cair | até o `send` do pai | até a resposta, o cancelamento ou o prazo; sobrevive ao daemon |
| CLIs | só Claude Code, sessão viva | as três com MCP | todas que alcançam o MCP do daemon |

### Modelo

1. **Tabela `pending`** em `store/pending.rs`, com o registro em JSON na coluna `data`
   ([0002](0002-sqlite-com-json-na-coluna-data.md)) e só as colunas que o banco precisa filtrar ou proteger:
   `project_id`, `state`, `dedupe_key`, `group_key`, `task_id`, `seq`. `CREATE TABLE IF NOT EXISTS` no `init()`
   do submódulo: o banco que já existe continua abrindo. `seq` é o número que a pessoa vê ("#12"), crescente por projeto.
2. **Conteúdo:** `kind` (`question` ou `design`), `title` (até 120 caracteres), `context` (até 4000), `options`
   (até 8, letras A a H, cada uma com `label`, `detail` e `recommended`), `recommendation_reason`, `allow_other`
   (resposta em texto livre), `attachments` (imagem PNG, copiada para a pasta de dados e conferida pelos bytes, nunca
   referenciada pelo caminho original) e `due_at`.
3. **Ligações:** `dedupe_key`, `replaces` (a rodada anterior) e `group` (`key`, `title`, `order`).
4. **Estado:** `open`, `answered`, `cancelled` ou `expired`. `expired` (o `due_at` passou) **continua respondível**:
   o prazo avisa que a pergunta envelheceu, não a apaga. Só `answered` e `cancelled` fecham.
5. **Resposta:** `answer` (`form`: `option` ou `other`; `option`; `text`; `by`; `at`),
   `followed_recommendation` (**calculado pelo daemon** comparando a opção com a recomendada, nunca declarado
   pelo agent) e `answer_history`. A pessoa **corrige** a resposta por pouco tempo (2 minutos) e a correção também é
   entregue; passado o prazo, vale a última e a anterior fica no histórico.
6. **Eventos** `pending_created`, `pending_answered` e `pending_cancelled` no barramento. O WebSocket só atualiza o
   cache do app ([0009](0009-websocket-so-atualiza-o-cache.md)): o estado vem sempre da API.

### Deduplicação por chave

O agent pode mandar `dedupe_key` (a mesma dúvida, o mesmo arquivo). Um **índice único parcial** em
`(project_id, dedupe_key)`, só para `open` e `expired` (e só com a chave preenchida), faz o segundo
`pending_create` com a mesma chave **devolver a pendência que já existe** em vez de criar outra. Quem repete o pedido
a cada turno não enche a fila, e a duplicata vira resposta, não erro. Depois que a pendência fecha, a chave volta a
ficar livre: perguntar de novo é uma pergunta nova. A conferência é na mesma transação que grava, não numa leitura
antes (duas tarefas do mesmo projeto podem pedir juntas).

### Grupo em série

`group` junta pendências de uma mesma tarefa maior ("Migração do banco": pergunta 3 de 8). A chave e o título do
grupo são do projeto: **o título da primeira pendência prevalece**, e uma divergência depois vira aviso, não troca.
`order` ordena a série. `replaces` aponta a rodada anterior, **que precisa estar fechada** (respondida ou cancelada)
e ser do mesmo projeto; a nova ocupa o mesmo lugar da série e herda grupo e ordem quando o agent não os informa.
Rodada ligada a uma pendência ainda aberta, de outro projeto ou inexistente **é criada sem a ligação, com aviso**.
A série inteira se lê por `GET /api/pending/series/{key}`.

### O daemon corta e avisa, não recusa

O texto passa do limite, a pergunta não traz recomendação, o motivo vem longo: **o daemon corta e devolve `warnings`**
na mesma resposta, e a pendência existe. O agent quase sempre está no meio de uma tarefa, e recusar por estilo o faria
tentar de novo ou desistir. **Recusa** só o que não dá para consertar sozinho: pedido inválido (kind desconhecido,
opção que não existe, anexo que não é PNG), pedido acima do teto de tamanho, e os dois limites de abuso:

- **abertas por tarefa**, com os números das abertas na mensagem de erro, para o agent cancelar alguma ou esperar;
- **criações por hora** por projeto, com a hora em que volta a valer.

Os dois tetos são configuráveis; os valores e os nomes das variáveis `AV_*` ficam para a implementação, que os
documenta em `docs/referencia/ambiente.md`.

### Ferramentas MCP: nenhuma responde

Cinco ferramentas na tabela `TOOLS` (`orchestration.rs`, a fonte única do schema do MCP e da extensão do Oh My Pi),
com nomes em inglês como as demais: `pending_create`, `pending_recommend` (acrescenta ou troca a recomendação e o
motivo de uma pendência aberta **da própria tarefa**), `pending_status`, `pending_wait` e `pending_cancel`.

- **`pending_wait` é curta, no máximo 50 s**, e devolve a pendência com o estado que tiver, respondida ou não. O
  Claude Code corta a chamada de ferramenta sem `timeout` no servidor ([0026](0026-subtarefa-pergunta-e-avisa-quem-delegou.md)),
  e a espera longa nunca foi o caminho: o normal é terminar o turno e **receber a resposta como mensagem**.
- **Nenhuma ferramenta responde, corrige, cancela a pendência de outra tarefa nem segue a recomendação.** Decisão
  humana é rota do token mestre, e o token da tarefa e o MCP nunca decidem
  ([0020](0020-delegacao-pelas-sessoes-do-terminal.md)). O `pending_cancel` só retira a pendência que a própria tarefa
  abriu (o agent desistiu de perguntar); responder por ela seria o agent se aprovando.
- O texto de cada ferramenta e a skill embutida dizem para **perguntar uma vez, recomendar com motivo e seguir** com o
  que não depende da resposta, em vez de esperar.

### A identidade é a tarefa

Cada pendência guarda o `task_id` de quem a abriu, **provado pelo token da tarefa** que o MCP já usa
([0007](0007-orquestracao-por-mcp-e-nao-acp.md), [0020](0020-delegacao-pelas-sessoes-do-terminal.md)), e não por um
nome que o agent declara. Daí saem, sem campo extra: o projeto (o da raiz da tarefa, como nas demais ferramentas), a
posse (`pending_recommend`, `pending_status` e `pending_cancel` só alcançam as da própria tarefa), o limite por tarefa
e **o destino da resposta**. A pendência criada pelo daemon (um workflow, uma importação) tem `task_id` vazio e uma
origem registrada, e não recebe mensagem: quem a abriu reage ao evento.

### A resposta volta à tarefa como mensagem

Quando a pessoa responde (ou corrige), o daemon **entrega a resposta à tarefa que perguntou, como uma mensagem, e
abre um turno**, pelo mesmo caminho das entregas de subtarefa ([0022](0022-entrega-de-subtarefas.md)): a linha de
entrega nasce na transação que grava a resposta, o texto leva o id dela, a entrega é **ao menos uma vez** (`delivered`
só com o primeiro evento da CLI), e o que não dá para entregar fica **retido, com o motivo**, e volta a pedido do
usuário. O texto diz o título, a opção escolhida com o rótulo (ou o texto livre), se seguiu a recomendação e o `seq`
da pendência.

- **Tarefa viva ou em curso:** a mensagem entra pela fila da tarefa e respeita a regra da sessão viva (nunca duas
  mensagens sem um `result` entre elas, [0028](0028-sessao-viva-do-claude-code.md)); não há caminho paralelo ao
  `Manager`.
- **Tarefa parada, até a concluída:** a resposta a **retoma**, como um `send` do usuário, com o custo de um turno.
  É o que o usuário espera: ele respondeu, o agent continua.
- **Tarefa que já não pode receber** (apagada, worktree descartada, mesclada): a resposta fica gravada e a entrega
  retida com o motivo. Nada some em silêncio.
- **Pergunta e resposta ficam na conversa:** a mensagem é do usuário, com a marca da pendência, e aparece na
  comunicação da árvore como as demais.
- **Opcional, `WaitReason::Decision`:** o agent que prefere esperar encerra o turno dizendo que aguarda; a tarefa
  com pendência aberta fica `waiting` com esse motivo (como `Permission` na [0028](0028-sessao-viva-do-claude-code.md)),
  e o `timeout_secs` não corre. Quando a pendência fecha, o motivo some. Não é preciso para a entrega: sem ele, a
  resposta chega do mesmo jeito. Fica para o passo do app, depois da entrega, se a leitura da fila pedir.

### Só o token mestre responde

`POST /api/pending/{id}/answer`, `/correct`, `/cancel` e `POST /api/pending/follow-recommendations` ficam **fora do
escopo de qualquer token que não seja o mestre**: não há escopo `pending:write` para dar a um plugin, a uma automação ou
a uma tarefa (a decisão de cada rota entra em `scopes.rs`, como as demais). As rotas de leitura (`GET /api/pending`,
`/count`, `/{id}`, `/series/{key}`) seguem as regras de leitura do projeto. O `by` da resposta é o que o daemon sabe
(o app, a CLI com o token mestre), não texto do corpo.

- **A recomendação não responde sozinha.** "Seguir todas as recomendações" é um botão do usuário, que responde cada
  pendência aberta que tem recomendação com a opção recomendada, uma a uma, **na lista que ele estava vendo**, e
  grava `followed_recommendation`. Nenhum prazo, agent ou automação aplica a recomendação por conta própria.
- **O prazo não responde.** `due_at` só muda o estado para `expired`.
- **O teto é de acidente, não de isolamento** (a mesma ressalva da [0020](0020-delegacao-pelas-sessoes-do-terminal.md)):
  uma CLI com shell, rodando como o usuário, lê o token mestre e pode chamar a rota. O que a ADR garante é que
  **nenhuma ferramenta nem token da tarefa** responde, e que o texto da pendência (conteúdo de modelo) é mostrado como
  texto: o app o renderiza sem HTML e sem imagem de fora, e uma pendência com `attachments` só mostra a cópia que o daemon guardou.

### Texto de modelo e segredo

Título, contexto, opções e motivo passam por `journal::redact` antes de gravar, porque o agent pode citar uma chave
que viu num arquivo; o que vai ao sistema (notificação) é só o título. Anexo é só PNG, conferido pelos bytes, com
teto de contagem e de bytes. O arquivo que o agent aponta só é lido de dentro das pastas do projeto, sem seguir
links (`nofollow.rs`), e o caminho dele não volta na resposta da API.

## Alternativas descartadas

- **Estender `AskUserQuestion` e `Autonomy::Ask` para durarem.** O pedido vive no `live::Actor` porque a CLI está
  parada nele; torná-lo durável exigiria soltar a CLI e religar a chamada depois, que o protocolo não tem. E só existe
  no Claude Code.
- **Usar a pergunta da subtarefa (0026) para a pessoa.** Ela responde a quem delegou, e uma tarefa do usuário não
  tem pai; teria de virar uma regra nova sobre "Pergunta:" sem estado, prazo nem lista.
- **Ferramenta MCP `pending_answer` para o agent coordenador responder.** É o agent se aprovando; contraria a regra
  de que decisão humana não passa pelo MCP.
- **Uma ferramenta que segura a chamada até a resposta (long-poll).** Funciona, mas prende o processo por horas, gasta
  o cache do modelo esperando e se perde com a queda do daemon. A entrega como mensagem não pede nada disso.
- **Identidade declarada pelo agent (um nome no pedido).** Qualquer tarefa poderia falar pela outra e o limite por
  tarefa não valeria nada.
- **Recusar o pedido por texto longo ou sem recomendação.** O agent repete ou desiste; cortar e avisar entrega o que
  importa.
- **Dedupe por título.** Duas perguntas parecidas e diferentes seriam fundidas; a chave é do agent, que sabe o que é a
  mesma dúvida.

## Consequências

- Uma resposta custa um turno da tarefa que perguntou, e abre uma tarefa parada. Em troca, nenhuma espera fica
  segurando processo.
- **Tabela e eventos novos**, e quatro rotas de escrita só do token mestre; o plugin e a tarefa continuam sem
  `pending:write`.
- As tarefas das CLIs sem MCP do daemon (a do Oh My Pi roda sem extensões, a só leitura do Claude Code não liga o MCP
  por conta disso) **não têm as ferramentas**; a pergunta delas continua sendo o fim do turno (0026).
- O `WaitReason::Decision` entra depois da entrega, se pedido: o campo é opcional e o app antigo ignora o motivo que
  não conhece como ignora os outros.
- Quem ler este desenho pelo código encontra três coisas parecidas (aprovação, pergunta ao vivo, pendência); a tabela
  do começo é a regra de qual usar, e a skill embutida a repete para o agent.
- Os ganchos futuros (passo `confirm` dos workflows, proposta de importação, aprovação de app) abrem pendência em vez
  de inventar fila própria, e reagem ao evento `pending_answered`, não à mensagem.
