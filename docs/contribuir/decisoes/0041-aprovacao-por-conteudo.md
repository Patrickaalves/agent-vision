# 0041. Aprovação por conteúdo para workflows e apps

- **Estado:** aceita
- **Data:** 2026-12-14
- Generaliza para arquivos o resumo SHA-256 que a [0011](0011-plugins-fora-do-processo-e-identidades.md) já exige
  dos plugins.

## Contexto

Os plugins não rodam nada antes de o usuário aprovar: a aprovação guarda o resumo SHA-256 da pasta
(`plugins/digest.rs`), o hospedeiro compara esse resumo a cada reconciliação e, mudou um byte, o plugin volta a
`needs_approval` ([0011](0011-plugins-fora-do-processo-e-identidades.md)). Isso vale para uma pasta que
roda um programa. Os workflows ([0042](0042-workflows-nativos.md)) e os apps da loja
([0043](0043-loja-de-apps.md)) são arquivos que não têm programa nenhum, mas dizem a agents com acesso ao disco o
que fazer, em qual CLI, com qual autonomia. Um workflow que veio num repositório clonado, ou numa fonte de
loja, é conteúdo de outra pessoa: se bastasse abri-lo para ele rodar, clonar um repositório seria o mesmo que
executá-lo.

Quatro fatos do sistema pesam na decisão:

- **O mesmo repositório aparece em várias pastas.** Cada tarefa isolada roda numa worktree
  ([0004](0004-libgit2-em-vez-do-binario-git.md)), e o arquivo aprovado no repositório principal está lá também.
  Uma aprovação por pasta pediria tudo de novo a cada tarefa.
- **O preset não está no arquivo.** O workflow escolhe o passo, mas a autonomia vem do preset, que o usuário edita
  por motivos legítimos ([0006](0006-tarefa-copia-preset-no-envio.md)). Pôr o preset no hash faria cada ajuste dele
  invalidar todo workflow; deixá-lo de fora faria editar o preset ampliar o que um workflow já aprovado pode fazer.
- **Um agent com autonomia de escrita edita arquivos do projeto**, inclusive o workflow que ele mesmo vai
  executar, e nunca pode ser quem aprova ([0011](0011-plugins-fora-do-processo-e-identidades.md)).
- **No Windows, que roda nativo ([0027](0027-linux-e-windows-nativos.md)), o checkout costuma trocar o fim de
  linha.** O mesmo arquivo, com o mesmo texto, não pode mudar de hash por isso.

## Decisão

**Nada que um arquivo de fora traga age antes de o usuário aprovar aquele conteúdo exato, e o que o conteúdo
aprovado pode conceder é limitado por um teto de autonomia que ele mesmo declara.**

1. **O que se aprova é o conteúdo.** O hash é o SHA-256 dos bytes do arquivo, com o fim de linha normalizado
   (`\r\n` e `\r` viram `\n`) antes de calcular, no mesmo formato `sha256:<64 hex>` do resumo dos plugins. Não há
   lista de campos cosméticos: qualquer outro byte invalida a aprovação, e um campo só ganha esse tratamento por
   uma decisão nova. Revogar também invalida. Para `app` e `source`, quem calcula o hash é o plano de instalação
   ([0043](0043-loja-de-apps.md)); a regra daqui é a mesma, e o portão só compara.
2. **O escopo é o repositório, pela pasta comum do git.** A aprovação grava `repo_key`, a pasta comum do
   repositório (a `commondir` da `git2`, canônica por `av_core::paths`), que é a mesma na pasta principal e em toda
   worktree dela. Aprovar numa vale nas outras, desde que o conteúdo seja igual. O escopo `folder` guarda o
   caminho da pasta e vale só nela; é também o que sobra para uma pasta que não é repositório.
3. **A política é do projeto: `ask`, `never` ou `always`.** `ask` (o padrão) exige a aprovação do conteúdo;
   `never` recusa todo workflow e app do projeto, mesmo aprovado antes; `always` dispensa a aprovação e é uma
   escolha explícita do usuário, que a tela mostra com aviso. O workflow da pasta de dados do usuário (o global)
   é confiável por padrão: quem o pôs ali é o próprio usuário. Mudar a política é ação do token mestre. Nenhuma
   política dispensa o teto do item 4.
4. **O workflow declara o teto de autonomia de cada passo, e a execução limita o preset a ele.** A autonomia que a
   tarefa do passo recebe é a menor entre a do preset (copiada no envio) e o teto declarado, na ordem
   `read_only` < `edit` < `full`; `ask` conta como `edit` (`Autonomy::unattended`,
   [0028](0028-sessao-viva-do-claude-code.md)). O teto só reduz: um preset mais restrito que ele continua como está. Como o teto faz parte do arquivo, ampliá-lo
   muda o hash e pede nova aprovação; o preset fica fora do hash, e editá-lo nunca passa do que foi aprovado. O
   passo sem teto escrito recebe o padrão que a [0042](0042-workflows-nativos.md) define, que não pode ser
   maior que `edit`.
5. **Há um portão só: `approval_check(kind, subject, hash)`.** `kind` é `workflow`, `app` ou `source`; `subject`, o
   caminho relativo ao projeto ou o id. O daemon chama o portão antes de executar um workflow, antes de instalar
   um app e antes de cada passo novo; quem executa usa os mesmos bytes que conferiu (lê uma vez, confere o hash
   e executa o que leu), e o arquivo do projeto é lido sem seguir link simbólico. Aprovado exige uma aprovação
   com o mesmo `kind`, `subject`, escopo e hash, e sem `revoked_at`. O resultado é aprovado, pendente (nunca
   aprovado, ou aprovado com outro hash), revogado ou recusado pela política.
