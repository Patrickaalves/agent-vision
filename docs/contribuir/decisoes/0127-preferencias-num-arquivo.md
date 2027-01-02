# 0127. As preferências da interface moram num arquivo, gravado por quem serve a interface

- **Estado:** aceita (as preferências e a foto de fundo já usam o arquivo)
- **Data:** 2027-01-01
- **Complementa:** [0065](0065-escolha-de-execucao.md) (os padrões de execução continuam no daemon) e [0078](0078-canal-beta.md) (outro arquivo ao
  lado do banco)

## Contexto

Preferências somem, e o app instalado e o modo web (`pnpm dev`) mostram cada um as suas. Hoje elas moram no `localStorage`
(`av.settings`) e a foto de fundo no IndexedDB (`av.appearance`).

### Causas confirmadas

| Causa | Onde | Como foi confirmada |
| --- | --- | --- |
| Cada origem tem o próprio `localStorage` e IndexedDB. O app instalado é `http://tauri.localhost`, e o modo web, `http://localhost:1420`. | `app/src-tauri/src/main.rs:126`, `app/vite.config.ts:42`, `app/src/lib/user-settings.ts:439`, `app/src/lib/glass-wallpaper.ts:9` | Chrome com perfil descartável: gravar em `http://127.0.0.1:<porta>` e ler em `http://localhost:<porta>` devolve `null`. Até o nome do host, na mesma porta, separa. |
| Cada janela regrava o objeto inteiro a partir da própria memória, e ninguém ouve `storage` para `av.settings`. A última a gravar desfaz a mudança da outra. | `app/src/router.tsx:154` e `:165-173`; os únicos ouvintes de `storage` são `app/src/lib/panel-folder.ts:33` e `app/src/lib/work-items.ts:320` | Passos abaixo. |
| Uma versão mais antiga apaga os campos que não conhece: `parseUserSettings` monta o objeto só com os conhecidos, e o próximo salvamento grava só eles. | `app/src/lib/user-settings.ts:647` e `:858` | Mesmos passos. |
| A falha ao gravar é engolida: a mudança vale até fechar o app, sem aviso. | `app/src/router.tsx:167-171` | `app/src/settings-storage-full.agent.test.tsx` passa com o armazenamento cheio, e a tela não mostra erro. |

**Reprodução da segunda e da terceira**, num teste temporário com o app inteiro montado (`openSettings`, de `app/src/test/settings-app.tsx`):

1. Abra as Configurações. Esta é a janela A.
2. Faça o papel da janela B: grave `{"language":"pt-BR","accent":"pink","campoFuturo":1}` em `av.settings` e dispare o evento `storage`.
3. Na janela A, mude **Terminal ocupa a área inteira**.
4. Em `av.settings`, `accent` voltou a `preset` e `campoFuturo` sumiu.

Em duas abas reais, o passo 2 é mudar a cor de destaque na outra aba.

### Hipóteses não confirmadas

- **O fim abrupto do app desktop perde as últimas mudanças.** É provável, mas não foi testado no app, que usa o CEF. No Chrome, da mesma
  família, sim: com uma primeira gravação já em disco, uma segunda foi feita e a árvore de processos foi morta depois de um tempo.

  | Morto depois de | Ao reabrir |
  | --- | --- |
  | 0, 1, 3, 4,5, 5,5, 6,5, 8, 30 e 45 s | valor **antigo** |
  | 55, 65 e 75 s | valor novo |
  | fechamento normal, na hora | valor novo |

  A mudança ficou até perto de um minuto só na memória do navegador. Para confirmar no app: mude o tema duas vezes, com 10 s entre
  elas, encerre o processo pelo Gerenciador de Tarefas e reabra.
- **A atualização pelo app no Windows perde mudanças recentes.** O instalador toma o lugar do app logo depois de `cleanup_before_exit`
  (`app/src-tauri/src/update.rs:92-95`). Não foi verificado se o CEF grava o `localStorage` nesse caminho.

O contrato resolve as duas sem depender da resposta: a mudança vai para o disco na hora.

## Decisão

**As preferências compartilhadas ficam em `app-settings.json` e a foto em `app-wallpaper`, na pasta de dados do agent-vision. Quem grava é quem
serve a interface: o shell Tauri no desktop e o servidor do Vite no modo web. O daemon não participa**: não há rota, evento, tabela nem chave no
banco. O gravador mantém ao lado uma cópia do último conteúdo válido. O `localStorage` passa a ser a cópia local da janela: serve à primeira
pintura, guarda o que é só dela e as mudanças que ainda não chegaram ao arquivo.

### Arquitetura

O quadro Excalidraw "Quadro principal" mostra as mesmas três partes.

**Antes**, sem ligação entre os dois:

```mermaid
flowchart TB
  app["App desktop (janela do Tauri)<br/>http://tauri.localhost"] -->|grava o objeto inteiro| ls1[("localStorage: preferências<br/>IndexedDB: foto<br/>só do app desktop")]
  web["Navegador (modo web)<br/>http://localhost:1420"] -->|grava o objeto inteiro| ls2[("localStorage: preferências<br/>IndexedDB: foto<br/>só deste navegador")]
```

**Agora:**

```mermaid
flowchart TB
  ls1[("localStorage: cópia das preferências<br/>e mudanças pendentes<br/>IndexedDB: cópia da foto")] <--> app["Interface no app desktop"]
  ls2[("localStorage: cópia das preferências<br/>e mudanças pendentes<br/>IndexedDB: cópia da foto")] <--> web["Interface no modo web"]
  app <-->|comandos do Tauri| tauri["Shell Tauri (Rust)<br/>gravador do desktop"]
  web <-->|HTTP em /__av| vite["Servidor do Vite (Node)<br/>gravador do modo web"]
  subgraph pasta["Pasta de dados do agent-vision (a do banco, respeitando AV_DB)"]
    lock{{"Trava app-settings.lock: um gravador por vez<br/>(a leitura não espera)"}}
    lock --> copia["app-settings.backup.json<br/>cópia do último conteúdo válido"]
    lock --> json["app-settings.json<br/>preferências compartilhadas"]
    lock --> foto["app-wallpaper<br/>foto de fundo"]
  end
  tauri --> lock
  vite --> lock
  daemon["Daemon<br/>banco e tarefas, sem ligação com as preferências"]
```

**Uma mudança de tema, passo a passo:**

