# 0118. As preferências da interface moram num arquivo, gravado por quem serve a interface

- **Estado:** aceita, ainda não implementada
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
banco. O `localStorage` passa a ser a cópia local, para a primeira pintura e para o que é só daquela janela.

### Arquitetura

O quadro Excalidraw "Quadro principal" mostra as mesmas três partes.

**Hoje**, sem ligação entre os dois:

```mermaid
flowchart TB
  app["App desktop (janela do Tauri)<br/>http://tauri.localhost"] -->|grava o objeto inteiro| ls1[("localStorage: preferências<br/>IndexedDB: foto<br/>só do app desktop")]
  web["Navegador (modo web)<br/>http://localhost:1420"] -->|grava o objeto inteiro| ls2[("localStorage: preferências<br/>IndexedDB: foto<br/>só deste navegador")]
```

**Proposta:**

```mermaid
flowchart TB
  ls1[("localStorage<br/>cópia local, para a primeira pintura")] <--> app["Interface no app desktop"]
  ls2[("localStorage<br/>cópia local, para a primeira pintura")] <--> web["Interface no modo web"]
  app <-->|comandos do Tauri| tauri["Shell Tauri (Rust)<br/>gravador do desktop"]
  web <-->|HTTP em /__av| vite["Servidor do Vite (Node)<br/>gravador do modo web"]
  subgraph pasta["Pasta de dados do agent-vision (a do banco, respeitando AV_DB)"]
    lock{{"Trava app-settings.lock: um gravador por vez<br/>(a leitura não espera)"}}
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
  A->>A: 1. aplica o tema na tela e na cópia local
  A->>G: merge com o campo theme
  G->>G: 2. pega a trava
  G->>F: 3. relê o arquivo e junta só o campo theme
  G->>F: 4. troca o arquivo de uma vez (rename)
  G->>G: 5. solta a trava
  G-->>A: estado novo, ou erro (o arquivo antigo fica inteiro, e a janela avisa e repete)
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
| `app-settings.json` | as preferências compartilhadas |
| `app-settings.corrupt.json` | cópia do último arquivo corrompido, antes de ele ser trocado |
| `app-wallpaper` | os bytes da foto; vazio (0 byte) é "a foto foi removida" |
| `app-settings.lock/` | a trava dos dois arquivos |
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
  no fim; a ordem das chaves é livre.
- Cada chave de `settings` é um campo de `UserSettings`. **O gravador não conhece os campos**: não valida o valor, não sabe o padrão e não separa
  os locais. Quem valida é `parseUserSettings`, e quem escolhe o que mandar é a interface.
- **O que o gravador não conhece fica como está**, em `settings` e na raiz.
- `null` é um valor. Ausente é só a chave que não existe.

### Limites

| O quê | Limite | Ao passar |
| --- | --- | --- |
| `app-settings.json` | 256 KiB (262.144 bytes) | na gravação, `too_large`; na leitura, corrompido |
| Campos por pedido | 512 | `invalid` |
| Nome de campo | `^[A-Za-z][A-Za-z0-9_]{0,63}$` | `invalid` |
| Profundidade do valor | 16 listas ou objetos, um dentro do outro | `invalid` no pedido; corrompido no arquivo |
| Número | finito num double | `invalid` no pedido; corrompido no arquivo |
| Texto | sem metade solta de um par Unicode (`isWellFormed` no Node; o `serde_json` já recusa) | `invalid` no pedido; corrompido no arquivo |
| Foto | 12 MiB (12.582.912 bytes), PNG, JPEG ou WebP | `too_large` ou `invalid` |

Um campo inválido recusa o pedido inteiro, e nada é gravado.

### Versões

- **Preferências:** SHA-256, em hexadecimal minúsculo, dos bytes do arquivo. Arquivo ausente é `null`. Não há contador: editar, restaurar ou
  apagar o arquivo à mão também muda a versão.
- **Foto:** `<tamanho>-<mtime em nanossegundos>`, lidos do mesmo arquivo aberto de onde saem os bytes. Ausente é `null`. Não é um resumo do
  conteúdo para não ler até 12 MiB a cada conferência.

Para a interface as duas são textos opacos, comparados só por igualdade e só com o que o mesmo gravador devolveu.

### Operações

O nome é o do comando do Tauri. A entrada e a saída são o mesmo JSON nos dois lados.

```ts
type State = {
  found: "ok" | "absent" | "corrupt"; // como a operação achou o arquivo, antes de gravar
  settings: Record<string, unknown>;  // o conteúdo depois da operação; {} se ausente ou corrompido
  version: string | null;             // depois da operação
  wallpaper: string | null;           // a versão da foto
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

No Tauri, os argumentos são as próprias chaves da entrada (`invoke("app_settings_merge", { set })`). `data` é base64 padrão, com preenchimento.

- **`read` e `version` não pegam a trava** nem mexem em nada. `version` devolve a versão mesmo de um arquivo corrompido ou de formato mais novo.
- **`merge`** põe no arquivo cada campo de `set`, trocando o valor inteiro: não junta objetos por dentro.
- **`fill`** põe só os campos de `set` que o arquivo não tem, e diz quais em `added`. É a migração e a recuperação.
- **Se nada muda, nada é gravado** e a versão fica igual. A exceção é o arquivo ausente ou corrompido, que é sempre gravado, mesmo com `set` vazio:
  assim ele deixa de faltar.
- **`wallpaper_read`** reconhece o tipo pela assinatura dos bytes (`image/png`, `image/jpeg` ou `image/webp`). Arquivo ausente, vazio, grande
  demais ou de outro tipo devolve `type` e `data` nulos.
- **`wallpaper_replace`** com `onlyIfAbsent` não grava se `app-wallpaper` existir, mesmo vazio, e devolve `written: false`.
- **`wallpaper_remove`** troca a foto por um arquivo vazio. Assim a foto antiga de outra origem não volta na migração.

### Erros

No Tauri, o comando é recusado com `{ code, message }`. No HTTP, o corpo é o mesmo.

| `code` | HTTP | Quando |
| --- | --- | --- |
| `invalid` | 400 | pedido fora do formato ou dos limites de campo; base64 ou imagem inválida |
| `too_large` | 413 | o arquivo ou a foto passaria do limite |
| `newer_format` | 409 | `format` é um inteiro maior que 1; nada é lido nem gravado |
| `busy` | 503 | não deu para pegar a trava em 10 s, ou ela foi retomada por outro no meio |
| `io` | 500 | disco, permissão, ou a troca falhou em todas as tentativas |

`message` é para o log. O texto da tela é da interface, nos dois idiomas.

### Trava

A trava é uma **pasta**, `app-settings.lock`, com um único arquivo dentro, cujo nome é o token do dono: 32 dígitos hexadecimais, sorteados a cada
aquisição. Criar, renomear e remover pasta são operações atômicas no Windows e no Linux, e o Rust e o Node as têm sem dependência.

**Pegar:**

1. Sorteie o token `T`. Crie a pasta `app-settings.lock.T` e, dentro dela, o arquivo vazio `T`.
2. Renomeie a pasta para `app-settings.lock`. Se der certo, a trava é sua.
3. Se falhar porque ela existe (`EEXIST`, `ENOTEMPTY`, `EPERM`, `EACCES` ou `EBUSY`; no Rust, `AlreadyExists`, `DirectoryNotEmpty`,
   `PermissionDenied`, `ResourceBusy` ou o erro 32 do Windows), liste `app-settings.lock`:
   - sem nenhum arquivo: a trava está livre. Remova a pasta com `rmdir`, sem ligar para o erro, e conte isto como uma tentativa;
   - com o token `X`: conte quantas vezes **seguidas** você viu o mesmo `X`. Em 100, retome a trava (abaixo);
   - a pasta sumiu: só tente de novo.
4. Espere 50 ms e volte ao passo 2. Depois de 200 tentativas, apague a sua pasta de preparo e devolva `busy`.

**Gravar e soltar:**

1. Releia o arquivo de destino, já com a trava.
2. Escreva o conteúdo novo **dentro de `app-settings.lock/T`**, abrindo o arquivo que já existe, **sem nunca criá-lo** (`r+` no Node;
   `OpenOptions` com `write(true)` e sem `create` no Rust). Sincronize com o disco (`fsync`) e feche.
3. Renomeie `app-settings.lock/T` para `app-settings.json` ou `app-wallpaper`. Este `rename` é a troca atômica e tira o token da trava.
4. Remova a pasta `app-settings.lock` com `rmdir`. Se falhar, ela está vazia e o próximo a remove, ou já é de outro dono e não é sua.

Sem nada a gravar, ou com erro, apague `app-settings.lock/T` e faça o passo 4.

**Retomar uma trava abandonada:** apague `app-settings.lock/X`, com o nome `X` que você viu, e depois faça `rmdir` da pasta. Ignore os erros dos
dois e volte ao passo 2 de **Pegar**. Nunca apague a pasta com o que houver dentro.

Isso cumpre o que a trava precisa:

- **Dois processos não a retomam juntos:** os dois podem apagar `X`, mas só um `rename` da pasta dá certo.
- **Ninguém apaga a trava de outro dono:** quem chega atrasado tenta apagar `X`, que não existe mais, e o `rmdir` falha porque a pasta nova tem
  outro token dentro.
- **Um dono que voltou depois de perder a trava não grava:** o arquivo `T` que ele ia renomear foi apagado. O passo 2 ou o 3 falha com `ENOENT`, e
  ele devolve `busy`. Criar o arquivo no passo 2 quebraria esta garantia.
- **O abandono é contado em tentativas**, e não pela hora do arquivo: relógio ajustado e computador suspenso não fazem uma trava viva parecer velha.

Uma trava abandonada custa pelo menos 5 s ao próximo que gravar. A tela não espera, porque a mudança já foi aplicada, e a leitura também não.
Quem está com a trava apaga as pastas `app-settings.lock.*` com mais de uma hora.

### Troca com o arquivo em uso

No Windows, o `rename` falha com `EPERM`, `EACCES` ou `EBUSY` enquanto alguém lê o destino. Repita até 20 vezes, a cada 50 ms, com a trava na mão.
Se não der, devolva `io`: o arquivo antigo fica inteiro. **Nunca apague o destino antes nem escreva direto nele.** Quem lê abre, lê e fecha de uma
vez e, com um desses erros, repete até 5 vezes a cada 20 ms.

### Arquivo ausente, corrompido ou de outro formato

| Situação | `read` | `merge` e `fill` |
| --- | --- | --- |
| Ausente | `found: "absent"`, `settings: {}` | partem de `{}` |
| Vazio, truncado, JSON inválido, fora do formato ou dos limites | `found: "corrupt"`, `settings: {}`; não mexe no arquivo | copiam os bytes para `app-settings.corrupt.json`, por cima do anterior, e partem de `{}`; se a cópia falhar, `io` |
| `format` inteiro maior que 1 | `newer_format` | `newer_format` |

**Quem recupera é a janela.** Sempre que `found` não for `ok`, ela chama `fill` com a própria cópia, como na migração.

### Conflito

Em campos diferentes, os dois ficam. No mesmo campo, vale quem pegou a trava por último. Um campo que é um objeto (`keymap`, `pluginNav`,
`cliFaces`, `cliMascots`, `detailLayout`) é um campo só.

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
2. Chame `read`. Com erro, siga com a cópia local, avise uma vez e tente de novo na próxima conferência.
3. Se esta origem ainda não migrou, ou se `found` não for `ok`, chame `fill` (abaixo).
4. Para cada campo compartilhado, vale o do arquivo e, se ele não o tiver, o padrão. Aplique na tela e em `av.settings`. Não faça isto enquanto o
   `fill` do passo 3 não der certo.

**Migração, uma vez por origem**

- Antes de tudo, grave em `av.settings.before-file` o texto antigo: `{ "settings": <texto de av.settings ou null>, "done": false }`. A chave fica
  para sempre, como cópia.
- Mande no `fill` os campos **compartilhados** desse texto que, depois de `parseUserSettings`, forem diferentes de `DEFAULT_SETTINGS`. Em cada campo,
  vale a primeira origem aberta depois da atualização.
- Se houver foto em `av.appearance`, mande-a com `wallpaper_replace` e `onlyIfAbsent`. O IndexedDB não é apagado nem regravado.
- Quando os dois derem certo, marque `done: true`. Com `done: false` na abertura seguinte, repita a partir do texto guardado. Repetir não desfaz nada.

**Ao mudar uma preferência**

- Aplique na tela e em `av.settings` e mande só os campos mudados no `merge`. Um pedido por vez: o que mudar enquanto isso se junta no próximo.
- Com erro, guarde o campo na memória, avise a pessoa e mande de novo na próxima mudança ou conferência. Enquanto houver campo pendente, o valor
  dele ganha do que vier do arquivo.
- **Voltar ao padrão é um `merge` com o valor padrão.** O campo passa a existir no arquivo, chega às outras janelas como qualquer mudança e não é
  refeito pela migração de outra origem. Não há operação de apagar campo.
- Campo local vai só para `av.settings`. Nessa gravação, releia a chave e troque só os campos mudados: várias abas usam a mesma.

**Ao perceber mudanças**

- Chame `version` quando a janela ganha o foco ou fica visível, e a cada 3 s enquanto ela está visível. Escondida, não confere.
- Mudou `version`: chame `read`. Mudou `wallpaper`: chame `wallpaper_read`, se o tema usar a foto.
- Descarte a resposta de uma leitura que começou antes de um `merge` que já terminou.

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
| `helpBot`, `toolWindowStripes`, `workbenchTabs`, `pluginNav`, `titleCounts`, `showCostToday`, `showActivityButton` | Compartilhado | O que a janela mostra. `workbenchTabs` liga a barra de abas; as abas abertas são locais. |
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
| `av.appearance` (IndexedDB) | Compartilhado | A foto passa para `app-wallpaper`. O banco antigo fica como cópia. | **falta** |
| `av.agent`, `av.autonomy`, `av.layout.chatDetails` | Local | Só lidas, de versões antigas. `av.autonomy` chega ao arquivo pela migração, se `av.settings` não existir. | **falta** |
| `av.theme` | Local | Cores do tema da Loja para a primeira pintura, refeitas a partir do daemon. | sim |
| `av.opening` | Local | Posições medidas naquela janela. | sim |
| `av.settings.colors` | Local | Últimas cores experimentadas: é histórico, e não escolha. Numa lista, a última janela apagaria as da outra. | **falta** |
| `av.layout.*`: tamanhos dos painéis, `home`, `sessionDetails`, `windows`, `pluginWindows`, `panel`, `help` | Local | Tamanho, posição e abertura de painéis e blocos, que dependem da janela. | sim |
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

`av.v1` e `av.token.<token>` são subprotocolos do WebSocket, `av.askAgent` é o id de uma ação do editor e `av.conversation` é um campo de `meta` da tarefa: não são chaves de armazenamento. Quem
implementar a interface completa a tabela de Armazenamento com as que faltam.

## Casos de contrato

[`app/contract/app-settings.cases.json`](../../../app/contract/app-settings.cases.json) é lido pelos testes do Rust e do Node. Não o copie.

| Chave | O que traz |
| --- | --- |
| `constants` | nomes, limites e prazos; o teste confere que os do código são iguais |
| `cases[]` | `name`, `files` (como a pasta começa), `steps` e `after` (como ela termina); `slow` marca o que espera uma trava abandonada |
| `http[]` | método, caminho, cabeçalhos e status esperado, só para o Node; `{port}` é a porta do servidor de teste |

- **Arquivo** (`files` e `after`): `{ "json" }`, `{ "text" }`, `{ "base64" }`, `{ "repeat", "times" }` ou `{ "dir": true }`. Em `after`, `null` é
  "não existe", e `json` compara o conteúdo, e não os bytes. Caminho que `after` não cita não é conferido.
- **Passo:** `op` é o nome da operação sem `app_settings_` (`read`, `version`, `merge`, `fill`) ou sem `app_` (`wallpaper_read`,
  `wallpaper_replace`, `wallpaper_remove`). `expect` lista só os campos da saída a conferir; `added` compara sem ordem. `error` é o `code` esperado.
  `version` e `wallpaper`, com `same` ou `changed`, comparam com a versão de antes do passo.
- **Entrada:** `{ "$repeat": "a", "times": 3 }` no lugar de um valor vira `"aaa"`.
- Em todo caso, no fim, não pode sobrar `app-settings.lock` nem `app-settings.lock.*`, a não ser os que `after` cita.

Cada lado testa ainda o que não cabe em dados: vários processos ou threads somando num campo sem perder nenhuma soma; um dono que passa do prazo e
recebe `busy` sem gravar; e a troca com um leitor abrindo o arquivo sem parar. Os prazos da trava entram por parâmetro, para o teste não esperar 5 s.

Os casos e a trava foram conferidos neste estudo com um protótipo descartável. Os casos de arquivo e os de HTTP passaram num protótipo em Node. A
trava foi posta à prova por 20 s, com prazos curtos, um processo por segundo sendo morto e um dono que passava do prazo de propósito:

| Sistema | Gravadores | Gravações | Perdidas | Donos atrasados barrados | Leituras com JSON inválido |
| --- | --- | --- | --- | --- | --- |
| Windows 11 | 3 em Node e 2 em Rust | 494 | 0 | 6 | 0 de 780 |
| Linux (contêiner) | 5 em Node | 8.140 | 0 | 21 | 0 de 6.301 |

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
