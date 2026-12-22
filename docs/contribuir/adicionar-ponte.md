# Transformar uma integração em plugin (ponte)

Toda integração do daemon com um serviço de fora (uma CLI com o login do usuário, uma API, uma pasta escolhida) é
ligada por um plugin oficial: a **ponte** ([ADR 0065](decisoes/0065-integracoes-como-plugins.md)). O código continua no
daemon; o plugin é o pacote que o usuário instala e aprova para ligar a integração. Este é o passo a passo para uma
integração nova, ou para converter uma que ainda fica ligada para todo mundo.

## 1. A linha em `BRIDGES`

Em `crates/daemon/src/plugins/bridges.rs`, acrescente a ponte em `BRIDGES` e o id em `bridges::id`:

```rust
Bridge { id: "jira", resolves: false },
```

`resolves: true` só para integração com mais de um caminho até o serviço, em que o plugin escolhe a ordem
(veja ai-memory e Code Index em `plugins/integration.rs`). O id é o nome da pasta em `plugins/`.

## 2. O pacote em `plugins/<id>`

Copie uma ponte que só liga, como `plugins/github`: `plugin.toml`, `package.toml`, `main.py`, `README.md` e `LICENSE`
(o `av_plugin_sdk.py` o script copia). O `plugin.toml` não pede rede, escopos nem ferramentas: quem fala com o serviço
é o daemon. O `README.md` diz o que a integração precisa (CLI, login) e onde fica a configuração dela.

Depois rode, na raiz:

```sh
python3 scripts/plugin-catalog.py
```

O teste `toda_ponte_tem_pacote_no_catalogo_oficial` falha se a pasta faltar no catálogo.

## 3. O portão no código nativo

Ache o ponto por onde toda chamada da integração passa (a abertura da CLI, o cliente HTTP, a leitura da
configuração que liga a integração) e pergunte ao portão:

- no daemon: `s.plugin_hosts.bridges().enabled(id::JIRA)`, ou guarde o `Gate` na estrutura da integração, como
  `Environments::allow`;
- no core, que não conhece plugins: `manager.bridge_enabled("jira")`, que o daemon registra com
  `Manager::set_bridge_gate`.

Desligada, a integração responde o erro de `bridges::disabled(id)` (o app reconhece pelo começo, "plugin <id>
desligado"), some das listas e não entra no catálogo de ferramentas das tarefas. Não apague a configuração salva: a
tela continua mostrando o que o usuário escolheu, e só o uso é cortado. Uma ponte por ponto de corte: não espalhe a
checagem por rotas e telas.

**Vigia da integração.** Um laço que acorda sozinho (consulta periódica) ou trabalha ao subir não roda com a ponte
desligada: suba-o por `bridges::supervise(gate, id::JIRA, || spawn_watch(...))` no `serve` (`lib.rs`), que o
sobe quando a ponte liga e o derruba quando desliga. Quem só escuta o barramento e precisa assinar antes de o daemon
religar as tarefas (como o handoff do ai-memory) fica de pé e confere o portão na hora de agir.

## 4. Testes e documentação

- Os testes do roteador usam `Config::for_tests()`, com `native_bridges = true`: tudo nativo, como no Windows. Para
  testar o corte, monte o daemon com `native_bridges: false` e confira que a integração responde desligada sem o
  plugin.
- No app, a aba Sistema já lista a ponte (campo `bridges` de `GET /api/system`). Na tela da integração, use
  `BridgeNotice` com o id para avisar quando o plugin falta.
- Atualize o guia da integração em `docs/guias/integracoes/` com a frase "no Linux, instale e aprove o plugin
  oficial `<id>`" e a tabela de `plugins/README.md`.