```mermaid
sequenceDiagram
  participant A as Janela A
  participant G as Gravador de A
  participant F as app-settings.json
  participant B as Janela B (e o gravador dela)
  A->>A: 1. aplica o tema na tela e o guarda como pendente
  A->>G: merge com o campo theme
  G->>G: 2. pega a trava
  G->>F: 3. relê o arquivo e junta só o campo theme
  G->>F: 4. grava a cópia e troca o arquivo (rename)
  G->>G: 5. solta a trava
  G-->>A: estado novo, e a janela apaga o pendente<br/>(com erro, o pendente fica, e a janela avisa e repete)
  B->>F: 6. vê a versão nova, no foco ou a cada 3 s visível
  B->>F: 7. relê o arquivo
  B->>B: aplica o tema
```

### Quem a interface usa

- **Com o Tauri na página (`tauri()` de `lib/tauri.ts`), o shell.** Isso vale também para a janela do `pnpm tauri dev`, que é servida pelo Vite.
- **Sem o Tauri, o Vite.** Um navegador aberto em `http://localhost:1420` durante o `pnpm tauri dev` usa o Vite. Os dois gravam ao mesmo tempo sem
  problema, porque a trava é a mesma.
- **Sem nenhum dos dois** (`vite preview`, testes), tudo segue como hoje, só com o armazenamento do navegador. O plugin do Vite atende só o
  servidor de desenvolvimento (`configureServer`).

Cada aba do modo web é uma janela como outra qualquer: não há canal próprio entre abas.

## Contrato

Vale igual para o Rust e o Node. As constantes e os casos de teste estão em
[`app/contract/app-settings.cases.json`](../../../app/contract/app-settings.cases.json).

### Pasta e arquivos

A pasta é a do arquivo `token`: a de `AV_DB`, ou `<dados do sistema>/agent-vision`. No Rust é o `data_dir` que o `main.rs` já calcula; no Node, a
pasta de `tokenFile()`. Com `AV_DB`, os dois lados precisam do mesmo valor, de preferência absoluto. Quem grava cria a pasta se ela faltar.

| Nome | O que é |
| --- | --- |
| `app-settings.json` | as preferências compartilhadas; no texto, o **principal** |
| `app-settings.backup.json` | a **cópia** do último conteúdo válido gravado |
| `app-settings.corrupt.json` | os bytes do último principal corrompido, para a pessoa consultar; ninguém o lê |
| `app-wallpaper` | os bytes da foto; vazio (0 byte) é "a foto foi removida" |
| `app-settings.lock/` | a trava de todos |
| `app-settings.lock.<token>/` | uma trava em preparo |

No Unix, os arquivos nascem com modo `0600` e as pastas com `0700`.

### Formato

```json
{
  "format": 1,
  "settings": { "theme": "dark", "accent": "pink", "costAlertUsd": null }
}
```

- UTF-8, objeto na raiz, `format` igual a `1` e `settings` objeto. Um BOM no começo é aceito. Grave com recuo de 2 espaços e uma quebra de linha
  no fim; a ordem das chaves é livre. A cópia tem o mesmo formato e os mesmos bytes.
- Cada chave de `settings` é um campo de `UserSettings`. **O gravador não conhece os campos**: não sabe o padrão, não separa os locais e só confere
  os limites do pedido. Quem valida o valor é `parseUserSettings`, e quem escolhe o que mandar é a interface.
- **O que já está no arquivo e o gravador não conhece fica como está**, em `settings` e na raiz, inclusive nome de campo e profundidade que um
  pedido não poderia ter.
- `null` é um valor. Ausente é só a chave que não existe. Com chave repetida, vale a última.

**Números valem pelo double.** `1.0` e `1e0` são `1`, e `-0` é `0`, tanto em `format` quanto na comparação que decide se algo mudou. No Rust, compare
por `as_f64`, e não com o `==` de `Value`, para o qual `1` e `1.0` são diferentes. Um pedido com número além de ±(2^53 - 1) é `invalid`, porque o
JavaScript não o guarda exato. Se ele já estiver no arquivo, fica, com o valor do double mais próximo.

### Leitura de um arquivo

A ordem é fixa, e a primeira regra que casar decide. Vale para o principal e para a cópia. **Inutilizável** é o que este contrato não sabe julgar: o
gravador não o aproveita, não o sobrescreve e devolve `unsupported`. A exceção é a cópia enquanto o principal é válido: ela nem é lida, e a próxima
troca a substitui, seja qual for o conteúdo dela.

| Ordem | Situação | Resultado |
| --- | --- | --- |
| 1 | não existe | ausente |
| 2 | mais de 256 KiB; não leia o resto | inutilizável |
| 3 | não é UTF-8 | corrompido |
| 4 | mais de 100 listas ou objetos abertos ao mesmo tempo, contando a raiz | inutilizável |
| 5 | não é JSON, ou a raiz não é um objeto | corrompido |
| 6 | `format` ausente, que não é número ou não é finito | corrompido |
| 7 | `format` maior que 1 (`2`, `2.0`, `1.5`) | inutilizável |
| 8 | `format` diferente de 1; `settings` que não é objeto; em qualquer lugar, número que não cabe num double ou metade solta de um par Unicode | corrompido |
| 9 | o resto | válido |

