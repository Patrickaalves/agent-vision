# Referência dos workflows

Todos os campos que o agent-vision aceita no YAML de um workflow, com tipos, padrões, limites e o que ainda não é
suportado. Para entender o uso, onde ficam os arquivos, a aprovação, a confirmação humana e o MCP, veja
[Workflows](../guias/workflows.md). As ferramentas MCP estão em [Ferramentas MCP](mcp.md#list_workflows).

O formato é um subconjunto do schema v3 de workflows (aceita `version: 2` ou `3`). **Nada é ignorado em silêncio:**
campo desconhecido é erro com a sugestão do nome mais parecido; campo do formato maior que ainda não roda aqui é
erro «ainda não suportado» com o nome do campo; campo de outro tipo de passo é erro dizendo de qual passo ele é.
Cada problema sai com código estável, gravidade, mensagem, como consertar, caminho do campo e linha/coluna (veja
[Problemas e códigos](#problemas-e-códigos)).

Tipos usados nas tabelas:

- **texto**, **inteiro**, **número**, **booleano**, **lista**, **mapa** — os tipos YAML comuns. Onde se espera
  texto, um número ou booleano sem aspas é recusado (`text_needs_quotes`): escreva `"1.0"`, `"true"`.
- **duração** — texto com unidade: `90s`, `30m`, `2h`, `1d`, `1h30m`. Só números inteiros; zero ou número sem
  unidade é `invalid_duration`.
- **id** — minúsculas, dígitos e `_`, começando por letra minúscula, até 40 caracteres.
- **nome** — minúsculas, dígitos e hífen, começando por letra ou dígito, até 64 caracteres.
- **referência** — `{{ ... }}` com a sintaxe de [Interpolação](#interpolação).

## Campos do topo

| Campo | Tipo | Obrigatório | Padrão | Descrição |
| --- | --- | --- | --- | --- |
| `version` | inteiro (`2` ou `3`) | sim | — | Versão do formato. Outro valor dá `unsupported_version`. |
| `name` | texto | sim | — | Nome do workflow. Precisa ser igual ao nome do arquivo sem a extensão; um nome inválido dá `invalid_name` e a diferença, `name_mismatch`. |
| `title` | texto | não | o `name` | Título mostrado no app e no resumo da aprovação. |
| `description` | texto | não | — | Descrição curta mostrada na biblioteca. |
| `requires` | lista de mapas | não | vazio | Programas de que o workflow precisa na máquina, até 16: `program` (só o nome), `why`, `docs` (`https://`) e `install` por sistema (`all`, `linux`, `windows`, `macos`). Só conferidos e mostrados; ver [Pré-requisitos](../guias/pre-requisitos.md). |
| `inputs` | lista de mapas | não | vazio | Campos do formulário de execução; até 50. |
| `limits` | mapa | não | — | Limites da execução; veja [Limites](#limites). |
| `steps` | lista de mapas | sim | — | Passos, na ordem do arquivo; de 1 a 50. |

Campos do topo ainda não suportados: `account`, `tipo`, `on`, `workspaces`, `roles`, `mcp_servers`.

### Entradas (`inputs`)

Cada item da lista `inputs`:

| Campo | Tipo | Obrigatório | Padrão | Descrição |
| --- | --- | --- | --- | --- |
| `id` | id | sim | — | Identificador usado em `{{ inputs.<id> }}`; único entre as entradas. |
| `prompt` | texto | não | o `id` no formulário | Rótulo ou pergunta mostrada no formulário. |
| `type` | texto: `string`, `text`, `path`, `choice` ou `bool` | não | `string` | Tipo do campo. `number` ainda não é suportado. |
| `required` | booleano | não | `false` | Obrigatória: a execução recusa sem valor. Com `default`, gera o aviso `required_with_default`. |
| `default` | texto (ou booleano, que vira `"true"`/`"false"`) | não | — | Valor padrão. Em `choice`, precisa ser uma das opções; em `bool`, `true` ou `false`. |
| `choices` | lista de textos | não | vazio | Opções de `choice`. `choice` sem `choices` é `choice_without_choices`; `choices` em outro tipo gera o aviso `choices_unused`. |

Campo ainda não suportado nas entradas: `secret`.

### Limites (`limits`)

| Campo | Tipo | Obrigatório | Padrão | Descrição |
| --- | --- | --- | --- | --- |
| `max_duration` | duração | não | sem prazo | Prazo da execução inteira. O tempo esperando uma pessoa (`confirm`) não conta. Passar do prazo falha a execução. |
| `max_parallel` | inteiro de 1 a 4 | não | `2` | Quantos passos `agent` abrem ao mesmo tempo (também limita os itens de um `for_each`). Só tem efeito com `needs`; sem nenhum `needs`, gera a dica `parallel_without_needs`. |

Campos ainda não suportados em `limits`: `max_credits`, `stop_at_quota`, `inline_prompt_bytes`, `max_cost_usd`,
`on_unknown_cost`.

## Passos

O tipo do passo é o `type` escrito (`agent`, `confirm`, `reduce`, `dify`, `http` ou `command`) ou, sem ele, o que os
campos dizem: passo de `agent` se houver `agent`, `preset` ou `prompt`; `confirm` se houver `message`; `reduce` se
houver `op`; `dify` se houver `app`; `http` se houver `url`; `command` se houver `run`. Sem nenhum desses, dá
`step_without_kind`. O passo `dify` está em [Dify](../guias/integracoes/dify.md#usar-um-app-num-workflow). Tipo do
formato maior ainda não suportado: `mcp-tool` (`unsupported_value`).

### Campos comuns a todo passo

| Campo | Tipo | Obrigatório | Padrão | Descrição |
| --- | --- | --- | --- | --- |
| `id` | id | sim | — | Identificador do passo, único no workflow, usado em `needs` e nas referências `{{ steps.<id>... }}`. |
| `name` | texto | não | o `id` | Nome mostrado no app, no resumo da aprovação, no título da tarefa e na confirmação. |
| `type` | texto: `agent`, `confirm`, `reduce`, `http` ou `command` | não | inferido | Tipo do passo. |
| `needs` | lista de textos | não | — | Ids dos passos de que este depende. **Sem `needs` em nenhum passo**, cada passo depende do anterior, na ordem do arquivo. **Com `needs` em algum**, o workflow é um grafo e o passo sem `needs` não depende de ninguém. Passo inexistente (`unknown_need`), o próprio passo (`self_need`) e ciclo (`cycle`) são erro; repetido gera o aviso `duplicate_need`. |
| `when` | texto (condição) | não | — | Avaliada quando o passo fica pronto; falsa, o passo fica `skipped`. Só pode citar passos anteriores no grafo (`step_not_before`); `item` e `item_index` só valem com `for_each`. Veja [Condições](#condições). |
| `retry` | mapa | não | — | Só em passo `agent` (`retry_not_agent`). Veja [`retry`](#retry). |
| `on_error` | texto: `fail`, `continue` ou `default` | não | `fail` | O que a execução faz quando o passo falha. Veja [`on_error` e `defaults`](#on_error-e-defaults). |
| `defaults` | mapa de nome para valor JSON | não | — | Saídas fixas de `on_error: default`. Com `outputs` declaradas, cada chave precisa ser uma delas (`default_unknown`); sem `on_error: default`, gera o aviso `defaults_unused`. |
| `outputs` | mapa de nome para mapa | não | vazio | Saídas tipadas, até 32; não vale em `confirm`. Veja [`outputs`](#outputs). |
| `for_each` | texto (uma referência) | não | — | Só em passo `agent` (`for_each_invalid`); exige `max_items`. Veja [`for_each`](#for_each). |
| `max_items` | inteiro de 1 a 200 | sim com `for_each` | — | Teto de itens do laço; lista maior falha antes de abrir qualquer tarefa. Sem `for_each`, é erro (`só vale com for_each`). |
| `parallel` | inteiro de 1 a 4 | não, com `for_each` | `1` | Itens do laço ao mesmo tempo (limitado também por `limits.max_parallel`). Sem `for_each`, é erro. |
| `on_item_error` | texto: `fail`, `continue` ou `drop` | não, com `for_each` | `fail` | O que o laço faz com o item que falha. Sem `for_each`, é erro. |

Campos de um tipo de passo usados em outro dão `wrong_step_field`, dizendo de qual passo são:
`agent`/`preset`/`model`/`effort`/`skills`/`prompt`/`output` são do passo `agent` (`permission` e `timeout` valem também em
`http` e `command`, e `worktree` também em `command`); `message`/`reviews`/`on_reject` são do `confirm`;
`op`/`from`/`separator`/`path`/`template`/`where` são do `reduce`; `method`/`url`/`headers`/`body`/`max_response`/
`expect`/`allow_private` são do `http`; `run`/`env`/`max_output` são do `command`; `effects` é dos dois;
`app`/`app_version`/`inputs` são do `dify`.

### Passo `agent`

| Campo | Tipo | Obrigatório | Padrão | Descrição |
| --- | --- | --- | --- | --- |
| `level` | texto: `light`, `standard`, `strong` ou uma referência que dê um deles, como `{{ item.level }}` | não | — | O [nível de modelo](../guias/niveis-de-modelo.md) do passo: diz CLI, modelo e esforço no lugar de `agent` e `model`, que não podem vir junto (`level_with_agent`). `effort` ainda sobrescreve. Com `preset`, dele ficam as instruções, a autonomia e o isolamento. Um valor que não é nível dá `invalid_level`, ou falha o passo quando vem de uma referência. |
| `agent` | texto: `claude`, `claude_code`, `codex`, `antigravity`, `agy` ou `omp` | não | a CLI do `level` ou do `preset` | A CLI do passo. Sem `level` nem `preset`, é obrigatório (`missing_agent`). `claude_code` e `agy` são apelidos; `opencode` e `kiro` dão `unsupported_agent`. |
| `preset` | texto | não | — | Nome de um preset: traz agent, modelo, esforço e instruções. `agent`, `model` e `effort` do passo sobrescrevem os do preset. |
| `model` | texto | não | o do preset ou o padrão da CLI | Modelo. |
| `effort` | texto | não | o do preset | Esforço de raciocínio. Até 32 caracteres entre letras, dígitos, `-` e `_` (como `low`, `medium`, `high`); fora disso, `invalid_effort`. |
| `skills` | lista de textos | não | — | Skills da [biblioteca](../guias/conexoes.md#skills) que o agent carrega antes de começar, além das que a tarefa já teria. Uma que falta recusa a execução antes do primeiro passo. |
| `permission` | texto: `read-only`, `edit`, `ask` ou `unattended` | não | `read-only` | Teto de autonomia do passo. A tarefa recebe a autonomia do preset (com `ask` trocado por `edit`) limitada a esse teto; sem preset, a autonomia é a do teto. `unattended` vale como `full`. `ask` (só Claude Code, com a sessão viva) pergunta antes do que `edit` não cobre, como Bash fora da lista e MCP pessoal: o pedido aparece no cartão da execução e na tarefa do passo, e todo pedido tem fim (resposta, prazo, cancelamento ou queda, que contam como negado). Numa execução de gatilho, agenda ou bot, sem ninguém para responder, `ask` vira `edit`. Sem a sessão viva, o passo falha com o motivo. |
| `prompt` | texto | sim | — | O pedido, com referências `{{ ... }}`. Num passo refeito a pedido da pessoa, o comentário dela entra no fim como dado. |
| `timeout` | duração | não | sem prazo do passo | Tempo máximo da tarefa do passo; limitado a 24 h. |
| `worktree` | booleano | não | `false` | Roda o passo numa worktree própria (`isolated`). |
| `output` | mapa | não | — | Formato da saída; veja abaixo. |

`output`:

| Campo | Tipo | Obrigatório | Padrão | Descrição |
| --- | --- | --- | --- | --- |
| `format` | texto: `text` ou `json` | não | `text` | Com `json`, a CLI recebe a instrução de responder só com JSON válido; o daemon extrai o JSON da resposta (a resposta inteira, o último bloco cercado por crases que seja JSON, ou do primeiro `{`/`[` ao último `}`/`]`) e falha o passo se não houver JSON. |
| `schema` | mapa (JSON Schema) | não | — | Confere a saída `json`; com `format: text` gera o aviso `schema_without_json`. Só um subconjunto é conferido: `type`, `enum`, `const`, `properties`, `required`, `additionalProperties` (falso ou schema), `items`, `minItems`, `maxItems`, `minLength`, `maxLength`, `minimum` e `maximum`; outras palavras são ignoradas, `$ref` não é seguido e a conferência para em 32 níveis. |
| `max_chars` | inteiro maior que zero | não | sem teto | Corta a saída em texto guardada para este número de caracteres. O JSON é lido da resposta inteira. |

Campos ainda não suportados em `output`: `file`, `on_exists`, `pattern`, `trim_preamble`.

### Passo `confirm`

| Campo | Tipo | Obrigatório | Padrão | Descrição |
| --- | --- | --- | --- | --- |
| `message` | texto | sim | — | A pergunta à pessoa, com referências `{{ ... }}`. |
| `reviews` | texto (id de passo) | não | — | Um passo `agent` anterior no grafo cuja saída é mostrada à pessoa, como dado entre `<data>` e `</data>` (até cerca de 3.000 caracteres no contexto da pendência). Precisa ser dependência deste passo (`unknown_reviews`). |
| `on_reject` | texto: `fail` | não | `fail` | O que acontece quando a pessoa rejeita: a execução falha e o que resta é cancelado. `escalate` ainda não é suportado. |

O passo `confirm` **não tem saída**: citá-lo numa referência dá `no_output`, e declarar `outputs` nele é
`output_invalid`. `timeout` nele é campo ainda não suportado; `retry` e `for_each` dão `retry_not_agent` e
`for_each_invalid`. O comportamento das opções está em
[Confirmação humana](../guias/workflows.md#confirmação-humana).

### Passo `reduce`

Roda na hora do avanço, sem tarefa, e junta valores de referências `from`.

| Campo | Tipo | Obrigatório | Padrão | Descrição |
| --- | --- | --- | --- | --- |
| `op` | texto: `concat`, `merge`, `collect`, `count`, `pick`, `template` ou `filter` | sim | — | Operação do redutor; veja a tabela de operações. |
| `from` | texto ou lista de textos | sim, exceto em `template` | — | Uma referência por item, sozinha e sem filtro (`{{ steps.x.outputs.y }}`). Uma única referência que devolve uma lista vale pelos itens dela. |
| `separator` | texto | não | quebra de linha | Separador do `concat`; em outra operação gera o aviso `output_hint`. |
| `path` | texto (caminho com pontos) | sim em `pick` | — | Caminho percorrido em cada item (chave em objeto, índice em lista). Caminho ausente vira `null`. |
| `template` | texto | sim em `template` | — | Texto com referências `{{ ... }}`. |
| `where` | texto (condição) | sim em `filter` | — | Condição avaliada em cada item, que fica disponível em `item`; mantém os itens em que ela dá verdadeiro. |

| `op` | Resultado |
| --- | --- |
| `concat` | Texto com os itens (texto como está; o resto em JSON compacto) unidos por `separator`. |
| `merge` | Objetos mesclados em ordem, o último vence; item que não é objeto falha o passo. |
| `collect` | Lista JSON dos itens. |
| `count` | Número de itens. |
| `pick` | Valor no `path` de cada item, ou `null` se faltar. Com uma única referência em `from` e um só valor, devolve o valor; senão, a lista. |
| `template` | Texto de `template` interpolado (não precisa de `from`). |
| `filter` | Lista dos itens em que `where` é verdadeira. |

O resultado fica em `outputs.result`; `outputs` declaradas também podem ler o resultado. `on_error` vale para o
`reduce`; `retry` é recusado (`retry_not_agent`). Falta de `from`, `path`, `template` ou `where` que a operação pede
dá `reduce_invalid`.

### Passo `http`

Uma chamada HTTP feita pelo daemon, sem tarefa e sem modelo. Ocupa vaga do `limits.max_parallel` enquanto roda.

| Campo | Tipo | Obrigatório | Padrão | Descrição |
| --- | --- | --- | --- | --- |
| `url` | texto | sim | — | `https://` (ou `http://`, só com `allow_private: true`) e o host **escritos por extenso**: o host não aceita referência e precisa estar em `effects.network`. Caminho e query aceitam referências, que entram cruas (sem `<data>`). Usuário na URL não é aceito. |
| `method` | texto: `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE` ou `OPTIONS` | não | `GET` | Maiúsculas ou minúsculas. |
| `headers` | mapa de nome para texto | não | — | Cabeçalhos do pedido. O valor aceita referências e `{{ secrets.<nome> }}`. `Host`, `Content-Length`, `Transfer-Encoding`, `Connection` e `Upgrade` são do daemon (`call_invalid`). |
| `body` | texto, ou mapa/lista | não | — | Texto vai como está. Mapa ou lista vai como JSON (com `content-type: application/json`, se `headers` não disser outro): cada texto dentro dele é montado, e o texto que é só uma referência sem filtro vira o próprio valor (lista, objeto, número). Não aceita segredo. |
| `timeout` | duração | não | `30s` | Prazo da chamada inteira, com os redirecionamentos; até 10 minutos (`call_limit`). |
| `max_response` | tamanho (`512KiB`, `4MiB` ou bytes) | não | `4MiB` | Teto do corpo da resposta, até 16 MiB (`call_limit`). Acima dele o passo falha. |
| `expect` | lista de inteiros de 100 a 599 | não | qualquer 2xx | Status aceitos; outro status falha o passo, com o começo do corpo na mensagem. |
| `allow_private` | booleano | não | `false` | Aceita endereço privado e de loopback (e `http://` sem TLS, que só vale para eles). Sem ele, todos os endereços do host precisam ser públicos. |
| `permission` | texto: `read-only`, `edit` ou `unattended` | não | `read-only` | Teto do passo. Com escrita em `effects`, precisa ser `edit` ou maior (`write_needs_edit`); não dá acesso a arquivos. |
| `effects` | mapa | sim | — | O que o passo toca; veja [`effects`](#effects). |

O daemon resolve o nome e conecta exatamente aos endereços conferidos, sem proxy. Redirecionamento só para o mesmo
esquema, host e porta (até 5; `303`, e `301`/`302` depois de um `POST`, viram `GET` sem corpo); para outro host, o
passo falha. As saídas fixas são `status` (número), `headers` (objeto, nomes em minúsculas) e `body` (o JSON da
resposta, ou o texto); `{{ steps.<id>.output }}` é o corpo em texto.

### Passo `command`

Um programa aberto pelo daemon, com argv literal e **sem shell**, sem tarefa e sem modelo. Ocupa vaga do
`limits.max_parallel` enquanto roda.

| Campo | Tipo | Obrigatório | Padrão | Descrição |
| --- | --- | --- | --- | --- |
| `run` | lista de textos | sim | — | O programa (o primeiro item, literal, sem referência; no Windows, procurado com o `PATHEXT`; caminho relativo vale a partir da pasta do passo) e os argumentos, que aceitam referências e chegam como estão. Argumento com texto de outro passo ou do git gera o aviso `arg_from_step`. |
| `env` | mapa de nome para texto | não | — | Variáveis acrescentadas ao processo. O valor aceita referências e `{{ secrets.<nome> }}`. Nome com letras, dígitos e `_`, sem começar por dígito. |
| `worktree` | texto (id de passo) | não | a pasta do projeto | Roda na worktree de um passo `agent` anterior com `worktree: true`, que precisa estar aberta. |
| `timeout` | duração | não | `5m` | Prazo do programa, até 30 minutos (`call_limit`). Passou, a árvore de processos é encerrada e o passo falha. |
| `max_output` | tamanho | não | `1MiB` | Teto de stdout e de stderr, cada um, até 16 MiB (`call_limit`). O que passa é descartado, com o aviso `[saída cortada em N bytes]`. |
| `permission` | texto: `read-only`, `edit` ou `unattended` | não | `read-only` | Teto do passo. Com escrita em `effects`, precisa ser `edit` ou maior. |
| `effects` | mapa | sim | — | O que o programa toca; veja [`effects`](#effects). |

O ambiente é o do daemon sem as variáveis `AV_*` e sem as que parecem segredo (nome com `TOKEN`, `SECRET`,
`PASSWORD`, `KEY`, `AUTH`...), mais o `env` do passo. Sem entrada (stdin vazio). Código de saída diferente de zero
falha o passo, com a primeira parte do stderr na mensagem. As saídas fixas são `exit_code`, `stdout` e `stderr`;
`{{ steps.<id>.output }}` é o stdout.

### `effects`

Obrigatório em `http` e `command` (`effects_missing`); `effects: {}` declara que o comando não toca nada fora.

| Campo | Tipo | Padrão | Descrição |
| --- | --- | --- | --- |
| `network` | lista de hosts | vazio | Hosts que o passo alcança. No `http`, o host da URL precisa estar aqui (`effects_undeclared`); no `command`, é só declarado. |
| `external_writes` | mapa de serviço para lista de ações | vazio | Escritas fora da máquina, como `github: [pr.comment]`. Serviço sem ações é `effects_invalid`. |
| `files` | texto: `read` ou `write` | `read` | Só no `command`: `write` quando o programa muda arquivos da pasta onde roda. No `http`, `write` é `effects_invalid`. |

Escrita externa ou `files: write` exigem `permission: edit` ou maior (`write_needs_edit`). A aprovação mostra a
chamada ou o programa, os hosts, as escritas e os nomes dos segredos.

### Segredos

`{{ secrets.<nome> }}` cita um segredo do [cofre](../conceitos/seguranca.md#cofre-de-segredos), pelo nome
(`^[A-Za-z][A-Za-z0-9_-]{0,63}$` ou `<fonte>/<app>/<nome>`), sem filtro. Só vale nos valores de `headers` do `http`
e de `env` do `command`; em qualquer outro texto (URL, corpo, argumentos, prompt, mensagem, condição, `for_each`) é
`secret_not_allowed`. O valor é lido do cofre só pelo daemon, na hora da chamada, e nunca vai para log, banco,
argv ou mensagem: se a resposta, os cabeçalhos dela, o stdout ou o stderr trouxerem o valor (também escapado como
texto JSON), ele vira `[segredo oculto: <nome>]`. Segredo que não existe falha o passo, com o nome. O panorama do
cofre lista os workflows que citam cada segredo.

### Queda do daemon

Uma chamada interrompida por um reinício do daemon roda de novo se só lê (sem escrita em `effects` e, no `http`,
método `GET`, `HEAD` ou `OPTIONS`); a que pode ter escrito falha, para não repetir o efeito. Cancelar a execução
interrompe a chamada em andamento.

## Controle de fluxo

### `retry`

| Campo | Tipo | Obrigatório | Padrão | Descrição |
| --- | --- | --- | --- | --- |
| `max` | inteiro de 1 a 10 | sim | — | Novas tentativas depois da primeira. Cada tentativa abre uma tarefa nova. |
| `wait` | duração (até 10m) | não | `0s` | Espera antes da primeira tentativa nova. |
| `factor` | número de 1 a 10 | não | `1` | Multiplicador da espera: a tentativa `n` espera `wait × factor^(n-1)`. |
| `max_wait` | duração (até 10m) | não | `10m` | Teto de cada espera. |
| `on` | lista: `transient`, `timeout` | não | vazio = `transient` e `timeout` | Causas que repetem. `transient` cobre limite de uso, sobrecarga e rede; `timeout`, o prazo vencido da tarefa. `stalled`, `no_start`, `http_5xx`, `http_429` e `exit_code` ainda não são suportados. |

A soma das esperas das `max` tentativas é limitada a 30 minutos. Fora desses limites dá `retry_range`; `retry` em
passo que não é `agent` dá `retry_not_agent`. Falha de outra causa não repete.

### `on_error` e `defaults`

| `on_error` | O que acontece quando o passo falha |
| --- | --- |
| `fail` (padrão) | A execução falha; os passos pendentes ficam `cancelled` e as tarefas vivas são canceladas. |
| `continue` | O passo fica `failed` e a execução segue. Quem depende dele é pulado, salvo um `when` que fale do passo. |
| `default` | O passo fica `failed` e entrega as saídas fixas de `defaults`; quem depende dele segue com essas saídas. Sem `defaults`, dá `defaults_missing`. |

`defaults` é um mapa de nome para valor JSON; com `outputs` declaradas, cada chave precisa estar nelas. Usar
`defaults` com `fail` ou `continue` gera o aviso `defaults_unused`. Uma execução que termina com passos falhados sob
`continue`/`default` termina `succeeded`, com o erro «concluída com falhas: ids».

### `outputs`

Mapa `nome: { type, of, from, schema }`, com até 32 saídas e nomes que sejam ids (únicos). O passo `confirm` não
tem saídas.

| Campo | Tipo | Obrigatório | Padrão | Descrição |
| --- | --- | --- | --- | --- |
| `type` | texto: `text`, `number`, `bool`, `json` ou `list` | sim | — | Tipo da saída. `file` e `secret` ainda não são suportados. |
| `of` | texto: um tipo de valor | não | `text` | Tipo dos itens de `list`; em outro tipo gera o aviso `output_hint`. |
| `from` | texto (caminho com pontos) | não | o próprio nome | Caminho no JSON da resposta, só com `output.format: json`; sem JSON, é `output_invalid`. |
| `schema` | mapa (JSON Schema) | não | — | Confere o valor quando o tipo é `json`; em outro tipo gera o aviso `output_hint`. |

Como o valor é lido:

- Com resposta JSON, cada saída sai do caminho `from` (ou do próprio nome); caminho que falta falha o passo.
- Sem resposta JSON, cada saída recebe o texto inteiro da resposta e o converte para o tipo: `number` lê número do
  texto; `bool` lê `true`/`false`; `json` lê o JSON do texto (se não for JSON, fica o texto); `list` aceita um array
  JSON ou as linhas não vazias do texto, com os itens convertidos por `of`.

Um passo com `for_each` tem também `outputs.result` (a lista dos itens), e um `reduce` tem em `outputs.result` o
resultado da operação.

### `for_each`

- Só em passo `agent`. `from` é um texto com **uma** referência sem filtro, como `{{ steps.listar.outputs.itens }}`,
  `{{ steps.listar.output }}` ou `{{ inputs.lista }}`, a uma entrada ou a um passo anterior no grafo.
- A lista pode ser um array JSON, um texto com array JSON ou as linhas não vazias de um texto. Lista acima de
  `max_items` (1 a 200) falha o passo antes de abrir qualquer tarefa; lista vazia termina o passo com `[]`.
- Cada item vira uma linha própria `passo[i]`, com tarefa própria, aberta até `parallel` (1 a 4) de cada vez e
  dentro de `limits.max_parallel`. O prompt, o `message` e o `template` do laço leem `{{ item }}`,
  `{{ item.<caminho> }}` e `{{ item_index }}` (a posição, a partir de 0).
- O resultado é a lista em `outputs.result`, na ordem dos itens; cada item é o próprio objeto de `outputs`, o JSON
  ou o texto da resposta. `on_item_error` decide o que fazer quando o item falha: `fail` (padrão) falha o passo e
  para os outros itens; `continue` põe `null` na posição; `drop` tira o item da lista.

## Interpolação

Textos de `prompt`, `message` e `template`, a URL, os cabeçalhos e o corpo do `http` e os argumentos e o `env` do
`command` (e `for_each` e `from` do `reduce`, que aceitam só uma referência sem filtro) aceitam `{{ ... }}`. No
`http` e no `command` o valor entra cru, sem o bloco `<data>`, porque vai para uma máquina e não para um modelo:

| Referência | Valor |
| --- | --- |
| `inputs.<id>` | O valor da entrada (já com o padrão, se houver). |
| `steps.<id>.output` | A saída em texto do passo. |
| `steps.<id>.json.<caminho>` | Um valor do JSON do passo, que precisa ter `output.format: json`. O caminho anda por chaves de objeto e índices de lista, separados por ponto (`steps.ler.json.achados.0.nome`). |
| `steps.<id>.outputs.<nome>` | Uma saída tipada declarada em `outputs` (ou `result`, no `for_each` e no `reduce`; `status`, `headers` e `body` no `http`; `exit_code`, `stdout` e `stderr` no `command`); aceita ainda `.<caminho>` dentro de um valor JSON. |
| `secrets.<nome>` | Um segredo do cofre; só nos cabeçalhos do `http` e no `env` do `command` (veja [Segredos](#segredos)). |
| `steps.<id>.error` | A mensagem da falha do passo; **só em condição** (`when`/`where`). |
| `item`, `item.<caminho>`, `item_index` | O item da vez e a posição; só num passo com `for_each` (e `item` no `where` do `filter`). |
| `run.id` | O id da execução. |
| `project.dir` | A pasta do projeto. |
| `git.diff`, `git.diff_stat` | O diff do repositório do projeto contra o HEAD (índice, pasta e arquivos novos) e o resumo por arquivo, lidos por `git2`. Cada um tem teto de 256 KiB, cortado com um aviso no fim; fora de um repositório git, é erro. |
| `memory.brief` | O resumo do projeto no ai-memory, buscado por `memory_briefing` uma vez por execução na pasta do projeto. Sem ai-memory (ou com a integração desligada), fica vazio e a execução ganha um aviso; tem teto de 256 KiB, cortado com um aviso no fim. |

Filtros, depois de `|`: `basename`, `dirname`, `trim` e `json` (o valor como texto JSON entre aspas). Podem ser
encadeados (`{{ inputs.arquivo | trim | basename }}`). Não existe filtro de shell.

Regras:

- **Um passe só:** o valor entra como texto literal e nunca é lido de novo; uma saída com `{{ ... }}` não vira
  referência. Para escrever `{{` de verdade, use `\{{`.
- Referência sem valor é erro na hora de montar o texto, nunca texto vazio em silêncio. A exceção é
  `{{ memory.brief }}`: sem ai-memory (ou sem o resumo vindo do provedor), ele vira vazio e deixa um aviso no `error`
  da execução, sem falhar. `{{` sem `}}`, referência desconhecida e filtro fora da lista dão `template_invalid`.
- **Dado externo** — saída de outro passo, `item`, `memory.brief` e o git — vai entre `<data>` e `</data>`. Se o autor já abriu um
  bloco `<data>` em volta da referência, o valor entra nele; senão a interpolação abre e fecha um para o valor. Em
  qualquer caso, um `</data>` que venha do valor (ou que dois valores vizinhos formem juntos) ganha uma barra
  invertida depois do `<` (`<\/data>`) e não fecha o bloco. As entradas, `run.id` e `project.dir` entram como estão.
- O texto é conferido na validação: entrada inexistente (`unknown_input`), passo inexistente (`unknown_step`),
  passo que não roda antes (`step_not_before`), `.json` de passo sem `output.format: json` (`no_json`), passo
  `confirm` citado como saída (`no_output`) e saída não declarada (`no_outputs`) são erros.

## Condições

Usadas no `when` de um passo e no `where` de um `reduce filter`. Uma condição precisa dar verdadeiro ou falso.

- **Operadores:** `==`, `!=`, `<`, `<=`, `>`, `>=`, `in`; lógica `and`, `or`, `not` (com curto-circuito em
  `and`/`or`); parênteses.
- **Literais:** texto entre aspas simples ou duplas (escape de aspa e barra com `\`), número, `true`, `false`,
  `null` e lista `[a, b]`.
- **Referências sem chaves:** `inputs.x`, `steps.a.outputs.y`, `steps.a.outputs.y.caminho`, `steps.a.json.x`,
  `steps.a.output`, `steps.a.error`, `item`, `item.caminho`, `item_index`, `run.id`, `project.dir`, `git.diff`,
  `git.diff_stat`. Valem as mesmas regras de antes no grafo e de existência.
- **Funções:** `contains(a, b)` (texto contém texto, ou lista tem o item), `exists(ref)` (a referência tem valor e
  não é `null`), `failed('id')`, `succeeded('id')` e `skipped('id')` (o estado de um passo já resolvido; outro
  passo conta como diferente).
- Números comparam pelo valor (`3 == 3.0`); `<`, `<=`, `>`, `>=` valem para número com número ou texto com texto.
- Limites: 500 caracteres e 32 níveis de aninhamento. Condição vazia ou mal escrita dá `when_invalid`.
- `failed`, `succeeded` e `skipped` pedem o id do passo entre aspas; `contains` lê os dois lados; `exists` pede uma
  referência. Só as funções acima existem.

## Limites

| Item | Limite |
| --- | --- |
| Tamanho do arquivo | 256 KiB (`file_too_big`) |
| `http`: `timeout` / `max_response` | padrão 30 s, até 10 min / padrão 4 MiB, até 16 MiB |
| `command`: `timeout` / `max_output` | padrão 5 min, até 30 min / padrão 1 MiB, até 16 MiB (cada saída) |
| Profundidade de mapas e listas | 24 níveis (`too_deep`) |
| Valores no documento | 20.000 (`too_many_nodes`) |
| Passos | 50 (`too_many_steps`) |
| Entradas | 50 (`too_many_inputs`) |
| Saídas tipadas por passo | 32 (`output_invalid`) |
| `limits.max_parallel` | 1 a 4; padrão 2 |
| `retry.max` / `retry.factor` | 1 a 10 / 1 a 10 |
| `retry.wait` e `retry.max_wait` | até 10 minutos cada; a soma das esperas até 30 minutos |
| `for_each.max_items` / `parallel` | 1 a 200 / 1 a 4 (padrão 1) |
| Condição (`when`, `where`) | 500 caracteres, 32 níveis |
| Saída guardada de um passo | 256 KiB de texto e 256 KiB de JSON; acima disso o texto é cortado e o JSON não é guardado (`truncated`) |
| `output.max_chars` | qualquer inteiro maior que zero |
| `timeout` do passo | limitado a 24 h (86.400 s) |

## O que ainda não é suportado

São recusados com `unsupported_field` (campo) ou `unsupported_value` (valor), sempre com o nome:

- **Topo:** `account`, `tipo`, `on`, `workspaces`, `roles`, `mcp_servers`.
- **Entradas:** campo `secret`; tipo `number`.
- **Limites:** `max_credits`, `stop_at_quota`, `inline_prompt_bytes`, `max_cost_usd`, `on_unknown_cost`.
- **Saída (`output`):** `file`, `on_exists`, `pattern`, `trim_preamble`.
- **Passos:** o tipo `mcp-tool`; e os campos `account`, `reserva`, `isolation`, `retries`, `on_denied`, `kiro`,
  `baseline`, `escalate_to`, `role`, `dir`, `read`, `writes`, `writes_justified`, `context`, `tools`,
  `allowed_commands`, `limits`, `verify`, `review`, `candidates`, `mcp_tools`, `mcp`, `perfil`, `on_timeout`,
  `cache`, `cache_ttl`, `server`, `tool`, `args`, `access`, `key`, `idempotency_key`.
- **No `confirm`:** o campo `timeout` e o valor `escalate` em `on_reject`.
- **CLIs:** `opencode` e `kiro` (`unsupported_agent`).
- **Causas de `retry`:** `stalled`, `no_start`, `http_5xx`, `http_429`, `exit_code`.
- **Tipos de valor (em `outputs`):** `file` e `secret`.
- **Do YAML:** âncora (`&`), alias (`*`), tag (`!`), chave de mesclagem (`<<`), mais de um documento (`---`), chave
  repetida no mesmo mapa. `yes`, `no` e `on` são texto, não booleano; número ou booleano onde se espera texto
  precisa de aspas (`text_needs_quotes`).

Regras da validação que não são campo desconhecido: `retry` e `for_each` só valem em passo `agent` (não no `http`
nem no `command`); `outputs` não
vale em passo `confirm`; `max_items`, `parallel` e `on_item_error` só valem com `for_each`; `of` fora de `list`,
`schema` fora de `json` e `separator` fora de `concat` geram o aviso `output_hint`.

## Problemas e códigos

Um problema (diagnóstico) tem `code` (estável), `severity` (`error`, `warning` ou `hint`), `message`, `fix` (como
consertar), `path` (como `steps[1].prompt`) e `line`/`col` a partir de 1 (`0` quando não se sabe). Só os `error`
impedem o workflow de rodar; avisos e dicas aparecem na validação, no app e no `workflow_validate`. Os códigos são:

### Leitura do YAML (todos erro)

| Código | Quando |
| --- | --- |
| `file_too_big` | Arquivo acima de 256 KiB. |
| `yaml_invalid` | YAML mal formado, tag (`!`) ou chave de mesclagem (`<<`). |
| `yaml_feature` | Âncora (`&`), alias (`*`) ou mais de um documento (`---`). |
| `too_deep` | Estrutura com mais de 24 níveis. |
| `too_many_nodes` | Documento com mais de 20.000 valores. |
| `empty_file` | Arquivo vazio. |
| `not_a_map` / `not_a_list` | Valor onde se esperava um mapa / uma lista. |
| `wrong_type` | Tipo de valor diferente do campo. |
| `text_needs_quotes` | Número ou booleano sem aspas onde se espera texto. |
| `duplicate_field` | Campo repetido no mesmo mapa. |
| `missing_field` | Campo obrigatório faltando (ou `max_items`/`parallel`/`on_item_error` sem `for_each`). |
| `unknown_field` | Campo desconhecido, com sugestão do mais parecido quando há um claro. |
| `unsupported_field` | Campo do formato maior que ainda não roda aqui. |
| `wrong_step_field` | Campo de outro tipo de passo. |
| `unknown_value` | Valor fora dos aceitos no campo, com sugestão quando há um claro. |
| `unsupported_value` | Valor do formato maior que ainda não roda aqui. |
| `unsupported_agent` | `opencode` ou `kiro` no campo `agent`. |
| `unsupported_version` | Versão diferente de 2 ou 3. |
| `invalid_duration` | Prazo sem unidade, zero ou mal escrito. |
| `invalid_number` | Número inválido (como `max_chars` zero ou negativo, ou status de `expect` fora de 100 a 599). |
| `invalid_size` | Tamanho (`max_response`, `max_output`) zero ou com unidade fora de `B`, `KiB` e `MiB`. |
| `step_without_kind` | Passo sem `agent`/`preset`/`prompt`, `message`, `op`, `app`, `url` ou `run` para dizer o tipo. |

### Validação (erros, avisos e dicas)

| Código | Gravidade | Quando |
| --- | --- | --- |
| `invalid_name` | erro | `name` fora do formato. |
| `bad_requirement` | erro | Item de `requires` com programa que não é só um nome, `docs` sem `https://`, sistema desconhecido em `install`, texto longo demais ou mais de 16 programas. |
| `invalid_id` | erro | `id` de passo, de entrada ou de saída fora do formato. |
| `duplicate_id` / `duplicate_input` | erro | Id de passo / de entrada repetido. |
| `no_steps` / `too_many_steps` / `too_many_inputs` | erro | Nenhum passo / mais de 50 passos / mais de 50 entradas. |
| `unknown_need` / `self_need` / `cycle` | erro | `needs` cita passo inexistente, o próprio passo ou forma ciclo. |
| `duplicate_need` | aviso | Passo repetido em `needs`. |
| `max_parallel_range` | erro | `max_parallel` fora de 1 a 4. |
| `parallel_without_needs` | dica | `max_parallel` sem nenhum `needs`. |
| `missing_agent` | erro | Passo sem `agent` nem `preset`. |
| `invalid_effort` | erro | `effort` fora do formato. |
| `invalid_level` | erro | `level` que não é `light`, `standard` nem `strong`. |
| `level_with_agent` | erro | `level` junto com `agent` ou `model`. |
| `schema_without_json` | aviso | `output.schema` com `format: text`. |
| `template_invalid` | erro | Referência ou filtro mal escrito em `prompt`, `message` ou `template`. |
| `unknown_input` | erro | Referência a entrada não declarada. |
| `unknown_step` | erro | Referência a passo inexistente. |
| `step_not_before` | erro | Referência ou condição cita passo que não roda antes no grafo. |
| `no_json` | erro | `steps.x.json...` de passo sem `output.format: json` (ou de `http`/`command`, que usam `outputs`). |
| `no_output` | erro | Referência à saída de um passo `confirm`. |
| `no_outputs` | erro | Referência a saída tipada não declarada. |
| `unknown_reviews` | erro | `reviews` cita passo que não é `agent` anterior e dependência. |
| `choice_without_choices` | erro | Entrada `choice` sem `choices`. |
| `choices_unused` | aviso | `choices` em entrada que não é `choice`. |
| `invalid_default` | erro | Padrão que a entrada não aceita. |
| `required_with_default` | aviso | Entrada obrigatória com `default`. |
| `when_invalid` | erro | Condição (`when`/`where`) mal escrita. |
| `retry_range` | erro | `retry` fora dos limites de `max`, `factor` ou esperas. |
| `retry_not_agent` | erro | `retry` em passo que não é `agent`. |
| `defaults_missing` | erro | `on_error: default` sem `defaults`. |
| `defaults_unused` | aviso | `defaults` sem `on_error: default`. |
| `default_unknown` | erro | Chave de `defaults` fora de `outputs` declaradas. |
| `output_invalid` | erro | Saída inválida: nome, repetição, `from` sem JSON, `outputs` em `confirm` ou mais de 32. |
| `output_hint` | aviso | `of` fora de `list`, `schema` fora de `json` ou `separator` fora de `concat`. |
| `for_each_invalid` | erro | `for_each` em passo que não é `agent`, sem `max_items` ou com `from` fora do formato; `parallel` fora de 1 a 4. |
| `item_without_loop` | erro | `item`/`item_index` fora de um passo com `for_each` (ou do `where` de `filter`). |
| `reduce_invalid` | erro | `reduce` sem `from` ou sem o campo que a operação pede (`path`, `template`, `where`). |
| `effects_missing` | erro | Passo `http` ou `command` sem `effects`. |
| `effects_undeclared` | erro | O host da URL do `http` não está em `effects.network`. |
| `effects_invalid` | erro | `files` num `http`, ou serviço de `external_writes` sem ações. |
| `write_needs_edit` | erro | Passo com escrita em `effects` e `permission: read-only`. |
| `ask_needs_claude` | erro | `permission: ask` num passo de outra CLI ou num `http`/`command`. |
| `call_invalid` | erro | URL sem esquema ou host literal, `http://` sem `allow_private`, cabeçalho do daemon ou com nome inválido, programa com referência ou vazio, variável com nome inválido, `worktree` que não é passo `agent` anterior com `worktree: true`. |
| `call_limit` | erro | `timeout`, `max_response` ou `max_output` acima do teto. |
| `secret_not_allowed` | erro | `{{ secrets.<nome> }}` fora dos cabeçalhos do `http` e do `env` do `command`. |
| `arg_from_step` | aviso | Argumento de `command` com texto de outro passo ou do git, que pode virar opção do programa. |
| `name_mismatch` | erro | O `name` de dentro é diferente do nome do arquivo (conferido ao listar e ao rodar). |
| `input_missing` / `input_unknown` / `input_invalid` | erro | Na execução: falta entrada obrigatória, entrada não declarada ou valor que a entrada não aceita. |
