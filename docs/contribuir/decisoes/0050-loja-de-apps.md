# 0050. Loja de apps declarativos

- **Data:** 2026-12-14
- **Estado:** aceita

## Contexto

O agent-vision já instala conteúdo de fora, mas só de dois jeitos: o catálogo oficial de plugins, embutido no
build, com SHA-256 por arquivo e aprovação separada da execução
([0011](0011-plugins-fora-do-processo-e-identidades.md)), e o bundle, que importa presets, conexões e skills
([0013](0013-conexoes-e-skills-no-daemon.md)). Plugin é código de terceiro e depende do sandbox, que só existe
no Linux ([0027](0027-linux-e-windows-nativos.md)); por isso não resolve o que é só configuração: um conjunto
de skills, presets, conexões, modelos, workflows e guias de ferramenta ainda é montado à mão.

Falta uma loja: fontes com níveis de confiança, um índice com SHA-256 por arquivo, um plano do que vem e do
que pede antes de gravar, registro do que foi instalado e remoção do que a loja criou. O conteúdo é de fora:
não pode ligar sozinho, nem executar código, nem apagar o que a pessoa editou.

O daemon já tem as peças para receber isso: o cofre para a autenticação das fontes, a aprovação por conteúdo
para workflows, a biblioteca de skills, o registro de conexões, a importação de bundle que já deixa o que vem
de arquivo desligado, e os jobs para operação longa ([0017](0017-operacoes-longas-como-jobs-e-tela-de-atividade.md)).
O core continua sem rede ([0005](0005-core-sem-rede.md)).

## Decisão

**Um app é um pacote declarativo, sem código executável: seus itens viram objetos que o agent-vision já tem,
e instalar um app nunca abre um processo nem amplia privilégio sozinho.** Plugin executável continua no
caminho atual ([0011](0011-plugins-fora-do-processo-e-identidades.md)): sandbox obrigatório, aprovação própria
e só Linux.

### Formato e mapeamento

O manifesto `app.yaml` traz `id`, `version` SemVer, `items`, `requires`, `permissions`, `secrets` (só os
nomes) e `config`. `requires` são dependências de outros apps, resolvidas pelo plano, que recusa ciclo;
`permissions` declara o que o app pede (inclusive o teto de autonomia); `config` não aceita campo secreto.
Campo desconhecido ou item de tipo não suportado é recusado com o motivo.

| Item do manifesto | Vira no agent-vision | Regra |
| --- | --- | --- |
| `skill` | skill em `<dados>/skills` ([0013](0013-conexoes-e-skills-no-daemon.md)) | cópia, sem link; não vale em lugar nenhum até o usuário marcar |
| `preset` | preset | autonomia nunca acima do teto do app |
| `role` | preset | mesmo destino e mesmo teto |
| `mcp` | conexão ([0013](0013-conexoes-e-skills-no-daemon.md)) | entra **desligada**, com o segredo só como `vault:<nome>` |
| `template` | modelo de tarefa | |
| `workflow` | workflow ([0049](0049-workflows-nativos.md)) | passa pela aprovação por conteúdo ([0048](0048-aprovacao-por-conteudo.md)) |
| `tool` | guia de instalação + `detect` (sonda fechada de versão) | nunca baixa nem executa instalador |
| `bundle` | resolve os membros no plano | cada membro segue a própria linha da tabela |
| `plugin` | caminho atual de plugins ([0011](0011-plugins-fora-do-processo-e-identidades.md)) | só Linux, aprovação própria; não é instalado pela loja |
| `screen`, `connector` | fora na v1 | recusados com o motivo |

### Fontes

- **O catálogo oficial é embutido no build**, como o dos plugins: cada arquivo tem SHA-256 conferido na
  compilação e a lista não usa rede.