- **A regra 4 é uma varredura dos bytes, antes do parser:** some em `[` e `{`, subtraia em `]` e `}`, e pule o que está entre aspas, com `\` escapando
  o byte seguinte. Ela existe porque o `serde_json` desiste em 128 níveis e o Node não.
- **As regras 5 a 7 leem só a raiz**, porque um formato mais novo pode ter dentro algo que só um dos dois parsers aceita. No Node, `JSON.parse`
  serve. No Rust, leia a raiz como mapa de `String` para `Box<RawValue>` (recurso `raw_value` do `serde_json`), o `format` dele como `f64`, e só
  depois o texto inteiro como `Value`. Um nome de chave da raiz com metade solta de um par conta como "não é JSON".
- **Ligue também `float_roundtrip`** no `serde_json` do shell: sem ele, um decimal pode mudar no último dígito ao ser regravado.
- O arquivo grande demais não é tratado como lixo porque nenhum gravador deste formato o criaria: ou é de uma versão mais nova, ou foi editado à mão.

### Limites de um pedido

| O quê | Limite | Ao passar |
| --- | --- | --- |
| Campos | 512 | `invalid` |
| Nome de campo | `^[A-Za-z][A-Za-z0-9_]{0,63}$` | `invalid` |
| Profundidade do valor | 16 listas ou objetos, um dentro do outro | `invalid` |
| Número | finito e dentro de ±(2^53 - 1) | `invalid` |
| Texto | sem metade solta de um par Unicode (`isWellFormed` no Node; o `serde_json` já recusa) | `invalid` |
| Arquivo resultante | 256 KiB (262.144 bytes) | `too_large` |
| Foto | 12 MiB (12.582.912 bytes), PNG, JPEG ou WebP | `too_large` ou `invalid` |

O pedido é conferido antes de pegar a trava e de olhar o arquivo. Um campo inválido recusa o pedido inteiro. Na foto, o tamanho vem antes do
conteúdo: mais de 16.777.216 caracteres de base64 é `too_large`.

### Versões

- **Preferências:** SHA-256, em hexadecimal minúsculo, dos bytes do **principal**. Ausente é `null`, e acima de 256 KiB é `too-large`, sem ler o
  resto. Não há contador: editar, restaurar ou apagar o arquivo à mão também muda a versão.
- **Foto:** `<tamanho>-<mtime em nanossegundos>`, lidos do mesmo arquivo aberto de onde saem os bytes. Ausente é `null`. Não é um resumo do
  conteúdo para não ler até 12 MiB a cada conferência.

Para a interface as duas são textos opacos, comparados só por igualdade e só com o que o mesmo gravador devolveu.

### Operações

O nome é o do comando do Tauri. A entrada e a saída são o mesmo JSON nos dois lados.

```ts
type State = {
  // de onde saiu o conteúdo em que a operação se baseou:
  // o principal, a cópia (principal ausente ou corrompido) ou nenhum dos dois
  found: "ok" | "copy" | "none";
  settings: Record<string, unknown>; // o conteúdo depois da operação; {} se "none" e nada foi gravado
  version: string | null;            // a versão do principal depois da operação
  wallpaper: string | null;          // a versão da foto
};
```

| Operação | HTTP | Entrada | Saída |
| --- | --- | --- | --- |
| `app_settings_read` | `GET /__av/app-settings` | nenhuma | `State` |
| `app_settings_version` | `GET /__av/app-settings/version` | nenhuma | `{ version, wallpaper }` |
| `app_settings_merge` | `POST /__av/app-settings/merge` | `{ set }` | `State` |
| `app_settings_fill` | `POST /__av/app-settings/fill` | `{ set }` | `State` e `added: string[]` |
| `app_wallpaper_read` | `GET /__av/app-wallpaper` | nenhuma | `{ version, type, data }` |
| `app_wallpaper_replace` | `PUT /__av/app-wallpaper` | `{ data, onlyIfAbsent? }` | `{ version, written }` |
| `app_wallpaper_remove` | `DELETE /__av/app-wallpaper` | nenhuma | `{ version, written: true }` |

No Tauri, os argumentos são as próprias chaves da entrada (`invoke("app_settings_merge", { set })`). Cada um é declarado como
`Option<serde_json::Value>` e conferido dentro do comando: com `set: Map<...>`, o Tauri recusaria a chamada antes, com um texto no lugar de
`{ code, message }`. `data` é base64 padrão (RFC 4648), com preenchimento e sem bits sobrando no último caractere. O Node precisa conferir isso
codificando de volta, porque `Buffer.from` aceita quase tudo.

- **`read` e `version` não pegam a trava** nem gravam nada. `version` só olha o principal e funciona mesmo com ele corrompido ou inutilizável.
- **`merge`** põe no arquivo cada campo de `set`, trocando o valor inteiro: não junta objetos por dentro.
- **`fill`** põe só os campos de `set` que o arquivo não tem, e diz quais em `added`. É a migração e a recuperação.
- **Se nada muda, nada é gravado** e a versão fica igual. A exceção é `found: "copy"`: o principal é sempre refeito a partir da cópia. Com
  `found: "none"` e `set` vazio, nenhum arquivo é criado.
- **`wallpaper_read`** reconhece o tipo pela assinatura dos bytes (`image/png`, `image/jpeg` ou `image/webp`). Arquivo ausente, vazio, grande
  demais ou de outro tipo devolve `type` e `data` nulos.
- **`wallpaper_replace`** com `onlyIfAbsent` não grava se `app-wallpaper` existir, mesmo vazio, e devolve `written: false`.
- **`wallpaper_remove`** troca a foto por um arquivo vazio. Assim a foto antiga de outra origem não volta na migração.

### Erros

No Tauri, o comando é recusado com `{ code, message }`. No HTTP, o corpo é o mesmo. Uma recusa do Tauri sem `code` (argumento que nem virou JSON)
conta como `invalid`.

| `code` | HTTP | Quando |
| --- | --- | --- |
| `invalid` | 400 | pedido fora do formato ou dos limites de campo; base64 ou imagem inválida |
| `too_large` | 413 | o arquivo ou a foto passaria do limite |
| `unsupported` | 409 | o principal é inutilizável, ou a cópia, quando se precisa dela ([Leitura de um arquivo](#leitura-de-um-arquivo)); nada é gravado |
| `busy` | 503 | não deu para pegar a trava em 10 s, ou ela foi retomada por outro no meio |
| `io` | 500 | disco, permissão, ou a troca falhou em todas as tentativas |

`message` é para o log. O texto da tela é da interface, nos dois idiomas.

### Cópia

**Gravação.** Toda troca do principal grava antes a cópia, sob a mesma trava e com os mesmos bytes: primeiro `app-settings.backup.json`, depois
`app-settings.json`. Nenhuma outra operação a grava. Com o principal válido, a cópia antiga não é lida: é trocada mesmo que esteja corrompida ou
inutilizável.

| Queda ou falha | O que fica | O que acontece |
| --- | --- | --- |
| antes de trocar a cópia | os dois antigos | nada mudou |
| entre a cópia e o principal | cópia nova, principal antigo | vale o principal; o pedido não foi confirmado, e a janela o repete; a próxima troca refaz a cópia |
| depois das duas | os dois novos | tudo gravado |

**Uso.** Com o principal ausente ou corrompido:

| Cópia | `read` | `merge` e `fill` |
| --- | --- | --- |
| válida | `found: "copy"` e o conteúdo dela | partem dela e refazem o principal |
| ausente ou corrompida | `found: "none"` e `settings: {}` | partem de `{}` |
| inutilizável | `unsupported` | `unsupported` |

Antes de trocar um principal corrompido, copie os bytes dele para `app-settings.corrupt.json`, por cima do anterior. Se isso falhar, devolva `io` sem
trocar nada. Com o principal inutilizável, a cópia não é usada: a resposta é `unsupported`.

Assim, um navegador sem preferências que abre primeiro não apaga nada: o `fill` dele, mesmo vazio, refaz o principal inteiro.

**Edição à mão.** O que for mudado direto no principal só chega à cópia na próxima troca. Se ele se corromper antes disso, essa edição se perde.

**Apagar tudo de propósito.** No app, **Restaurar** em Configurações. À mão, troque o conteúdo do principal por `{"format":1,"settings":{}}`: ele é
válido, ganha da cópia, e as janelas aplicam os padrões. Apagar só o principal traz a cópia de volta. Apagar os dois também não basta, porque uma
janela com cópia local repõe as preferências.

### Trava

A trava é uma **pasta**, `app-settings.lock`, com dois arquivos dentro: `T` e `T.copy`, em que `T` é o token do dono, 32 dígitos hexadecimais
sorteados a cada aquisição. Criar, renomear e remover pasta são operações atômicas no Windows e no Linux, e o Rust e o Node as têm sem dependência.

**Pegar:**

1. Sorteie o token `T`. Crie a pasta `app-settings.lock.T` e, dentro dela, os arquivos vazios `T` e `T.copy`.
2. Renomeie a pasta para `app-settings.lock`. Se der certo, a trava é sua.
3. Se der `ENOENT`, a pasta de preparo sumiu: volte ao passo 1 com outro token, sem esperar. Conta como uma tentativa.
4. Se falhar porque a trava existe (`EEXIST`, `ENOTEMPTY`, `EPERM`, `EACCES` ou `EBUSY`; no Rust, `AlreadyExists`, `DirectoryNotEmpty`,
   `PermissionDenied`, `ResourceBusy` ou o erro 32 do Windows), liste `app-settings.lock` e ordene os nomes:
   - vazia: a trava está livre. Remova a pasta com `rmdir`, sem ligar para o erro;
   - com arquivos: conte quantas vezes **seguidas** você viu a mesma lista. Em 100, retome a trava (abaixo). Se a lista mudou, recomece a conta;
   - a listagem falhou, por qualquer motivo: não mexa na conta.
5. Espere 50 ms e volte ao passo 2. Depois de 200 tentativas, apague a sua pasta de preparo e devolva `busy`. Outro erro em qualquer passo é `io`.

**Gravar e soltar:**

1. Releia o principal e, se preciso, a cópia, já com a trava.
2. Escreva o conteúdo novo em `app-settings.lock/T.copy` e em `app-settings.lock/T`, abrindo os arquivos que já existem, **sem nunca criá-los** (`r+`
   no Node; `OpenOptions` com `write(true)` e sem `create` no Rust). Sincronize com o disco (`fsync`) e feche.
3. Renomeie `T.copy` para `app-settings.backup.json`.
4. Renomeie `T` para `app-settings.json`. Este `rename` é o que confirma a mudança.
5. Apague o que sobrou de `T` e `T.copy` e remova a pasta com `rmdir`. Ignore os erros: ou a pasta está vazia e o próximo a remove, ou já é de outro.

A foto usa só `T`, que vira `app-wallpaper`. Sem nada a gravar, ou com erro, vá direto ao passo 5. Um `ENOENT` nos passos 2 a 4 quer dizer que a trava
foi retomada: devolva `busy`.

**Retomar uma trava abandonada:** apague cada arquivo da lista que você viu, **na ordem dos nomes**, que põe `X` antes de `X.copy`. `ENOENT` não é
problema; com outro erro, pare aí. Depois faça `rmdir` da pasta, sem ligar para o erro, zere a conta e volte ao passo 2 de **Pegar**. Nunca apague um
nome que não estava na lista. Com mais de um token dentro, o que só acontece se alguém mexer na pasta, a regra é a mesma.

Isso cumpre o que a trava precisa:

- **Dois processos não a retomam juntos:** os dois podem apagar os arquivos, mas só um `rename` da pasta dá certo.
- **Ninguém apaga a trava de outro dono:** quem chega atrasado tenta apagar nomes que não existem mais, e o `rmdir` falha porque a pasta nova tem
  outro token dentro.
- **Um dono que voltou depois de perder a trava não confirma nada:** `T` foi apagado. Se ele já tinha trocado a cópia, ela fica com uma mudança não
  confirmada até a próxima troca, que a refaz. Criar o arquivo no passo 2 quebraria esta garantia.
- **O abandono é contado em tentativas**, e não pela hora do arquivo: relógio ajustado e computador suspenso não fazem uma trava viva parecer velha.

Uma trava abandonada custa pelo menos 5 s ao próximo que gravar. A tela não espera, porque a mudança já foi aplicada, e a leitura também não.
Quem está com a trava apaga as pastas `app-settings.lock.*` com mais de uma hora.

#### O caso do Windows que a trava não evita

No Windows, apagar age sobre o arquivo aberto, e não sobre o nome. Se quem retoma abre `T` para apagar, o dono lento o renomeia para
`app-settings.json` e só então a exclusão termina, **some o arquivo novo**, e o dono recebe sucesso. Isso só pode acontecer com um dono parado por 5 s
que volta exatamente nesse instante. Renomear em vez de apagar tem o mesmo defeito, e não achamos um jeito simples de evitar.

- **Preferências: nada se perde.** A cópia foi trocada antes, com os mesmos bytes. A próxima leitura devolve `copy`, e a próxima gravação refaz o
  principal. O mesmo acidente não leva os dois: quem retoma só chega a `T.copy` depois de `T` ter sumido da trava. Ou o dono já tinha tirado os dois
  de lá, com a cópia primeiro, ou `T` foi apagado e o principal antigo continua no lugar.
- **Foto: perde-se a foto.** Ela não tem cópia, para não guardar até 12 MiB em dobro. `app-wallpaper` passa a faltar, o fundo fica sem foto, e a
  pessoa escolhe outra vez. Como ausente quer dizer "nunca houve uma", a foto antiga de uma origem que ainda não migrou pode entrar no lugar,
  inclusive depois de uma remoção.

### Troca com o arquivo em uso

No Windows, o `rename` falha com `EPERM`, `EACCES` ou `EBUSY` enquanto alguém lê o destino. Repita até 20 vezes, a cada 50 ms, com a trava na mão.
Se não der, devolva `io`: o principal antigo fica inteiro. **Nunca apague o destino antes nem escreva direto nele.** Quem lê abre, lê e fecha de uma
vez e, com um desses erros, repete até 5 vezes a cada 20 ms.

### Conflito

Em campos diferentes, os dois ficam. No mesmo campo, vale quem pegou a trava por último. Um campo que é um objeto (`keymap`, `pluginNav`,
`stripePlaces`, `cliFaces`, `cliMascots`, `detailLayout`) é um campo só.

### HTTP do Vite

Um plugin do Vite, em `configureServer`, atende `/__av/`, fora de `/api`, que vai para o daemon. Ele confere, nesta ordem:

1. **Conexão** de um endereço de loopback, mesmo com `vite --host`. Senão, 403.
2. **`Host`** igual a `localhost`, `127.0.0.1` ou `[::1]`, com a porta em que o pedido chegou. Senão, 403. É a proteção contra DNS rebinding.
3. **`Origin`**, se vier, igual a `http://<Host>`. Em `POST`, `PUT` e `DELETE` ele é obrigatório. Senão, 403.
4. **`Sec-Fetch-Site`**, se vier, igual a `same-origin` ou `none`. Senão, 403.
5. Caminho desconhecido é 404, método errado é 405, e `POST` ou `PUT` sem `Content-Type: application/json` é 415.

