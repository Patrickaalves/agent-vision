# 0039. Cofre de segredos no chaveiro do sistema

- **Data:** 2026-12-14
- **Estado:** aceita (revisa em parte a [0005](0005-core-sem-rede.md))

## Contexto

A [0005](0005-core-sem-rede.md) diz que o daemon não guarda tokens de terceiros, e a
[0013](0013-conexoes-e-skills-no-daemon.md) levou a regra às conexões: a credencial é uma **referência**, uma
variável de ambiente do daemon ou um comando que imprime o valor. Funciona para quem já tem o segredo num
gerenciador com CLI (`gh auth token`, `pass`, `op`). Para o resto, custa caro:

- **Variável de ambiente:** exportar e reiniciar o daemon a cada token novo ou renovado, e o valor passa a viver
  no ambiente de um processo que abre outros processos.
- **Comando:** exige um gerenciador instalado e configurado só para isso.
- **Sem saída:** quem tem uma chave de API e nenhum dos dois não tem onde pô-la sem editar o ambiente do sistema.

A regra também nunca foi absoluta. Três chaves já ficam em arquivos `0600` na pasta `<dados>/secrets/`, ao lado do
banco e fora dele: a do narrador do mural (`live-narration.key`), a do resumo do diário (`summary.key`,
[0014](0014-diario-falas-gravadas-e-resumos-sob-demanda.md)) e a dos benchmarks (`artificial-analysis.key`). Cada
uma é uma exceção escrita à mão, com o próprio arquivo, a própria rota e a própria regra de "presa ao host". O
recurso seguinte que precisar de um segredo (fontes da loja de apps, Dify, passos de workflow que chamam um
serviço) teria de abrir uma quarta, quinta, sexta exceção.

Os dois sistemas que o agent-vision suporta ([0027](0027-linux-e-windows-nativos.md)) já têm um lugar para isso, que
pertence ao sistema operacional e fica atrás do login da pessoa: o Credential Manager do Windows e o Secret
Service do Linux (GNOME Keyring, KWallet).

## Decisão

1. **O valor do segredo mora no chaveiro do sistema**, acessado pelo crate `keyring` (dependência nova do
   **daemon**, com os backends nativos dos dois sistemas; a versão é a estável da hora da implementação). Cada
   segredo é uma entrada com serviço `agent-vision` e o nome do segredo como usuário da entrada. O core não
   depende do chaveiro e segue testável sem ele.
2. **`CredentialSource::Vault { name }` é o terceiro tipo de credencial**, ao lado de `Env` e `Command`. O
   `credentials.rs` do daemon o resolve na hora de usar, com o mesmo cache em memória e a mesma invalidação por
   401/403 do comando. Onde o texto aceita uma referência, `vault:<nome>` é a forma escrita.
3. **O banco guarda só nomes.** A tabela `vault_names` (nome e data de criação) existe porque o chaveiro não sabe
   listar o que o `agent-vision` pôs nele. Ela diz "que nomes existem"; se um nome está **definido** quem responde é
   o chaveiro. Um nome citado por uma conexão e sem valor aparece como faltando, e um nome na tabela sem entrada
   no chaveiro (ele foi apagado por fora) também.
4. **Nome válido:** `^[A-Za-z][A-Za-z0-9_-]{0,63}$`, ou escopado `<fonte>/<app>/<nome>` (cada parte nessa forma),
   para os segredos que um app instalado declara sem colidir com os do usuário.
5. **Sem chaveiro, vale a variável da pessoa, nunca um arquivo.** Quando o sistema não tem chaveiro disponível
   (Linux sem Secret Service, servidor sem sessão gráfica), a leitura cai em `AV_VAULT_<NOME>`: o nome em
   maiúsculas, com `/` e `-` trocados por `_`, definida por quem sobe o daemon. Nesse modo o cofre **só lê**: definir
   um valor pelo app é recusado com uma mensagem que diz isso e aponta a variável. O daemon não grava o valor em
   arquivo, cifrado ou não, nem em banco. Um chaveiro que existe e não tem a entrada é erro de "não definido", e
   não cai na variável.
6. **O valor nunca volta e nunca passa por onde se registra:** não vai para log, banco, argv, evento, resposta da
   API, bundle, exportação nem para o `Debug` de um tipo (a regra da [0013](0013-conexoes-e-skills-no-daemon.md),
   agora com um lugar onde o valor é guardado). Ele entra por uma rota só e sai só para o destino da credencial
   (cabeçalho ou variável do processo).