- **Fonte remota** é uma URL `https` ou uma pasta local ou de rede, com um `index.yaml` (contrato 1, apps e
  versões, manifesto, tamanho e SHA-256 de cada arquivo). A autenticação é um nome do cofre
  ([0046](0046-cofre-no-chaveiro-do-sistema.md)); o cabeçalho de autorização é retirado quando um
  redirecionamento muda de host.
- **Níveis de confiança:** `community`, `trusted` e `official`, mostrados no app e definidos por fonte. Fonte
  nova entra como `community`. Só o token mestre cadastra, remove ou muda o nível de uma fonte.
- **Busca e cache no daemon** (`<dados>/apps/cache`), por hash e `ETag`, com prazo e teto de tamanho. O
  `index.yaml` e todo arquivo baixado são lidos como conteúdo não confiável: caminho relativo confinado (sem
  `..`, sem caminho absoluto e sem seguir link), e YAML com limite de tamanho e profundidade.
- **SHA-256 por arquivo é obrigatório.** Arquivo baixado que não confere com o índice aborta a leitura toda,
  sem gravar nada. A mesma versão de um app com outro hash vira o alerta **versão reescrita**.

### Plano, instalação e remoção

1. **`POST /api/apps/plan` devolve o plano:** resolve `requires`, baixa e confere os arquivos e lista o que
   vem, o que pede (permissões, config e segredos pelo nome) e o `plan_hash`.
2. **`POST /api/apps/install {plan_hash, typed_id}` exige o hash do plano e o id do app digitado pelo
   usuário.** Se o plano mudou desde que foi mostrado (outro hash, outra versão, outro conteúdo), responde
   `409` e pede um plano novo. Confirmação sem digitar o id é recusada.
3. **Grava em temporário e só fica de vez depois de conferir o hash.** Falha no meio não deixa item
   meio-instalado.
4. **O registro vai para a tabela `installed_apps`** (JSON na coluna `data`, [0002](0002-sqlite-com-json-na-coluna-data.md),
   num submódulo de `store/`): versão, hash do manifesto, origem, o que foi criado e o SHA-256 original de
   cada arquivo. Os tipos que vão para o app saem do ts-rs ([0003](0003-tipos-typescript-gerados-com-ts-rs.md)).
5. **Instalar e atualizar rodam como job** ([0017](0017-operacoes-longas-como-jobs-e-tela-de-atividade.md)):
   a rota confere o pedido antes de abrir o job e responde `202`; o andamento sai na Atividade, e o
   cancelamento para no próximo ponto seguro. Atualizar é outro plano, com as mesmas confirmações.
6. **Remover apaga só o que ainda tem o hash original.** Arquivo que a pessoa editou fica onde está, com o
   aviso no resultado; as conexões criadas pelo app são desligadas, as aprovações presas a ele são revogadas
   e o registro sai de `installed_apps`. O resto do que o usuário tinha não é tocado.

### No app

O item de menu **Apps** (`/apps`, carregado sob demanda como as demais telas) tem **Descobrir** (grade, busca
e filtros), **Instalados** e **Fontes**. O detalhe traz as abas Sobre, O que vem, O que pede, Versões e
Origem; o diálogo do plano pede o id digitado e mostra o progresso pelo job. O catálogo de plugins sai do
`<details>` das Configurações e passa a aparecer aqui, com o mesmo fluxo de aprovar e ligar ([0011](0011-plugins-fora-do-processo-e-identidades.md)).

### Segurança

- Nada vindo de fora age sozinho: skill não vale em lugar nenhum até marcar, conexão entra desligada, preset
  nasce com a autonomia limitada ao teto do app e workflow passa pela aprovação ([0048](0048-aprovacao-por-conteudo.md)).
- Segredo nunca entra no manifesto, no plano, no banco nem na resposta: só o nome no cofre.
- Escrever na loja (fontes, plano, instalar, remover, confiar) é só do token mestre. Leitura pode entrar na
  tabela de escopos para tokens com escopo.
- O app não executa código, então funciona no Windows sem sandbox; o que ele entrega ainda é texto que chega
  aos agents (skills, prompts, workflows), e por isso a aprovação e o teto de autonomia continuam valendo.