O corpo vai até 1 MiB nas preferências e 17 MiB na foto; acima disso, 413 sem ler o resto. A resposta leva `Cache-Control: no-store` e
`X-Content-Type-Options: nosniff`, e o plugin não manda cabeçalho de CORS. A conferência própria é necessária: o CORS padrão do Vite roda antes do
plugin e aceita qualquer porta de `localhost`, inclusive a de outro projeto aberto na máquina.

No desktop, os comandos entram no `generate_handler!` dentro do `only_ui`, que já recusa as abas do Navegador. Eles rodam em `spawn_blocking`,
porque a espera da trava pode levar segundos.

## O que a interface faz

**Ao abrir**

1. `appearance.js`, `i18n.ts` e o React usam `av.settings`, como hoje.
2. Se esta origem nunca migrou, guarde o texto antigo (abaixo), antes de qualquer outra gravação.
3. Chame `read`. Com erro, siga com a cópia local, avise uma vez e recomece daqui na próxima conferência.
4. Se a migração não terminou, ou se `found` for `none`, chame `fill` (abaixo), com `av.settings` ainda intacto. Se ele falhar, pare aqui: não
   aplique nada e recomece do passo 3 na próxima conferência.
5. Se houver mudanças pendentes, mande-as num `merge`.
6. Só agora aplique a última resposta que deu certo, do `merge`, do `fill` ou do `read`: para cada campo compartilhado, vale o pendente, se ainda
   houver; senão o da resposta; e, se ela não o tiver, o padrão. Grave o resultado em `av.settings`.

