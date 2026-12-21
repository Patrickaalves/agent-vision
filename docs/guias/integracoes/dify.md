---
id: dify
title_en: Dify
category: automation
order: 35
icon: Plug
routes: ["/dify"]
keywords: [dify, gatilhos, integração, triggers, integration]
---

# Dify

O agent-vision fala com o Dify nos dois sentidos: um workflow ou uma tarefa pode rodar um app do Dify e
receber as saídas, e o Dify pode iniciar um workflow do agent-vision por um gatilho de entrada. As chaves
de cada app e o login do console ficam no cofre; a tela **Dify** só mostra nomes. Quem fala com o Dify e
ouve os gatilhos é o daemon (o core não tem rede).

> **No Linux, esta integração é ligada por um plugin.** Instale e aprove o plugin oficial `dify` em
> **Configurações → Plugins → Plugins oficiais**; sem ele, ela fica desligada (a configuração salva continua guardada).
> No Windows ela segue nativa. Veja [Integrações como plugins](../../contribuir/decisoes/0062-integracoes-como-plugins.md).

## Ligar o Dify

Na tela **Dify** (na navegação do app), o bloco **Ligação** muda com o estado:

- **Desligado ou sem endereço**: o passo a passo **Ligar ao Dify**. Ele explica o que é o Dify e como ele se
  encaixa aqui, e dá os passos para subir o Dify na máquina, cada um com o comando ou o endereço para
  copiar: 1. instalar o Docker (`docker compose version` confere o Compose); 2. baixar o Dify e subir com o
  Docker Compose, pelo guia oficial; 3. abrir o Dify e criar a conta de administrador (é o login do
  console). O passo 4 é o formulário da ligação, descrito abaixo, e o passo 5 diz o que fazer depois.
- **Pronto** (ligado e com endereço): o resumo, com o endereço, o login do console (e se o cofre tem o
  e-mail e a senha), quantos apps têm chave e os nomes do cofre sem valor. **Testar agora** confere a
  ligação gravada; **Trocar a ligação** abre o formulário preenchido (a ligação atual vale até salvar; **Voltar
  ao resumo** desiste); **Desligar** pede confirmação dizendo o que muda: as ferramentas `dify_*` somem dos
  agents, os passos `dify` dos workflows (a tela conta quantos) falham até ligar de novo, nada sai do cofre e
  os gatilhos de entrada ficam como estão.

No formulário:

- **Ligado**: desligado, o daemon não fala com o Dify e as ferramentas `dify_*` não aparecem para os
  agents.
- **Endereço do Dify**: a raiz do Dify, **sem `/v1`** (nem `/console/api`), sem usuário, senha, consulta
  ou fragmento. Exemplos: `http://127.0.0.1`, `http://192.168.0.10:5001` ou
  `https://dify.exemplo.com`. Endereço público exige `https://`; `http://` só vale para loopback ou rede
  privada, conferido no IP resolvido na conexão. O daemon não usa o proxy do ambiente e não segue
  redirecionamento.
- **Apps com chave**: o id do app no Dify (o que aparece na tela e na URL do app; letras, números, `_` e
  `-`, até 60 caracteres) e o nome, no cofre, da chave da Service API desse app. Vazio, o nome padrão é
  `dify/app-<id>/api-key`.
- **Login do console** (opcional): os nomes, no cofre, do e-mail e da senha do console do Dify. Vazios,
  os nomes padrão são `dify/console/email` e `dify/console/password`. Com o login, a tela lista todos os
  apps, mostra as saídas e a versão publicada de cada um, importa um DSL e cria a chave de um app. Sem o
  login, a tela só lista os apps com chave e o resto funciona igual.