## Alternativas descartadas

- **Instalar plugins executáveis pela mesma loja.** Seria código de terceiro rodando, o que exige sandbox e
  deixa o Windows de fora; eles seguem o fluxo próprio da [0011](0011-plugins-fora-do-processo-e-identidades.md).
- **Reaproveitar o bundle como instalação.** O bundle não tem versão, origem, níveis, hash de plano nem
  registro para remover depois; ele continua sendo exportar e importar entre máquinas.
- **Gravar direto ao clicar, sem plano e sem id digitado.** O conteúdo da fonte pode mudar entre a tela e a
  gravação; o hash do plano mais a digitação amarram o consentimento ao conteúdo exato.
- **Deixar skill, conexão ou preset já ligados depois de instalar.** É conteúdo de fora e nada de fora liga
  sozinho ([0013](0013-conexoes-e-skills-no-daemon.md)); o usuário marca onde vale.
- **Baixar e rodar instalador para um item `tool`.** O item só traz o guia e uma sonda fechada de versão; o
  daemon nunca baixa nem executa instalador de terceiro.

## Consequências

- A loja funciona no Linux e no Windows e não precisa de sandbox nem de permissão nova de processo.
- Depende do cofre ([0046](0046-cofre-no-chaveiro-do-sistema.md)) para a autenticação das fontes, da
  aprovação ([0048](0048-aprovacao-por-conteudo.md)) para o item `workflow` e dos workflows
  ([0049](0049-workflows-nativos.md)) para esse mesmo item.
- A remoção é parcial de propósito: o que a pessoa editou continua no lugar e aparece no resultado. O
  registro saiu; reinstalar não apaga a edição sem passar por outro plano.
- O hash confere que o arquivo é o que o índice diz, não quem o fez: a confiança vem do nível da fonte e do
  hash fixado no índice. Por isso fonte nova entra como `community` e trocar a versão pelo mesmo número gera
  alerta.
- Instalar e atualizar levam o estado de job à Atividade; remover é local e curto, e vira job sem outra
  decisão se um dia demorar ([0017](0017-operacoes-longas-como-jobs-e-tela-de-atividade.md)).
- Rotas novas entram na tabela de escopos e em `docs/referencia/api-rest.md`; a variável do cache ou de teto
  que existir entra em `docs/referencia/ambiente.md`.
- **Fica para depois:** publicar (criar, empacotar, validar) e ferramenta de autoria de app, itens `screen` e
  `connector`, e telas declarativas.

## Atualização (2026-12-15): telas, atualizar e empacotar local

- **Item `screen`:** uma tela declarativa (`agent-vision/screen@1`) que a área **Telas de apps** desenha com um
  vocabulário fechado (`section`, `tabs`, `notice`, `text`, `steps`, `kv`, `table`, `copy`, `link`, `open`, `items`,
  `config`). A tela não executa nada: dados só do próprio arquivo, do registro do app e dos valores de `config` da
  instalação; texto só como texto, com `{{caminho}}` sem expressão; link só `https://` para um host de
  `permissions.network`; `open` só para um objeto que o app criou. O core confere no plano, o daemon confere de novo
  a cada leitura e o app repete a regra antes de desenhar. O registro guarda os valores de `config` e os hosts.
  Formulário que grava, ação que roda comando e dado lido de arquivo ficam de fora.
- **Atualizar:** é outro plano (`update: true`) com as mesmas confirmações. A versão instalada sai como na remoção
  (o que a pessoa editou fica) logo antes da nova entrar; um objeto editado que a versão nova traria com o mesmo nome
  faz o plano dar `409`.
- **Publicar, só o empacotar local:** monta um app com skills, presets, modelos e workflows daqui numa loja local
  (`<dados>/apps/local`), com o `index.yaml` refeito; versão empacotada não é reescrita e conexões não entram.
  Publicar em loja remota continua fora.