O `fill` vem antes dos pendentes porque o `merge` criaria o arquivo só com eles, e a falta do arquivo deixaria de ser percebida. A ordem não muda o
resultado: `fill` nunca troca um campo que existe, e o pendente sempre troca.

**O que mandar no `fill`**

| Situação | Campos |
| --- | --- |
| A migração não terminou (`done: false`), com qualquer `found` | só os compartilhados do texto antigo que, depois de `parseUserSettings`, forem diferentes de `DEFAULT_SETTINGS` |
| A migração terminou (`done: true`) e `found` é `none` | **todos** os compartilhados de `av.settings`, inclusive os iguais ao padrão |

No segundo caso o arquivo e a cópia dele se perderam, e a janela tem o último conteúdo que viu. Mandar também os iguais ao padrão evita que outra
origem desfaça um "voltar ao padrão". No primeiro, mandá-los bloquearia a migração das outras origens.

**Quando a resposta é `none`**

Vale na abertura e com a janela aberta, para `read` e para `merge`. **Essa resposta nunca é aplicada**: a do `read` é `{}`, a do `merge` só tem os
campos recém-mandados, e aplicar qualquer uma trocaria por padrões a última cópia boa, que é `av.settings`.

1. Faça o `fill` da tabela, conforme a migração tenha terminado ou não. Os campos saem de `av.settings` ou do texto antigo, **nunca da resposta que
   veio com `none`**. Antes de um `merge`, guarde na memória o texto de `av.settings`, que já tem a mudança nova da própria janela: se ele devolver
   `none`, o `fill` usa esse texto, porque outra aba da origem pode regravar a chave nesse meio tempo.
2. Aplique só a resposta do `fill`, mesmo que o `found` dela também seja `none`: ele diz de onde o gravador partiu, e `settings` já é o resultado.
3. Se o `fill` falhar, não aplique nada. A próxima conferência começa por ele, com os mesmos campos, e nenhuma outra resposta é aplicada antes de
   ele dar certo. Depois de um `merge`, isso importa: o arquivo já existe, só com os campos mandados, e um `read` devolveria `ok`.

**Migração, uma vez por origem**

- Grave em `av.settings.before-file` o texto antigo: `{ "settings": <texto de av.settings ou null>, "done": false }`. A chave fica para sempre, como
  cópia, salvo se a origem se revelar sem gravador antes de migrar: aí `av.settings` é a verdade, e a cópia e todas as chaves `av.settings.pending.*`, de qualquer página, são apagadas. Em cada campo, vale a primeira origem aberta depois da atualização.
- Marque `av.settings.prefs-migrated` (`"true"`) quando as preferências desta origem já migraram, enquanto `done` espera a foto: com ela, o `fill` da migração não roda de novo.
- O lugar dos ícones (`stripePlaces`) entra pela primeira origem aberta depois da atualização, se o arquivo ainda não o tiver e o lugar local for diferente do padrão.
- Se houver foto em `av.appearance`, mande-a com `wallpaper_replace` e `onlyIfAbsent`. A chave antiga `glass` não é apagada nem regravada.
- Marque `done: true` quando as duas coisas derem certo **e o arquivo existir** (`version` diferente de `null`). A marca quer dizer "esta origem já
  espelhou o arquivo". Sem essa condição, um navegador novo que abrisse antes de haver arquivo mandaria na vez seguinte todos os padrões, e a
  migração das outras origens não entraria.
- Com `done: false` na abertura seguinte, repita a partir do texto guardado, e não de `av.settings`. Repetir não desfaz nada.

**Ao mudar uma preferência compartilhada**

1. Na mesma hora, aplique na tela, grave em `av.settings` e crie a chave `av.settings.pending.<id>`, com `id` aleatório e o valor
   `{ "at": <Date.now()>, "field": ..., "value": ... }`. Ela nunca é alterada: mudar o campo de novo cria outra.
2. Entre na fila da origem: `navigator.locks.request("av.settings.pending", ...)` ou, se não houver, uma fila na própria página. Só uma janela da
   origem envia por vez.
3. Na sua vez, liste as chaves pendentes, de qualquer aba. Para cada campo, fique com a de maior `at` (no empate, o maior `id`). Não há o que mandar
   se outra aba já mandou.
4. Mande um `merge` com elas. **Só quando ele der certo**, apague as chaves que você listou no passo 3, inclusive as superadas. Uma criada durante o
   envio não estava na lista: ela continua lá e vai na próxima vez.
5. Com `busy`, `io`, `unsupported` ou sem resposta, as chaves ficam. Avise a pessoa uma vez e tente de novo na próxima mudança, conferência ou abertura.
6. Com `invalid` ou `too_large`, repita com um campo por vez, avise e apague só os recusados: eles nunca passariam e prenderiam os outros.

Enquanto houver pendente, o valor dele ganha do que vier do arquivo. Se o `localStorage` estiver cheio, o pendente fica só na memória e a pessoa é
avisada. A foto não tem pendente, pelo tamanho: se a troca falhar, a janela avisa e a pessoa repete.