7. **Só o token mestre mexe no cofre.** As rotas `/api/vault*` (listar nomes com os usos, definir ou trocar,
   apagar) ficam sem linha na tabela de escopos: tokens com escopo, plugins e o MCP das tarefas não as alcançam, e
   nenhuma ferramenta do agent lê ou grava segredo. Definir exige o nome digitado de novo (`confirm_name`) e apagar
   devolve onde o nome era usado.

## O que esta decisão revisa da 0005

A 0005 tem duas frases, e só uma muda:

- **Continua valendo:** o core não faz rede. O que precisa dela fica no daemon, ou nas CLIs `gh` e `az`, que já
  têm o login e cujo token não vai para o cofre. Nada aqui põe rede no core nem um cliente de chaveiro nele.
- **Muda:** "o daemon não guarda tokens". A regra passa a ser: **o daemon não guarda o valor de um segredo em
  banco nem em arquivo; o valor que a pessoa entrega ao agent-vision vai para o chaveiro do sistema, e qualquer
  outra credencial segue como referência** (variável, comando ou nome do cofre). O chaveiro é o único lugar novo
  onde um valor pode ficar, e ele é do sistema operacional, não do daemon.
- **Não muda, e não cresce:** as três chaves em `<dados>/secrets/` continuam como estão (a 0014 e
  `docs/conceitos/seguranca.md` as descrevem). A exceção deixa de ser o caminho para um segredo novo: nenhum
  arquivo novo entra em `secrets/`. Levar essas três para o cofre é opcional e fica para uma etapa posterior.

## Alternativas descartadas

- **Arquivo cifrado em `<dados>/secrets/`.** A chave que o decifra teria de ficar em algum lugar da mesma máquina,
  acessível ao daemon: o segredo mudaria de nome, não de lugar. E a pasta de dados é a que se copia, faz backup e
  anexa a um relato de problema.
- **Uma coluna no SQLite, cifrada ou não.** O banco entra em backup, em exportação e em cópias de depuração, e é o
  que a 0005 quis manter sem credenciais.
- **Só variável e comando, como hoje.** Não resolve quem não tem gerenciador de senhas, e mantém o reinício do
  daemon a cada token novo.
- **Chamar `secret-tool` ou `cmdkey`.** Dependeria de um binário diferente por sistema, abriria um processo para
  cada leitura e passaria o valor por argv ou saída de comando.
- **Prova de presença (WebAuthn) para definir e apagar.** Fica fora da primeira versão: o token mestre e a
  confirmação do nome já impedem o engano, e a presença física não protege de quem tem o token mestre.

## Consequências

- **O chaveiro não isola de quem roda como a mesma pessoa.** Com o chaveiro destravado, um programa da mesma conta,
  incluindo a CLI de um agent com acesso a shell, pode pedir as entradas ao sistema. O ganho é tirar o valor do
  banco, dos arquivos de dados, dos backups, dos bundles, dos logs e das respostas da API, que é onde ele
  vazava; o que um agent pode fazer continua sendo da autonomia e do sandbox, como no resto do agent-vision.
- **A variável `AV_VAULT_<NOME>` é a alternativa, não o caminho recomendado.** Ela vive no ambiente do daemon e,
  como qualquer variável dele, é herdada pelos processos que ele abre. Cada `AV_*` nova entra em
  `docs/referencia/ambiente.md`.
- **Linux sem Secret Service** (servidor, WSL, sessão sem D-Bus) fica no modo só leitura da decisão 5, com a
  mensagem dizendo o que fazer. Windows e Linux com Secret Service não precisam de nada além do app.
- **O banco e o chaveiro podem divergir** (banco apagado, entrada removida pelo gerenciador do sistema). Por isso o
  "definido" vem do chaveiro, e um nome sem valor aparece como faltando em vez de sumir.
- **Trocar ou apagar um valor invalida o cache** do daemon para aquele nome; o próximo uso lê o chaveiro de novo.
- **Cada recurso novo que precisa de segredo cita um nome do cofre**, em vez de inventar um arquivo e uma rota.
  A função que lista os usos de um nome (`uses()`) é estendida por eles, e o painel "Cofre" das Configurações
  mostra de uma vez o que está definido, o que usa cada nome e o que falta.
- **Uma dependência a mais no daemon.** A escolha dos backends do `keyring` deve evitar exigir bibliotecas do
  sistema que o CI e o pacote do Linux ainda não tenham; se não der, a exigência entra em
  `docs/comecar/instalacao.md`. O core, e com ele a regra "sem rede", não muda.