6. **A aprovação é um registro que não se apaga.** A tabela `approvals`, com o objeto em JSON na coluna `data`
   ([0002](0002-sqlite-com-json-na-coluna-data.md)), guarda `kind`, `subject`, `scope`, `repo_key`, `sha256`,
   `approved_at`, `revoked_at` e `summary`, o texto que a pessoa viu ao aprovar: passos, CLIs e autonomia máxima,
   escritas declaradas e os segredos pedidos, só pelo nome. Revogar preenche `revoked_at` e vale a partir do
   próximo passo a começar; o passo em andamento termina, e cancelar a execução é outra ação do usuário.
7. **Só o token mestre aprova.** As rotas são `GET /api/approvals`, `GET /api/approvals/{id}/summary`,
   `POST /api/approvals/approve` (`{hash, confirm}`) e `POST /api/approvals/{id}/revoke`, todas fora da tabela de
   escopos: token com escopo e plugin recebem `403`. Não há ferramenta MCP para aprovar, e o token da tarefa só
   chega a `/mcp/{id}`. O `hash` é o que a prévia mostrou; se o conteúdo atual já é outro, a resposta é `409` e
   nada é gravado. O `confirm` é a confirmação explícita da pessoa: `true` para `workflow`, e o `subject` digitado
   para `app` e `source`.
8. **O agent só grava rascunho.** O que um agent escreve vai para a pasta `drafts` e nunca executa. Adotar o
   rascunho e aprovar o conteúdo adotado são dois cliques da pessoa.
9. **Os plugins continuam no registro deles.** O estado `needs_approval` e o resumo da pasta seguem em
   `settings` (`plugin:<id>`), e aprovar um plugin segue o caminho atual, com as permissões que ele pede. A tela de
   Aprovações junta tudo e mostra os plugins que esperam aprovação, com o link para o painel de plugins. A regra é a
   mesma nos dois: o que roda é o conteúdo aprovado, comparado na hora de agir.

## Alternativas descartadas

- **Aprovar pelo caminho ou pelo nome.** A edição posterior herdaria a aprovação, e é a edição que o agent faz.
- **Aprovar as permissões em vez do conteúdo** (atualização que não aumenta o que foi pedido entra sozinha). O
  agent tem shell: o que um passo pode fazer depende do texto do prompt, e nenhuma lista declarada o aplica. É o
  mesmo argumento da [0011](0011-plugins-fora-do-processo-e-identidades.md) contra permissão que nada impõe.
- **Pôr o preset no hash.** Cada ajuste de modelo, esforço ou instruções invalidaria todos os workflows; o teto
  de autonomia dá a garantia sem isso.
- **Escopo por projeto cadastrado, ou só por pasta.** Cada tarefa isolada pediria a aprovação de novo. A pasta
  comum do git deixa a worktree herdar, e um clone novo, que é outro repositório, não herda.
- **Guardar as aprovações num arquivo do repositório.** Um agent com escrita no projeto editaria o arquivo que o
  liberaria. As aprovações ficam no banco do daemon.
- **Deixar o agent aprovar, ou propor e aprovar pelo MCP.** Desfaz a garantia: quem escreve o workflow
  aprovaria o próprio workflow.

## Consequências

- **Toda edição do arquivo pede nova aprovação**, até a de um comentário. É o preço de não haver lista de
  campos cosméticos; a tela mostra o resumo atual para a decisão ser rápida.
- **O fim de linha não conta, e o resto sim:** o checkout com `autocrlf` no Windows não invalida nada, mas
  espaço, ordem de chaves e codificação invalidam.
- **A aprovação é do conteúdo, não de quem o escreveu.** Como o resumo dos plugins, o hash diz que o arquivo é o
  que foi aprovado, e não quem o fez.
- **Um agent que edita o workflow na própria worktree muda o hash dessa pasta.** O conteúdo editado fica
  pendente; o aprovado no repositório continua valendo onde o arquivo não mudou.
- **Mover ou clonar de novo o repositório** muda a `repo_key` e pede a aprovação de novo, e o mesmo vale ao
  trocar entre `repo` e `folder`.
- **O teto não é um sandbox.** Limita a autonomia da tarefa (`read_only`, `edit`, `full`); um passo `edit` ainda
  escreve na worktree. O hash cobre o arquivo, não o que o agent lê durante a execução.
- **O token mestre continua legível por um agent com escrita**, como já diz a
  [0011](0011-plugins-fora-do-processo-e-identidades.md). A aprovação protege de um workflow que chega de fora,
  e não de um agent com autonomia total, que já roda como o usuário.
- **Banco e rotas:** a tabela `approvals` nasce em `CREATE TABLE IF NOT EXISTS`, e o banco que já existe continua
  abrindo. As quatro rotas entram em `docs/referencia/api-rest.md` e ficam fora da tabela de escopos
  (`scopes.rs`), com o teste de que token com escopo e plugin recebem `403`.
- **Plataformas:** o hash e a `commondir` são os mesmos no Linux e no Windows. Plugins seguem bloqueados no
  Windows ([0027](0027-linux-e-windows-nativos.md)), mas workflows e apps declarativos passam pelo mesmo portão.
- **Fica para depois:** "testar uma vez" sem aprovar, e uma lista de campos cosméticos, se o uso mostrar que
  vale uma.