- **Voltar ao padrão é um `merge` com o valor padrão.** O campo passa a existir no arquivo, chega às outras janelas como qualquer mudança e não é
  refeito pela migração de outra origem. Não há operação de apagar campo.
- Campo local vai só para `av.settings`. Nessa gravação, releia a chave e troque só os campos mudados: várias abas usam a mesma.

**Ao perceber mudanças**

- Chame `version` quando a janela ganha o foco ou fica visível, e a cada 3 s enquanto ela está visível. Escondida, não confere.
- Mudou `version`: chame `read` e aplique. Se vier `none`, faça antes o `fill` e aplique só a resposta dele ([acima](#o-que-a-interface-faz)).
  - Com `wallpaper` igual à versão guardada não há leitura. Se for outra, `lib/glass-wallpaper.ts` chama `wallpaper_read` quando há observador
    (tema usando a foto ou Configurações abertas) e aplica o que veio na resposta; sem observador, guarda a versão e lê quando ele surgir.
    Versão nula com registro local de foto segue o mesmo caminho: a foto só some se a leitura confirmar o arquivo ausente; sem registro, não faz nada.
    A foto mostrada é o registro local `shared` se existir, senão a chave antiga `glass`; sem gravador, trocar ou remover grava ou apaga `glass` e apaga `shared`.
- Com `copy`, aplique o que veio, sem avisar: o principal volta na próxima gravação.
- A resposta de um `merge` ou `fill` é aplicada inteira: `settings` e `version` juntos, com os pendentes que restarem por cima. A exceção é o `merge`
  que devolve `none`, acima. Só guarde uma `version` junto com o `settings` dela: assim, o que não foi aplicado é percebido de novo.
- Descarte a resposta de um `read` que começou antes de um `merge` ou `fill` que já terminou, e faça outro `read`.

Quem lê fora do React (`notify.ts`, `NoticeCard.tsx`, `task-workspace.tsx`) continua em `loadUserSettings`, que lê `av.settings`.

## Compartilhado ou local

### Campos de `UserSettings`

| Campos | Onde | Por quê |
| --- | --- | --- |
| `glassTransparency`, `glassBlur`, `glassShine`, `glassDepth`, `glassBackdrop`, `theme`, `preset`, `accent`, `accentPlaces`, `mainSurface`, `mainSurfaceColor`, `shape`, `fontSize`, `density`, `panes`, `paneGap`, `radius`, `reduceMotion` | Compartilhado | Aparência. |
| `titleFont`, `titleFontName`, `figureFont`, `figureFontName`, `uiFont`, `uiFontName`, `textFont`, `textFontName`, `codeFont`, `codeFontName`, `codeFontSize` | Compartilhado | Aparência. As fontes instaladas são as da mesma máquina. |
| `textAnimation`, `textCaret`, `agentFaces`, `cliIdentity`, `faceStatusRing`, `cliFaces`, `companion`, `cliMascots`, `liveSkin` | Compartilhado | Aparência das pessoas, mascotes e movimentos. |
| `language` | Compartilhado | Idioma. |
| `notifications`, `notifyCompleted`, `notifyFailed`, `notifyCancelled`, `notifyReview`, `notifyApproval`, `notifySubtasks`, `notifyJobs`, `notifyWorkItems`, `notifyChannel`, `notifySound`, `costAlertUsd`, `limitWarnPercent`, `summaryTime`, `stallMinutes` | Compartilhado | Notificações e alertas. |
| `keyboardShortcuts`, `keymap` | Compartilhado | Atalhos. |
| `toolGroups`, `toolImages`, `toolImageSize`, `mcpApps`, `toolDiffs`, `messageDuringTurn`, `transcriptLevel`, `conversationIndex`, `quoteSelection`, `newMessagesLine`, `subtaskOpen`, `commandOutput`, `commandResults`, `commandResultsWhen`, `openTerminalOnRun` | Compartilhado | Conversa. |
| `detailLayout`, `detailDensity`, `detailIdentity`, `detailModelId`, `detailFullPath`, `detailMeter`, `detailTokens`, `detailStopped`, `detailActiveFirst`, `detailExpand`, `detailRemember`, `detailMotion` | Compartilhado | O que o painel de detalhes mostra. `detailLayout` traz junto as seções abertas (`expanded`): separá-las mudaria o tipo por pouco ganho. |
| `sidebarDensity`, `sidebarTitleLines`, `sidebarDates`, `sidebarFolders`, `sidebarGit`, `sidebarFilters`, `sidebarJobs`, `sidebarBacklog`, `sidebarBacklogAccepted`, `showTaskSessions`, `sessionMaxAge`, `sessionDetails`, `sessionActivity`, `activityIndicator` | Compartilhado | Lateral. `sidebarFilters` diz se os filtros aparecem, e não o que está filtrado. |
| `boardTreeCost`, `boardSubtasks`, `boardSprint`, `countSubtasks`, `countChats`, `reviewFailures`, `workTrail`, `commentOnClose`, `taskItemTitle`, `workOnCards`, `workInPalette`, `workInUsage`, `workItemShortTitles`, `workItemBlockedTags`, `repoStatusRefreshMinutes`, `commsPendingDays`, `commsShowInferred`, `liveJobs`, `liveSessionMinutes`, `showModelBenchmarks`, `costDisplay` | Compartilhado | Demais opções de Configurações: quadro, contagens e custo. |
| `nativeBrowser`, `browserSearch`, `browserLinks`, `browserTabs`, `browserFollow`, `browserPresence` | Compartilhado | Opções do Navegador. As que só valem no desktop não têm efeito no modo web. |
| `terminalFullBleed`, `serviceLogColors`, `serviceLogCompact`, `serviceUsage`, `openFiles`, `editFiles`, `markdownPreview`, `editorSplit`, `fileAssociations` | Compartilhado | Ferramentas. `openFiles` é a regra para abrir uma tarefa, e não o painel aberto agora. |
| `helpBot`, `toolWindowStripes`, `workbenchTabs`, `pluginNav`, `stripePlaces`, `titleCounts`, `showCostToday`, `showActivityButton` | Compartilhado | O que a janela mostra. `stripePlaces` é o lado, a ordem e o modo de cada ícone das faixas; `null` é "ninguém escolheu" e cada janela segue com o lugar dela. `workbenchTabs` liga a barra de abas; as abas abertas são locais. |
| `updateCheck`, `storeCheck`, `storeAutoUpdate`, `updateNews`, `closeToTray`, `closeDaemon`, `embeddedDaemonHint` | Compartilhado | Opções do app. O modo web guarda as do desktop sem usá-las. |
| `autonomy`, `coordinatorPreset`, `delegateMode`, `delegateIsolated`, `delegateOptionsOpen`, `taskTimeout`, `startupSeconds`, `warnDuplicatePrompt` | Compartilhado | Como uma tarefa nova começa. |
| `detailsOpen`, `planOpen` | Local | Abertura de painéis da conversa: mudam com um clique na tela. |
| `detailWidth`, `subtaskWidth` | Local | Largura de painéis da conversa: depende do tamanho da janela. |
| `terminalGpu` | Local | Contorna um problema de desenho daquele navegador ou do CEF. |
| `agent`, `defaultModels`, `claudeAccount` | Daemon | Padrões de execução ([0065](0065-escolha-de-execucao.md)). Nunca entram no arquivo. |

Os campos locais ficam numa lista só, ao lado de `RUN_KEYS`. **Campo novo é compartilhado, a não ser que entre nela.**

### Chaves `av.*` do navegador

A coluna **Na tabela** diz se a chave já está em [Armazenamento](../../conceitos/armazenamento.md#o-que-o-app-guarda).

| Chave | Onde | Por quê | Na tabela |
| --- | --- | --- | --- |
| `av.settings` | Os dois | Cópia local dos campos compartilhados e casa dos locais. | sim |
| `av.settings.before-file` | Local | Nova: a cópia de antes da migração e a marca de que ela foi feita. | nova |
| `av.settings.pending.<id>` | Local | Nova: uma mudança que ainda não chegou ao arquivo. Some quando ele a recebe. | nova |
| `av.settings.prefs-migrated` | Local | Nova: marca de que as preferências já migraram, enquanto `done` espera a foto; o `fill` da migração não roda de novo. | sim |
| `av.appearance` (IndexedDB) | Local | Cópia local da foto de fundo em `shared` (`{ version, photo }`) para abrir rápido, usada também sem gravador; a chave antiga `glass` fica como cópia recuperável e fonte da migração para `app-wallpaper`, e é nela que a troca ou remoção sem gravador grava (e apaga `shared`). | sim |
| `av.agent`, `av.autonomy`, `av.layout.chatDetails` | Local | Só lidas, de versões antigas. `av.autonomy` chega ao arquivo pela migração, se `av.settings` não existir. | **falta** |
| `av.theme` | Local | Cores do tema da Loja para a primeira pintura, refeitas a partir do daemon. | sim |
| `av.opening` | Local | Posições medidas naquela janela. | sim |
| `av.settings.colors` | Local | Últimas cores experimentadas: é histórico, e não escolha. Numa lista, a última janela apagaria as da outra. | **falta** |
| `av.layout.*`: tamanhos dos painéis, `home`, `sessionDetails`, `windows`, `pluginWindows`, `panel`, `help` | Local | Tamanho e abertura de painéis e blocos, que dependem da janela. `av.layout.windows` guarda também uma cópia do lugar dos ícones para a primeira pintura. | sim |
| `av.workbenchTabs`, `av.workspace`, `av.live.chats` | Local | Abas, arquivos e chats abertos. `av.workspace` guarda também mensagens não enviadas. | sim |
| `av.drafts`, `av.chatDraft.<contexto>`, `av.delegateDraft`, `av.delegateDraftItem` | Local | Rascunhos: sincronizá-los trocaria o texto enquanto a pessoa digita. | sim |
| `av.sidebar` | Local | O que está expandido, o filtro e a última tela. | sim |
| `av.workItems`, `av.board`, `av.usage`, `av.taskTable`, `av.timelineGroup` | Local | Filtros, ordem e agrupamento de uma tela. | sim |
| `av.boardView`, `av.boardPlan`, `av.boardWork` | Local | Visão e filtros do quadro. | **falta** |
| `av.taskView`, `av.commsLayout` | Local | A aba e a forma de ver a conversa entre agents. | sim |
| `av.sessionView` | Local | A forma de ver uma sessão local. | **falta** |
| `av.live.layout`, `av.live.view`, `av.live.moved`, `av.live.movedBy`, `av.live.world` | Local | A visão do Ao vivo e a posição dos cartões e das peças. | **falta** |
| `av.services.selected`, `av.services.suggestions` | Local | Seleção e seção aberta da janela Serviços. | sim |
| `av.services.list` | Local | Lista da janela Serviços aberta ou recolhida. | **falta** |
| `av.panelFolder`, `av.chatFolder`, `av.lastProject` | Local | A última pasta ou projeto usado ali. | **falta** |
| `av.continueTarget`, `av.orchMode`, `av.orchProfile` | Local | A última escolha num diálogo. `av.orchProfile` é antiga e só lida. | **falta** |
| `av.commands.recent` | Local | Histórico de uso. | sim |
| `av.help.chat`, `av.help.screen` | Local | A conversa aberta no Assistente e o que vai com ela. | sim |
| `av.attention.dismissed` | Local | O que foi dispensado naquela tela. | sim |
| `av.hiddenBotRequests`, `av.actions.minimized`, `av.botsGuide.open`, `av.agendaGuide.open` | Local | Cartões escondidos e ajudas recolhidas. | **falta** |
| `av.setup` | Local | Andamento do assistente de configuração, e não uma opção. | sim |
| `av.dnd` | Local | "Não perturbe" é um estado com hora para acabar, e não uma opção de Configurações. Calar os dois lados pede uma decisão à parte. | sim |
| `av.update.skipped`, `av.update.seen` | Local | Falam da versão instalada naquele app. | sim |
| `av.summarySent` | Local | Evita repetir o aviso do dia naquela janela. | sim |

`av.v1` e `av.token.<token>` são subprotocolos do WebSocket, `av.askAgent` é o id de uma ação do editor e `av.conversation` é um campo de `meta` da
tarefa: não são chaves de armazenamento. Quem implementar a interface completa a tabela de Armazenamento com as que faltam.

## Casos de contrato

[`app/contract/app-settings.cases.json`](../../../app/contract/app-settings.cases.json) é lido pelos testes do Rust e do Node. Não o copie.

| Chave | O que traz |
| --- | --- |
| `constants` | nomes, limites e prazos; o teste confere que os do código são iguais |
| `cases[]` | `name`, `files` (como a pasta começa), `steps` e `after` (como ela termina); `slow` marca o que espera uma trava abandonada |
| `http[]` | método, caminho, cabeçalhos e status esperado, só para o Node; `{port}` é a porta do servidor de teste |

- **Arquivo** (`files` e `after`): `{ "json" }`, `{ "text" }`, `{ "base64" }` ou `{ "dir": true }`. `padTo` completa com espaços até esse número de
  bytes. Em `after`, `null` é "não existe", e `json` compara o conteúdo, e não os bytes. Caminho que `after` não cita não é conferido.
- **Passo:** `op` é o nome da operação sem `app_settings_` (`read`, `version`, `merge`, `fill`) ou sem `app_` (`wallpaper_read`,
  `wallpaper_replace`, `wallpaper_remove`). `expect` lista só os campos da saída a conferir; `added` compara sem ordem. `error` é o `code` esperado.
  `version` e `wallpaper`, com `same` ou `changed`, comparam com a versão de antes do passo.
- **Entrada:** no lugar de um valor, `{ "$repeat": "a", "times": 3 }` vira `"aaa"`, e `{ "$fields": 3 }` vira `{ "f0": 0, "f1": 0, "f2": 0 }`.
- Toda comparação de `expect` e `json` trata número como double: `1` e `1.0` são iguais.
- Em todo caso, no fim, não pode sobrar `app-settings.lock` nem `app-settings.lock.*`, a não ser os que `after` cita.

Cada lado testa ainda o que não cabe em dados: vários processos ou threads somando num campo sem perder nenhuma soma; um dono que passa do prazo e
recebe `busy` sem gravar; a pasta de preparo apagada no meio; a queda entre a cópia e o principal; e a troca com um leitor abrindo o arquivo sem
parar. Os prazos da trava entram por parâmetro, para o teste não esperar 5 s. A interface testa os pendentes com duas abas, falha no envio, campo
mudado durante o envio e fechamento no meio.

**O que foi conferido neste estudo**, com protótipos descartáveis em Node e em Rust com `serde_json`:

- Os casos de arquivo passam nos dois. Os de HTTP passam em Node.
- **Trava e cópia**, por 20 s, com prazos curtos, um processo por segundo sendo morto e um dono que passava do prazo de propósito. Na segunda e na
  terceira linhas, o principal era apagado a cada 0,7 s:

  | Sistema | Gravadores | Gravações | Confirmadas que se perderam | Principal apagado | Leituras com JSON inválido |
  | --- | --- | --- | --- | --- | --- |
  | Windows 11 | 3 em Node e 2 em Rust | 506 | 0 | não | 0 de 994 |
  | Windows 11 | 3 em Node e 2 em Rust | 546 | 0 | 23 vezes | 0 de 1.018 |
  | Linux (contêiner) | 5 em Node | 1.345 | 0 | 23 vezes | 0 de 3.098 |

- **O caso do Windows** foi provocado de propósito em Rust: o dono recebeu sucesso, o principal sumiu, e `read` devolveu o conteúdo novo inteiro com
  `copy`. Com a foto, `app-wallpaper` sumiu.
- **Os pendentes** foram conferidos só num modelo em memória, sem navegador: 2.000 rodadas com duas abas, metade dos envios falhando e abas fechadas
  no meio. No fim, o arquivo tinha sempre o último valor de cada campo, e nenhum pendente sobrou.

O Rust não foi testado no Linux.

## Alternativas

| Alternativa | A favor | Contra | Resultado |
| --- | --- | --- | --- |
| **Arquivo gravado por quem serve a interface** | Vale para os dois modos, funciona com o daemon parado, e a mudança vai para o disco na hora. | Dois gravadores, em duas linguagens, com uma trava entre eles. | **Escolhida** |
| **Preferências no daemon** | Um gravador só, e o WebSocket avisaria as janelas. | O daemon orquestra agents e não deve cuidar da aparência da interface. As preferências dependeriam dele no ar, e a troca da versão dele passaria a mexer nelas. | Descartada pelo usuário |
| **Arquivo gravado só pelo Tauri** | Uma implementação e uma trava mais simples. | O modo web continua separado, que é metade do problema. | Descartada |
| **Unificar a origem** | Não cria arquivo. | O CEF e o navegador têm perfis diferentes: a mesma URL não divide o `localStorage`. O app instalado também não tem o Vite. E a última janela continuaria desfazendo a outra. | Descartada |
| **Exportar e importar à mão** | Simples, e serve de cópia. | Não sincroniza nem evita perda: depende de a pessoa lembrar antes. | Descartada |

## Consequências

**O que melhora:** o app instalado e o modo web mostram as mesmas preferências, uma janela não desfaz a outra, uma versão antiga não apaga campo
novo do arquivo, e a falha ao gravar aparece na tela.

**O que custa:**

- **Um valor fora do padrão vindo de uma segunda origem passa a valer onde a primeira usava o padrão.** Se o app instalado nunca mudou a densidade e o
  navegador a tinha em **Compacta**, ela fica compacta nos dois quando o navegador migrar. O arquivo não sabe a diferença entre "gosto do padrão" e
  "nunca mexi".
- **Se o principal e a cópia se perderem juntos, vale a primeira janela que gravar.** Uma janela com cópia velha pode trazer de volta preferências
  antigas. E um `merge` cria o arquivo só com os campos mandados: até o `fill` que vem em seguida, outra janela pode ler esse arquivo e aplicar os
  padrões no resto. Ela se corrige quando o `fill` chega, mas, se a janela que o devia fechar antes, o resto se perde. É o preço de não ter um terceiro
  lugar.
- **Um pendente antigo ganha de uma mudança mais nova.** Se uma janela fechou sem conseguir gravar, ao reabrir ela manda o que ficou, mesmo que outra
  origem tenha mudado o mesmo campo nesse meio tempo.
- **São dois gravadores para manter iguais.** Toda regra existe em Rust e em Node, e uma mudança no contrato muda os dois e o arquivo de casos no
  mesmo PR. Uma diferença entre eles pode estragar o dado do outro, e só os casos comuns a seguram.
- **A trava é nossa**, e não do sistema. Um processo morto com ela na mão atrasa a próxima gravação em pelo menos 5 s.
- **A outra janela muda em até 3 s**, e uma janela escondida só no próximo foco. Até lá, ela ainda avisa com as opções de notificação antigas.
- **Cada janela visível lê o arquivo a cada 3 s.**
- **O mesmo campo mudado em duas janelas quase juntas perde uma das mudanças**, inclusive dentro de um objeto, como dois atalhos no `keymap`.
- **Um campo que voltou ao padrão fica preso a esse valor** se o padrão mudar numa versão futura. Hoje já é assim, para todos os campos.
- **Uma versão anterior a esta decisão não lê o arquivo.** O que for mudado nela fica só na origem dela e é coberto pelo arquivo quando o app novo
  voltar.
- **Se `app-settings.json` for um link simbólico, a troca o substitui** por um arquivo comum.
- Qualquer programa do usuário pode ler e mudar o arquivo, como já pode com o banco e o token. Nenhum segredo entra nele.

**Regras para o código:** nada fora do gravador escreve nesses arquivos; o daemon não os lê; formato incompatível sobe o `format`; e chave nova de
preferência passa pela tabela acima.