Os valores vão direto para o cofre pelo botão **Definir valor** (ou **Trocar valor**) de cada nome; o
valor nunca aparece na tela. Pela API, use `PUT /api/vault/{name}`
([API REST](../../referencia/api-rest.md#cofre)). Sem chaveiro do sistema, o valor vem da variável
`AV_VAULT_<NOME>` ([Ambiente](../../referencia/ambiente.md#conexões)). Um nome sem valor dá erro dizendo
qual falta.

**Testar** confere o que está na tela sem salvar: se o endereço responde, se cada chave de app é aceita
(com o nome do app) e se o login do console entra (com quantos apps). Quando algo falha, o resultado diz o
que conferir: sem resposta, os comandos `docker compose ps` (os serviços estão de pé?) e
`docker compose up -d` (subir de novo), na pasta `dify/docker`; chave recusada, onde copiar a chave no Dify
(**Acesso à API › Chave da API**); login recusado, usar a conta de administrador e, se esqueceu a senha,
`docker compose exec api flask reset-password`. **Salvar** grava a ligação; quando
ela está ligada e com endereço (a tela mostra "Pronto"), as ferramentas `dify_*` passam a aparecer.

A lista **Apps prontos** começa com o resumo (quantos apps, quantos prontos para rodar e em quantos passos
de workflow são usados) e mostra cada app com o id, o modo, se tem chave (**com chave** dá para rodar;
**sem chave** não) e em quantos passos de workflow é usado. **Detalhes** abre:

- as **entradas** numa tabela (nome, tipo, se é obrigatória, a descrição e as opções), que o passo `dify`
  manda;
- as **saídas** e a versão publicada, que vêm do console e precisam do login dele;
- **Usado em**: os passos `dify` dos workflows (globais e de cada projeto) que rodam o app, com o link para
  o editor do workflow. Mudar as entradas no Dify quebra esses passos;
- **Conexão**: a versão, o nome da chave no cofre (e se tem valor) e o id do app;
- **Testar o app** (só com chave): um campo por entrada (texto, texto longo, número ou lista de opções),
  o prazo (1 a 300 s, padrão 50 s) e **Rodar o teste**, que roda o app **de verdade** no Dify e mostra o
  estado, o tempo, os tokens, as etapas e as saídas. O botão só libera com as obrigatórias preenchidas; a
  opcional vazia não vai. As saídas passam pelo filtro de segredos e têm teto, como as de `dify_run`. O
  teste gasta a cota do Dify e pode agir fora daqui, se o app agir.

Em um app sem chave, **Usar no agent-vision** abre a confirmação com o que muda e, confirmada, cria uma
chave da Service API pelo console, guarda-a no cofre como `dify/app-<id>/api-key` e liga o app a ela
(também precisa do login do console). Um login do console recusado não é repetido com
os mesmos dados; se o Dify bloquear novas tentativas (429), o agent-vision espera 15 minutos.

## Usar um app num workflow

No workflow (`<projeto>/.agent-vision/workflows/<nome>.yaml`), um passo `type: dify` roda o app publicado
pela Service API. O passo roda no daemon, sem abrir tarefa, então o daemon precisa estar no ar; workflow
de projeto alterado precisa da aprovação do conteúdo atual na tela **Aprovações**.

```yaml
version: 3
name: resumir-dia
title: Resumo do dia
inputs:
  - id: texto
    prompt: Texto do dia
    required: true
steps:
  - id: resumo
    type: dify
    app: app-1
    app_version: wf-1
    timeout: 2m
    inputs:
      texto: "{{ inputs.texto }}"
    outputs:
      resumo:
        type: text
        from: outputs.resumo
  - id: publicar
    agent: claude
    prompt: "Use este resumo: {{ steps.resumo.outputs.resumo }}"
```

- `app`: o id do app no Dify. O `type: dify` também pode ser omitido quando o passo tem `app:`.
- `inputs`: as entradas do app, por nome de variável (até 50): texto (com referências como
  `{{ inputs.texto }}`) ou número/booleano. Uma referência sozinha entra com o tipo do valor; texto montado
  vira texto. Veja as entradas do app em **Detalhes** na tela Dify ou com `dify_apps`.
- `outputs`: as saídas que o passo entrega aos seguintes, com `type` e `from: outputs.<campo>` (sem
  `from`, lê `outputs.<nome>`). O passo guarda o JSON `{outputs, app_version, dify_run}`; em texto, as
  saídas do app em JSON.
- `app_version` (opcional): o id da versão publicada que o app precisa ter (aparece em **Versão
  publicada**, no detalhe do app). Outra versão, ou o Dify sem informar a versão, falha o passo. Sem
  `app_version`, o passo roda e só avisa quando a versão muda em relação à última execução bem-sucedida do
  mesmo passo.
- `timeout` (opcional): o prazo da chamada, padrão 120 s, até 1 h. Vencido, o passo falha; a execução no
  Dify segue.

As saídas vêm de fora: são tratadas como dado, passam pelo filtro de segredos e têm teto. Uma chamada
interrompida pelo reinício do daemon falha o passo com aviso para rodar de novo ou retomar a execução.

## Chamar pelo MCP

As ferramentas do Dify **só aparecem com o Dify configurado** (ligado e com endereço). A chave de cada app
fica no cofre e nunca aparece nas respostas; a ferramenta exige que o app tenha chave.

- `dify_apps`: lista os apps (id, nome, modo e `has_key`). Com `app`, mostra o detalhe: as entradas do
  formulário, as saídas do workflow publicado e a versão publicada. Só lê.
- `dify_run`: roda um app com `app` (obrigatório), `inputs` (objeto `{variável: valor}`, até 256 KiB) e
  `timeout_seconds` (padrão 50 s, máximo 300 s). Devolve o estado, as saídas, o `run_id`, a versão, o
  tempo, os tokens e os nós executados. Erros do Dify (entrada faltando, cota do modelo, nó que quebrou)
  voltam como erro da ferramenta com a mensagem dele. As saídas passam pelo filtro de segredos e são
  cortadas em 30 000 caracteres. Prazo vencido falha a chamada; o app segue rodando no Dify.
- `dify_propose_import`: só em tarefas (não nas sessões do terminal), porque abre uma pendência; veja
  [Proposta de importação](#proposta-de-importação-por-pendência).

`dify_run` fica de fora das tarefas só leitura (o app pode agir fora daqui). As sessões do terminal
(`av mcp`) recebem `dify_apps` e `dify_run`. O app roda no Dify do usuário e pode gastar a cota dos
modelos dele. Os campos e as descrições estão em [Ferramentas MCP](../../referencia/mcp.md#dify).

## Gatilho de entrada (`on: dify`)

Um workflow de projeto pode declarar `on: dify`: o Dify chama o agent-vision e o workflow roda com as
entradas montadas do evento.

### No workflow

```yaml
version: 3
name: pr-aberto
inputs:
  - id: numero
    required: true
on:
  dify:
    id: pr-aberto
    inputs:
      numero: "{{ event.pr.number }}"
    wait: 30s
    max_permission: read-only
steps:
  - id: resumir
    type: reduce
    op: template
    template: "PR {{ inputs.numero }}"
```

- `id`: o id do gatilho, que vai na URL (minúsculas, dígitos e `-`, começando por letra ou dígito, até 64
  caracteres). Use um id único: o mesmo id em mais de um workflow (ou já ligado em outro projeto) impede
  ligar. `on:` pode trazer um gatilho em mapa ou uma lista (até 8 no arquivo).
- `inputs`: o mapa de entradas do workflow para campos do evento, `{{ event.<caminho> }}`, um só por
  valor. O caminho tem pedaços de letras, dígitos, `_` e `-` separados por `.` (um número anda numa lista,
  como `event.itens.0`). Só entram entradas declaradas em `inputs` que não sejam `type: path`; toda
  entrada obrigatória sem `default` precisa vir do evento.
- `wait` (opcional): quanto o disparo espera a execução terminar antes de responder, até 300 s. Sem ele,
  responde assim que a execução nasce.
- `max_permission`: o teto de autonomia do disparo (`read-only` por padrão, `edit` ou `unattended`). Um
  passo de agent acima dele faz o disparo ser recusado.
- O gatilho só vale em workflow de projeto, não no global.

O workflow, o mapa e `max_permission` entram na aprovação por conteúdo: editar qualquer um deles pede
aprovação de novo e, até lá, o gatilho responde `403` (`needs_approval`). O mesmo acontece se um passo de
agent pedir autonomia acima de `max_permission` (`403`, `over_ceiling`).

### Ligar o gatilho

O bloco **Gatilhos** da tela **Dify** lista os gatilhos declarados nos workflows dos projetos, com o
projeto, o workflow, as entradas mapeadas, o teto e o `wait`, e o listener.

- **Ligar** gera um token próprio do gatilho, guarda-o no cofre (`dify/hook-<hash>/token`, derivado do
  projeto e do id) e sobe o listener se ele não estiver no ar. O token é mostrado **uma vez só**, num
  diálogo com os endereços e um exemplo de chamada; feche só depois de copiar. **Trocar token** invalida o
  anterior na hora e mostra o novo uma vez; **Desligar** apaga o token do cofre e, se era o último gatilho
  ligado, derruba o listener.
- O gatilho ligado cujo workflow não declara mais o gatilho fica **órfão**: só dá para desligar, o que
  apaga o token. O mesmo id em mais de um workflow aparece com o problema e não deixa ligar.
- Cada gatilho mostra o **último disparo** (hora, código HTTP, execução aberta ou motivo), ou que nunca foi
  chamado.
- **Disparos recentes** mostra os últimos 100 (gatilho, IP, hora, código HTTP, execução aberta ou motivo)
  e quantos foram recusados pelo limite por hora desde a subida do daemon. O token nunca aparece na
  listagem.
- Ligar, trocar e desligar são só do token mestre ([API REST](../../referencia/api-rest.md#dify)); nenhuma
  resposta devolve segredo, exceto o token recém-gerado ao ligar ou trocar.

### O endereço que o Dify em Docker alcança

O listener dos gatilhos é um servidor à parte da API, desligado por padrão: só sobe com pelo menos um
gatilho ligado. O endereço é `AV_DIFY_HOOKS_ADDR` (padrão `127.0.0.1:7318`) e só aceita loopback ou IP
privado (10/8, 172.16/12, 192.168/16, `::1`, `fc00::/7`), **nunca `0.0.0.0`** nem a porta da API (7317).
Valor que não é `IP:porta` impede a subida do daemon; endereço fora da regra deixa o listener parado e a
tela mostra o erro. Ele tem uma rota só e não reconhece o token mestre; essa é a exceção registrada em
[Segurança](../../conceitos/seguranca.md).

A tela mostra o endereço configurado, o endereço em que está ouvindo, o estado e o endereço para o Dify em
Docker:

- **Windows** (Docker Desktop): com o listener no loopback, o contêiner alcança pelo `host.docker.internal`
  — `http://host.docker.internal:7318/hooks/v1/<id>`. A tela mostra esse endereço.
- **Linux**: o contêiner não alcança o loopback. Ponha `AV_DIFY_HOOKS_ADDR` num IP privado que o contêiner
  alcance — em geral o gateway da rede do Docker (`172.17.0.1:7318`) ou o IP privado da máquina (como
  `192.168.0.10:7318`) — e use `http://<esse-ip>:<porta>/hooks/v1/<id>`. No compose do Dify,
  `extra_hosts: ["host.docker.internal:host-gateway"]` aponta `host.docker.internal` para o gateway; aí o
  listener precisa ouvir nesse IP. No Linux com o listener no loopback, a tela mostra a dica em vez do
  endereço Docker.
- Com o listener já num IP privado, o endereço para o Dify em Docker é o próprio IP. O endereço e os
  limites também estão em [Ambiente](../../referencia/ambiente.md#listener-dos-gatilhos-do-dify).

### A chamada, o token e os limites

Só existe `POST /hooks/v1/<id>` (outro caminho ou método responde `404`; o listener não tem a API). O
pedido leva `Authorization: Bearer <token>` e `Content-Type: application/json`; o corpo é **um objeto
JSON** com os campos que o mapa do gatilho usa:

```sh
curl -X POST http://host.docker.internal:7318/hooks/v1/pr-aberto \
  -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json" \
  -d '{"pr":{"number":42}}'
```

O valor de `event.*` vira o texto da entrada: texto como está, número e booleano viram texto, lista e
objeto viram JSON. Campo ausente ou `null`, ou valor acima de 64 KiB, é recusado (`400`,
`invalid_event`).

Regras e limites:

- **Token do gatilho:** ausente, errado ou id desconhecido respondem `401` (`não autorizado`, com
  `WWW-Authenticate: Bearer`) sem dizer o que falhou; o token mestre também é recusado. A comparação é em
  tempo constante.
- **Corpo e cabeçalhos:** corpo de até 1 MiB (acima, `413`), `Content-Type` `application/json` (outro,
  `415`) e um só objeto JSON (lista ou outro, `400`). Cabeçalhos em até 5 s e corpo em até 10 s (`408` se
  o corpo não chega); até 32 conexões ao mesmo tempo, uma requisição por conexão (a resposta fecha a
  conexão).
- **Origem:** só IP de loopback ou privado (`403` fora); o IP é o da conexão, cabeçalho de proxy não conta.
  Pedido com `Origin` (navegador) é recusado com `403` mesmo com token válido.
- **Teto por hora:** 30 pedidos por IP e 300 no total, na janela móvel de uma hora; acima disso, `429`
  (`rate_limited`) com `Retry-After: 3600`. O teto vale antes do token; os recusados entram no contador
  exibido na tela.

Respostas:

| Código | Quando |
| ------ | ------ |
| `200` | Com `wait`, a execução terminou: `{run_id, status, error?, output?}`. Se deu certo, `output` traz a saída do último passo que terminou bem: `{step, text, truncated}` e, quando ela é JSON tipado, `outputs`. Saída e erro passam pelo filtro de segredos e têm teto de 8000 caracteres. |
| `202` | Sem `wait`, assim que a execução nasce: `{run_id, status}`. Com `wait`, quando o prazo vence ou a execução para esperando uma pessoa: o estado de agora. |
| `400` | Evento inválido (não é objeto JSON, campo mapeado ausente ou `null`, valor grande demais) ou workflow com problema de validação. `code`: `invalid_event` ou `invalid`. |
| `401` | Token ausente, errado ou id desconhecido (`unauthorized`). |
| `403` | Origem fora da rede local (`forbidden`), pedido de navegador com `Origin` (`browser`), workflow sem aprovação do conteúdo atual (`needs_approval`) ou passo acima de `max_permission` (`over_ceiling`). |
| `404` | Caminho ou método fora de `POST /hooks/v1/<id>`, ou id em formato inválido (`not_found`). |
| `408` | O corpo não chegou em 10 s (`timeout`). |
| `409` | O workflow do gatilho sumiu, mudou de projeto, não declara mais o gatilho ou tem erros (`trigger_gone`). |
| `413` | Corpo acima de 1 MiB (`too_large`). |
| `415` | `Content-Type` que não é `application/json` (`json_only`). |
| `429` | Acima do teto por hora (`rate_limited`), com `Retry-After: 3600`. |
| `500` | A execução não abriu (`failed`). |

Vencer o `wait` ou o cliente fechar a conexão **não cancela** a execução: ela segue no daemon e aparece nas
execuções dos workflows.

## Proposta de importação por pendência

Numa tarefa, a ferramenta `dify_propose_import` propõe ao usuário importar um app a partir de um DSL do
Dify (o YAML que o Dify exporta, com `kind: app`). Ela **não fala com o Dify nem importa nada**: confere o
texto, grava uma cópia e abre uma pendência na tela **Decisões**. A ferramenta não existe nas sessões do
terminal.

O DSL é conferido antes: até 1 MiB, um só documento YAML que seja um objeto, `kind: app`, `app.name`
presente, `app.mode` entre `workflow`, `advanced-chat`, `chat`, `agent-chat` e `completion`, e variável de
ambiente secreta sem valor (valor em variável secreta é recusado). O resumo mostrado traz nome, modo,
descrição, número e tipos de nós, entradas, saídas, se usa modelo e quais, o que sai do Dify (ferramentas,
pedidos HTTP, plugins), se usa código e o SHA-256.

O texto exato é gravado em `<dados>/dify/proposals/<nome>-<hash>.yml`, na pasta de dados do daemon (fora
do projeto, sem seguir link). Propor o mesmo DSL de novo (mesmo hash) devolve a pendência que já existe.

A pendência tem título `Importar o app «Nome» no Dify?`, o resumo com o hash, o caminho do arquivo e o
motivo informado pela tarefa, e duas opções: **Importar no Dify** (A, recomendada) e **Não importar** (B),
sem texto livre. A resposta é do usuário na tela **Decisões**; a tarefa só vê o número da pendência e o
resultado com `pending_status`.

- Só a resposta **A** importa: o daemon relê o arquivo, confere o SHA-256 (arquivo trocado é recusado e
  nada é importado), importa pelo console do Dify (`/apps/imports`) exatamente o texto conferido e grava o
  resultado na pendência. O app nasce **sem publicar**; se o Dify pedir confirmação da versão do DSL, o
  agent-vision confirma uma vez.
- Sem o login do console na tela Dify, o resultado diz o que falta e nada é importado.
- Resposta diferente de A grava «não importado» depois da janela de correção (2 minutos); cancelar a
  pendência não grava nada. Corrigir a resposta para A dentro da janela ainda importa; depois de importado,
  corrigir não desfaz a importação.
- O arquivo da proposta fica na pasta do daemon, mesmo quando a resposta não importa.

## API e por dentro

As rotas `/api/dify/*` (ligação, teste, apps, «Usar no agent-vision» e gatilhos: listar, ligar, trocar o
token, desligar) são só do token mestre e estão em [API REST](../../referencia/api-rest.md#dify), com os
códigos de erro. `GET /api/system` mostra o endereço do listener em `dify_hooks_addr`.

O core não tem rede: o passo `dify` e o gatilho `on: dify` só descrevem o formato no workflow; o cliente
HTTP do Dify, o cofre, as ferramentas MCP, a proposta e o listener ficam no daemon
(`crates/daemon/src/dify/`). A única escuta fora do loopback é o listener de gatilhos, em endereço local
ou privado, e expor a entrada não expõe a API ([Segurança](../../conceitos/seguranca.md)).
