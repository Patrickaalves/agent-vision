---
id: workflows
title_en: Workflows
category: automation
order: 15
icon: Workflow
routes: ["/workflows", "/workflows/$name/edit", "/approvals"]
keywords: [workflow, yaml, passos, aprovações, steps, approvals]
---

# Workflows

Um workflow é um arquivo YAML com uma sequência de passos já combinada pelo usuário. Cada passo `agent` vira
uma **tarefa comum** — aparece no quadro, na conversa, no uso e nos custos —, com a CLI, o modelo e o esforço
escolhidos no arquivo. O daemon lê e valida o YAML, encadeia os passos pelas dependências (`needs`) e pode parar
num passo `confirm` para esperar a sua decisão. A lista completa dos campos, com tipos e padrões, está na
[referência dos workflows](../referencia/workflows.md); as ferramentas para agents estão em
[MCP](../referencia/mcp.md#list_workflows).

## O que dá para montar

- **Entradas** (`inputs`): o formulário de execução do app sai delas (`string`, `text`, `path`, `choice`, `bool`).
- **Passos de agent** (`agent`): uma tarefa por passo, em `claude`, `codex`, `antigravity` (`agy`) ou `omp`, com
  `preset` ou `agent`/`model`/`effort`; `worktree: true` roda o passo numa worktree própria.
- **Dependências** (`needs`): sem `needs`, os passos rodam um por vez, na ordem do arquivo; com `needs`, o workflow
  vira um grafo e `limits.max_parallel` diz quantos passos abrem juntos.
- **Controle de fluxo**: `when` (pula o passo se a condição for falsa), `retry`, `on_error` (`fail`, `continue`
  ou `default` com `defaults`), `outputs` tipadas, `for_each` (um item por tarefa) e o passo `reduce` (junta
  saídas sem chamar modelo).
- **Confirmação humana** (`confirm`): abre uma pendência no app e espera Aprovar, Refazer ou Rejeitar.
- **Chamadas sem agent:** o passo `http` chama uma API e o `command` roda um programa (argv literal, sem shell).
  Os dois declaram em `effects` o que tocam, e os segredos do
  [cofre](../conceitos/seguranca.md#cofre-de-segredos) entram só no cabeçalho ou na variável de ambiente, por
  `{{ secrets.<nome> }}`.
- **Interpolação**: `{{ inputs.x }}`, `{{ steps.x.output }}`, `{{ steps.x.json.caminho }}`,
  `{{ steps.x.outputs.nome }}`, `{{ git.diff }}` e outras, com os filtros `basename`, `dirname`, `trim` e `json`.

## Onde ficam os arquivos

| Onde | Caminho | Aprovação |
| --- | --- | --- |
| Projeto | `<projeto>/.agent-vision/workflows/<nome>.yaml` (ou `.yml`) | O arquivo vem do repositório e é conteúdo não confiável: cada conteúdo novo ou alterado pede aprovação no app |
| Global | `<dados>/workflows/<nome>.yaml` (ou `.yml`) | Confiável, do próprio usuário: roda sem aprovação |

`<dados>` é a pasta de dados do daemon, a mesma do banco (`~/.local/share/agent-vision` no Linux e
`%APPDATA%\agent-vision` no Windows; ver [Armazenamento](../conceitos/armazenamento.md)). Se `AV_DB` mudar o
caminho do banco, a pasta de workflows segue a dele.

- O nome do arquivo sem a extensão é o nome do workflow e precisa ser igual ao `name` de dentro do YAML
  (`revisar-pr.yaml` → `name: revisar-pr`). Só minúsculas, dígitos e hífen, até 64 caracteres, começando por
  letra ou dígito.
- Um workflow do projeto com o mesmo nome esconde o global.
- A pasta do projeto é aberta sem seguir links (`nofollow`); cada arquivo tem teto de 256 KiB.
- **Rascunhos** ficam em `drafts/` dentro da pasta de workflows do projeto ou da global
  (`<projeto>/.agent-vision/workflows/drafts/` ou `<dados>/workflows/drafts/`). Eles não aparecem na biblioteca e
  não rodam: o bloco **Rascunhos** de Automações permite adotá-los, e adotar nunca substitui um workflow que já existe.
  Um rascunho de projeto adotado continua pedindo aprovação; um global adotado passa a ser confiável.

## Exemplo completo

Um workflow de revisão de pull request: lê o diff, explica cada achado em paralelo, junta as explicações, escreve
um parecer e pede a sua aprovação antes de publicar. Salve como `revisar-pr.yaml` (`name: revisar-pr`).

```yaml
version: 3
name: revisar-pr
title: Revisar um pull request
description: Lê o diff, explica cada achado e pede aprovação antes do parecer final.
inputs:
  - id: foco
    prompt: Em que focar a revisão?
    type: choice
    choices: [seguranca, desempenho, legibilidade]
    default: seguranca
  - id: caminho
    prompt: Arquivo ou pasta de interesse
    type: path
    default: "."
  - id: detalhado
    prompt: Incluir detalhes técnicos?
    type: bool
    default: false
limits:
  max_duration: 1h
  max_parallel: 2
steps:
  - id: ler
    name: Ler o diff
    agent: claude
    model: sonnet
    effort: high
    prompt: |
      Revise o diff do repositório com foco em {{ inputs.foco }}.
      Olhe principalmente {{ inputs.caminho | trim | basename }}.
      Detalhado: {{ inputs.detalhado }}.

      {{ git.diff }}
    output:
      format: json
      schema:
        type: object
        required: [achados]
        properties:
          achados:
            type: array
            items:
              type: string
      max_chars: 20000
    timeout: 10m

  - id: explicar
    name: Explicar cada achado
    agent: codex
    needs: [ler]
    when: "steps.ler.json.achados != []"
    for_each: "{{ steps.ler.json.achados }}"
    max_items: 20
    parallel: 2
    on_item_error: continue
    retry:
      max: 2
      wait: 10s
      factor: 2
      max_wait: 1m
      on: [transient, timeout]
    prompt: "Explique este achado e sugira uma correção:\n\n{{ item }}"
    output:
      format: text

  - id: juntar
    type: reduce
    name: Juntar as explicações
    needs: [explicar]
    op: concat
    from: "{{ steps.explicar.outputs.result }}"
    separator: "\n\n"

  - id: parecer
    name: Escrever o parecer
    agent: claude
    needs: [juntar]
    prompt: |
      A partir das explicações abaixo, escreva um parecer curto de revisão,
      com prioridades, para o foco {{ inputs.foco }}.
      {{ steps.juntar.outputs.result }}
    output:
      format: text
      max_chars: 8000

  - id: aprovar
    name: Aprovar o parecer
    type: confirm
    needs: [parecer]
    message: "O parecer sobre {{ inputs.caminho | trim | basename }} está pronto. Seguir com a publicação?"
    reviews: parecer
    on_reject: fail
```

O passo `ler` pede a resposta em JSON com a lista `achados`. Se a lista não estiver vazia, `explicar` abre uma
tarefa por achado (até 20, duas por vez, com duas tentativas extras em falha transitória ou prazo vencido);
`juntar` concatena as respostas; `parecer` escreve o texto final; `aprovar` mostra a saída de `parecer` e espera
Aprovar, Refazer ou Rejeitar. Todos os passos usam a permissão padrão, só leitura: nenhum deles edita arquivos.

## Como cada passo roda

- **Cada passo `agent` é uma tarefa comum**, criada na pasta do projeto (ou numa worktree própria com
  `worktree: true`), com o título `<workflow>: <nome ou id do passo>`. Ela entra na fila, conta no custo, tem conversa
  ao vivo e aparece no quadro como qualquer tarefa.
- **Skills obrigatórias:** `skills: [nome]` manda o agent carregar cada skill da biblioteca antes de começar. Se
  faltar uma, o workflow não começa.
- **Preset ou CLI:** `preset` traz agent, modelo, esforço e instruções; `agent`, `model` e
  `effort` do passo sobrescrevem os do preset.
- **Autonomia:** o passo declara um teto em `permission` (`read-only`, o padrão; `edit`; ou `unattended`, que vale
  como `full`). A tarefa recebe a autonomia do preset — com `ask` trocado por `edit`, porque dentro do workflow
  ninguém aprova ferramenta — **limitada ao teto do passo**. Editar o preset nunca amplia o que o workflow pode
  fazer. Sem preset, a autonomia é o próprio teto.
- **Isolamento herdado:** um workflow pedido por uma tarefa isolada no ai-jail (ou por uma subtarefa dela) roda
  isolado: todo passo `agent` nasce dentro do ai-jail, mesmo que o preset não peça, e a retomada da execução continua
  assim. Os passos `http`, `command` e `dify` rodam no daemon, fora do isolamento, então esse pedido recusa o
  workflow que tem algum deles. Um agent isolado não sai do isolamento disparando um workflow.
- **Prazos:** `timeout` é o tempo máximo da tarefa do passo (até 24 h). `limits.max_duration` é o prazo da execução
  inteira e não corre enquanto ela espera uma pessoa.
- **Saída:** `output.format: json` pede à CLI uma resposta só em JSON, extrai o JSON da resposta e o confere contra
  `output.schema`; sem JSON válido ou fora do schema, o passo falha. `output.max_chars` corta a saída em texto. A
  saída guardada de cada passo tem teto de 256 KiB (o texto é cortado e o JSON acima do teto não é guardado).
- **Falha:** com `on_error: fail` (o padrão), um passo que falha falha a execução, cancela os passos pendentes e as
  tarefas vivas. `on_error: continue` deixa o passo `failed` e segue; `on_error: default` entrega as saídas fixas de
  `defaults`. Quem depende de um passo que falhou ou foi pulado também é pulado, salvo um `when` que fala desse
  passo. Uma execução que termina com passos falhados em `continue`/`default` acaba `succeeded` com o aviso
  «concluída com falhas».
- **Condição (`when`):** avaliada quando o passo fica pronto; falsa, o passo fica `skipped`. Aceita comparações,
  `and`/`or`/`not`, listas, referências e as funções `contains`, `exists`, `failed('id')`, `succeeded('id')` e
  `skipped('id')`. A linguagem completa está na [referência](../referencia/workflows.md#condições).
- **Tentativas (`retry`):** só em passo `agent`, e só para falha transitória (limite de uso ou rede) ou prazo
  vencido, salvo o `on` mudar as causas. Cada nova tentativa é uma tarefa nova, depois da espera calculada por
  `wait` e `factor`, limitada por `max_wait`.
- **Laço (`for_each`):** a lista vem de uma referência única (um array JSON, um texto com array JSON ou as linhas
  não vazias de um texto). Cada item vira a linha `passo[i]`, com tarefa própria, lida em `{{ item }}`,
  `{{ item.caminho }}` e `{{ item_index }}`; o resultado é a lista em `outputs.result`. Acima de `max_items` (até
  200) o passo falha antes de abrir qualquer tarefa. `on_item_error` decide o que fazer quando um item falha:
  `fail` (padrão), `continue` (o item vira `null` na lista) ou `drop` (o item sai da lista).
- **Redutor (`reduce`):** roda na hora do avanço, sem tarefa, e junta saídas de outros passos com `concat`,
  `merge`, `collect`, `count`, `pick`, `template` ou `filter`.
- **Chamada HTTP (`http`) e programa (`command`):** rodam no daemon, sem tarefa e sem modelo, e ocupam vaga do
  `max_parallel` como uma tarefa. Detalhes em [Passos `http` e `command`](#passos-http-e-command).

## Passos `http` e `command`

```yaml
steps:
  - id: diff
    type: command
    run: [gh, pr, diff, "{{ inputs.pr }}"]
    env: { GH_TOKEN: "{{ secrets.github_token }}" }
    timeout: 2m
    effects: { network: [api.github.com] }

  - id: comentar
    needs: [diff]
    type: http
    method: POST
    url: "https://api.github.com/repos/{{ inputs.repo }}/issues/{{ inputs.pr }}/comments"
    headers:
      Authorization: "Bearer {{ secrets.github_token }}"
    body: { body: "{{ steps.diff.outputs.stdout }}" }
    expect: [201]
    permission: edit
    effects:
      network: [api.github.com]
      external_writes: { github: [pr.comment] }
```

- **`effects` é obrigatório** e aparece na aprovação: `network` (os hosts), `external_writes` (o que o passo escreve
  fora da máquina, por serviço) e, no `command`, `files: write` quando ele muda arquivos. **Quem escreve precisa de
  `permission: edit` ou maior**; num passo que não é de agent, `edit` não dá acesso a arquivo nenhum, só libera a
  escrita declarada.
- **Segredos:** `{{ secrets.<nome> }}` só vale nos cabeçalhos do `http` e no `env` do `command`; em qualquer outro
  lugar (URL, corpo, argumentos, prompt, condição) a validação recusa. O valor sai do cofre só na hora da chamada,
  dentro do daemon, e nunca aparece na saída gravada, no log ou numa mensagem de erro: se a resposta, o stdout ou o
  stderr trouxerem o valor de volta, ele vira `[segredo oculto: <nome>]`. A aprovação mostra só os nomes.
- **`http`:** o host da URL é escrito por extenso no YAML e precisa estar em `effects.network`; caminho e query
  aceitam referências. O daemon resolve o nome e só conecta a endereços públicos (a rede local só com
  `allow_private: true`, e `http://` sem TLS só nesse caso). Redirecionamento só para o mesmo host; para outro, o
  passo falha. Prazo padrão de 30 s (até 10 min) e resposta até 4 MiB (`max_response`, até 16 MiB). O passo falha
  quando o status não está em `expect` (padrão: qualquer 2xx). As saídas são `status`, `headers` e `body` (o corpo
  lido como JSON quando é JSON).
- **`command`:** o primeiro item de `run` é o programa, literal; os outros são argumentos, que aceitam referências e
  chegam ao programa como estão, **sem shell** (aspas, `;` e `$(...)` não têm efeito). Roda na pasta do projeto ou,
  com `worktree: <passo>`, na worktree de um passo de agent anterior com `worktree: true`. O ambiente é o do daemon
  sem as variáveis `AV_*` e sem as que parecem segredo, mais o `env` do passo. Prazo padrão de 5 min (até 30 min) e
  stdout e stderr até 1 MiB cada (`max_output`, até 16 MiB; o resto é descartado com um aviso). O passo falha quando
  o código de saída não é zero. As saídas são `exit_code`, `stdout` e `stderr`.
- `outputs` declaradas leem o caminho `from` dentro dessas saídas (`from: body.items`, `from: stdout`).
- Se o daemon reiniciar no meio, a chamada que só lê (sem escrita em `effects` e, no `http`, GET, HEAD ou OPTIONS)
  roda de novo; a que pode ter escrito falha, para não repetir o efeito.

## Aprovação

Workflow do projeto é conteúdo não confiável, que pode ter sido editado por um agent no repositório. Por isso ele
só roda depois que a pessoa aprova **aquele conteúdo exato**: a aprovação é o SHA-256 dos bytes do arquivo (com o
fim de linha normalizado para `\n`). Qualquer mudança no arquivo, mesmo um espaço, pede aprovação de novo.

- A aprovação e o resumo do que o workflow faz — passos, CLIs e o maior teto de autonomia — ficam na tela
  **Aprovações** do app, nas abas **Pendentes** e **Aprovadas**. Revogar uma aprovação faz o conteúdo voltar a
  pedir aprovação.
- Um pedido de algo que já tinha sido aprovado aparece como **mudou**, com o hash de antes e o de agora e o que
  mudou no que ele declara desde a última versão aprovada: passos novos, que saíram ou que trocaram de CLI ou de
  autonomia, a autonomia máxima (em destaque quando sobe), CLIs, escritas e segredos. O conteúdo do arquivo não é
  guardado, então uma mudança só no texto de um prompt aparece como "a mudança é em outra parte do arquivo".
- Os workflows pendentes podem ser marcados e aprovados juntos (**Aprovar selecionados**), depois de uma
  confirmação com a lista; cada um é aprovado com o hash que a tela mostrou, e um que mudou nesse meio-tempo fica
  pendente com o motivo na linha. Apps e fontes da loja seguem um a um. Os filtros **Tipo** e **De onde vem**
  (um projeto ou o global) valem para as duas abas.
- Em **Aprovadas**, cada assunto aparece uma vez, com a versão mais nova; as versões anteriores que continuam
  aprovadas (valem onde o arquivo ainda está assim, como numa worktree antiga) ficam numa lista à parte, cada uma
  com **Revogar**. Cada linha diz onde vale e tem o botão de copiar o hash; a política **Nunca** ou **Sempre** do
  projeto aparece na linha quando muda o efeito da aprovação.
- Se o projeto está num repositório git, a aprovação vale na pasta do repositório e nas worktrees dele; fora de
  git, vale só naquela pasta.
- Cada projeto tem uma política em **Aprovações**: `ask` (padrão: pede aprovação de conteúdo novo), `never`
  (recusa tudo, mesmo o já aprovado) ou `always` (aprova sem perguntar).
- Um workflow **global** (`<dados>/workflows`) é do próprio usuário e roda sem aprovação, mas continua limitado
  pelo `permission` de cada passo.
- Sem aprovação, **nada roda**: ao pedir a execução, o pedido fica esperando em **Aprovações** e a resposta diz
  `needs_approval`, com o id do pedido e o resumo. Aprovar é só da pessoa, no app: nenhuma ferramenta MCP aprova.
- No app, **Automações** mostra o estado de cada arquivo (aprovado, esperando aprovação, precisa
  de aprovação ou recusado pela política do projeto), os problemas de leitura e validação com a linha, o botão para
  pedir a aprovação e o formulário de execução gerado das `inputs`.

## Confirmação humana

O passo `confirm` pergunta à pessoa no meio da execução. Escreva `message` (aceita `{{ ... }}`), opcionalmente
`reviews` com o id de um passo `agent` anterior (de dependência dele) cuja saída a pessoa vai revisar, e `needs` como
em qualquer passo num workflow em grafo:

```yaml
  - id: aprovar
    type: confirm
    needs: [revisar]
    message: "Aplicar as mudanças?"
    reviews: revisar
    on_reject: fail
```

Quando a execução chega no passo, ele fica `running` esperando uma pendência, que você responde na própria execução
ou na tela **Decisões** do app, e a execução passa a `waiting_human`. O relógio do `max_duration` para enquanto isso; os outros ramos do grafo seguem.
A pendência traz a mensagem, a saída do passo revisado (como dado, entre `<data>` e `</data>`) e as opções:

- **Aprovar:** o passo termina bem e a execução segue para os próximos passos.
- **Refazer** (só quando `reviews` cita um passo `agent` que ainda não foi refeito): o passo revisado e os passos
  que já terminaram depois dele voltam para `pending`, na rodada seguinte. O texto da resposta vira comentário no
  fim do prompt do passo refeito, e depois a confirmação pergunta de novo, já sem Refazer. Só um Refazer por
  revisão.
- **Rejeitar:** o passo falha; com `on_reject: fail` (o único valor aceito), a execução falha e o que resta é
  cancelado.

Cancelar a pendência em **Decisões** cancela a execução inteira. Quando a execução termina (cancelada, falha ou
prazo), a pendência aberta é cancelada junto. Nenhuma ferramenta MCP responde uma confirmação.

## Execuções: cancelar e retomar

Cada execução guarda o YAML que rodou, as entradas, o estado e a saída de cada passo. O estado da execução é
`running`, `waiting_human` (esperando uma decisão), `succeeded`, `failed`, `cancelled` ou `halted_budget` (só em
execuções antigas, de quando havia teto diário de custo). O estado de cada passo é `pending`, `running`, `succeeded`, `failed`, `skipped` ou
`cancelled`.

- **Cancelar:** no detalhe da execução, em **Execuções** do app, os passos pendentes ficam `cancelled` e as
  tarefas vivas são canceladas. A execução vai para `cancelled`.
- **Retomar:** a opção **Retomar** no detalhe da execução cria uma **execução nova** pelo mesmo portão de aprovação,
  com as mesmas entradas. Só vale para execução que acabou sem sucesso (falhou, foi cancelada, parou no teto antigo
  ou terminou com falhas); recusa enquanto não terminou (inclusive esperando uma decisão) e quando terminou limpa. O
  arquivo precisa ser o mesmo que rodou (o hash tem de bater): se o YAML mudou desde então, rode de novo em vez de
  retomar. Os passos `succeeded` cuja saída confere com o hash gravado e cujas dependências também foram
  reaproveitadas são copiados para a execução nova (marcados como reaproveitados); os demais rodam.
- **Queda do daemon:** ao subir, o daemon lê o estado gravado e retoma as execuções `running` e `waiting_human`: a
  tarefa de um passo que o reinício interrompeu continua ou é reenviada, e a que terminou com o daemon fora é lida
  na hora. O YAML é relido do arquivo; se mudou, a execução falha.
- **Trava contra laço:** uma tarefa que é passo de workflow (ou que foi delegada por um) não inicia outro
  workflow. E quem pede de dentro de uma tarefa ou de uma sessão do terminal não roda um workflow com passo acima
  da própria autonomia.

## No app

Os workflows ficam em [Automações](app/automacoes.md), com os bots e os apps do Dify. O seletor de projeto vale para a
lista e para as execuções:

- **Automações**, com o filtro **Workflows**: os workflows de todos os projetos ou do escolhido, com origem (projeto ou global), número de passos, estado de
  aprovação, descrição e problemas (com linha e coluna). Dá para buscar pelo nome ou pela descrição e filtrar pela
  origem e pela situação (prontos para rodar, esperando aprovação, com problemas). O botão **Aprovar** pede a
  aprovação (ou leva a **Aprovações**, quando o pedido já existe); aprovado e sem erros, **Rodar** abre o formulário
  das entradas. O menu **⋯** de cada um tem **Duplicar…** (a cópia nasce com o texto de agora e o nome novo) e
  **Apagar…**, que pede confirmação; apagar um workflow do projeto tira também a aprovação dele.
- **Novo workflow** (ou **Nova automação**, **Vários passos em ordem**) pergunta o nome e onde criar:
  - **Neste projeto** grava em `<projeto>/.agent-vision/workflows/`. Criar não aprova nada: ele pede aprovação antes
    de rodar, como qualquer conteúdo novo.
  - **Global** grava na pasta de dados; o diálogo avisa que um global roda sem pedir aprovação em todo projeto.
  - **A partir de um modelo:** em branco, revisar o diff, com confirmação, chamar uma API (`http`), rodar um comando
    (`command`), [coordenar e distribuir](niveis-de-modelo.md#coordenar-e-distribuir), escrever um documento, analisar
    no nível escolhido, pesquisar no código, dois agentes em paralelo, rodar um app do Dify e os das
    etapas dos [chamados](app/chamados.md#automação). Todo modelo passa na
    validação. O arquivo é criado e o editor abre com ele. Criar nunca substitui um workflow que já existe.
  - **Pedir para a IA:** veja [abaixo](#pedir-para-a-ia).
- **Editor** (botão **Editar**): o desenho dos passos, o inspector do passo escolhido e o YAML lado a lado, com a
  validação ao vivo (cada problema com linha e coluna leva ao trecho). **Acrescentar passo** escreve um passo novo
  (agente, confirmação, `http`, `command` ou app do Dify) já válido no fim do YAML; o inspector edita os campos de
  cada tipo (método, URL e corpo do `http`; programa e argumentos do `command`, um por linha; app do Dify), explica
  em frases curtas o que o passo faz e tira o passo (e o nome dele dos `needs` dos outros). Mapas como `headers`,
  `env` e `effects` se editam no YAML.
- **Ao vivo:** as execuções rodando ou esperando você (essas primeiro), cada uma com o passo atual, «passo n de N», a
  barra dos passos e o tempo correndo; ao lado, o detalhe da escolhida. Sem nada rodando, leva à lista.
- **Execuções:** a lista, junto com as dos bots e as das tarefas agendadas, com busca (workflow, projeto ou id), os estados com a contagem (rodando, esperando você,
  falharam, concluídas, canceladas), quem pediu (você pelo app, uma tarefa, o terminal, um gatilho ou um agendamento)
  e o período, 25 por vez. Cada linha mostra os passos andados, quando começou e quanto durou. O detalhe traz o
  resumo (projeto, quem pediu, passos), o que roda **agora**, as entradas, a linha do tempo de cada passo (estado,
  duração, saída com o JSON formatado, saídas tipadas, tentativa, rodada, link para a tarefa e para a decisão),
  **Copiar o id**, **Cancelar** e **Retomar**.
- **Agenda:** rodar um workflow num horário, com as entradas fixas (detalhes em
  [Agendamentos](app/agendamentos.md#workflows-agendados)). Cada linha mostra a regra, o estado, a próxima vez, a
  última execução (que abre nas Execuções) e o histórico; **Rodar agora**, ligar e pausar, **Editar** e **Apagar**.
- **Histórico:** o que aconteceu com os workflows, agrupado por dia: pedidos de aprovação, aprovações, recusas e
  revogações, execuções (começo, fim, falha, cancelamento, com o motivo) e as respostas às
  confirmações (aprovar, refazer, rejeitar, cancelada). Filtra pelo tipo, pelo período e por busca, e abre a execução.
  Só leitura: é montado do que o banco já guarda, sem registro próprio.
- **Rascunhos:** os arquivos da pasta `drafts/`, com **Adotar**.

### Pedir para a IA

O botão **Pedir para a IA** está em Automações, no editor (para mudar o workflow aberto) e na
[automação de um chamado](app/chamados.md#automação). Descreva o que precisa e escolha o nível do modelo que vai desenhar.

A IA recebe o formato completo, exemplos e o que existe na sua máquina: [níveis](niveis-de-modelo.md), CLIs e modelos
(os que o app já consultou), presets, skills, apps do Dify com chave, nomes dos segredos, ferramentas e os workflows que
você já tem. Ela lê o projeto, mas não edita nem roda nada. O resultado é conferido; se houver erro, ela corrige, em até
três tentativas.

A tela mostra os passos, o nível de cada um, as observações e o custo. **Nada é salvo até você usar o rascunho**, que
abre no editor. Fechar a janela não para o pedido: ele continua no daemon, e o resultado está lá quando você voltar.

## Pelo MCP

As tarefas que podem delegar recebem as ferramentas de workflow no mesmo servidor MCP da tarefa, e as sessões do
terminal (`av mcp`) também. Elas valem para o projeto da pasta da tarefa ou da sessão. Os parâmetros completos
estão em [Ferramentas MCP](../referencia/mcp.md#list_workflows).

| Ferramenta | O que faz |
| --- | --- |
| `list_workflows` | Lista os workflows do projeto e os globais: nome, origem, título, descrição, `inputs`, número de passos e os erros que impedem de rodar |
| `run_workflow` | Roda um workflow pelo nome, com `inputs` no formato `id=valor` e, de uma tarefa, `attachments` (anexos da conversa, que o primeiro passo `agent` recebe); devolve o id e o estado da execução. Sem aprovação do projeto, devolve `needs_approval` com o resumo e nada roda; de uma conversa, acima da autonomia dela, devolve `needs_confirmation` com o número do pedido |
| `workflow_status` | O estado de uma execução (ou o começo do id) e de cada passo: estado, tarefa, erro e o começo da saída |
| `workflow_wait` | Espera a execução terminar ou parar esperando uma pessoa (até 50 s); devolve `finished`, `waiting_human` ou `still_running` com os passos |
| `workflow_validate` | Confere o texto YAML sem rodar: devolve `ok` e a lista de problemas com código, gravidade, mensagem, conserto, linha e coluna |

Nenhuma ferramenta aprova: no caso de `needs_approval`, peça à pessoa que aprove em **Aprovações**. Uma tarefa que
é passo de workflow não consegue rodar outro (`run_workflow` recusa), e um pedido vindo de uma tarefa ou de uma
sessão do terminal é recusado quando o workflow pede autonomia acima da de quem pediu.

### Pedido de uma conversa

Uma **conversa** (chat do app ou do chamado) que pede um workflow acima da autonomia dela não é recusada: o pedido vira
um cartão acima da conversa, e também aparece em **Decisões**, com os passos (CLI e autonomia de cada um), as entradas e
os anexos. Nada roda até você escolher:

- **Rodar:** começa a execução como se você a tivesse pedido, ligada à conversa. O agent recebe a resposta com o id.
- **Ajustar entradas:** abre o formulário com as entradas do pedido; mude o que quiser, cole ou arraste imagens e
  clique em **Rodar**.
- **Não rodar:** o agent recebe a recusa e segue a conversa.

Se o arquivo do workflow mudou depois do pedido, **Rodar** não começa nada e o motivo volta ao agent, que pode pedir de
novo. Dentro da autonomia da conversa, o workflow roda na hora, sem cartão. A conversa de um chamado roda no projeto
do chamado, com as entradas que ele conhece já preenchidas, e a execução entra no histórico da etapa. A decisão está
na [ADR 0063](../contribuir/decisoes/0063-workflows-na-conversa-e-no-plano.md).

Enquanto roda, a execução aparece acima da conversa, com os passos e a confirmação no lugar: **Pedir ajuste** aceita
texto e imagens coladas ou arrastadas, que vão junto ao passo refeito. A conversa continua livre. Quando a execução
acaba, o resultado volta à conversa como mensagem (estado, passos e o começo das saídas), e o agent confere e sugere o
próximo passo. A tarefa de cada passo abre pelo link dele, com as ações da worktree (diff, publicar PR, trazer,
descartar), sempre pelo seu clique. Num passo do Claude Code com `permission: ask`, o pedido de permissão (um Bash fora da
lista, um MCP pessoal) aparece ali mesmo, com as mesmas respostas da tela da tarefa.
