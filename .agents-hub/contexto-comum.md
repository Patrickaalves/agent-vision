# Regras comuns de toda tarefa do agent-vision

Este texto vai no início de cada tarefa que o hub despacha. O projeto é o agent-vision: daemon e CLI em Rust
(`crates/core`, `crates/daemon`, `crates/cli`), app Tauri + React em `app/`. Siga junto o `AGENTS.md` da raiz e o
`//!` do topo de cada módulo que tocar: são as regras que não podem ser quebradas.

## O plano

- O plano inteiro está em `docs/contribuir/roteiro-agents-hub.md`. Leia a seção do recurso do seu passo antes de editar.
- O desenho vem do agents-hub (Go), que serve **só de referência de leitura**, em
  `C:/Users/patri/Documents/desenvolvimento/projetos_go/agents-hub`. Não copie código Go: traga o modelo e as regras, e
  escreva no estilo do agent-vision. Nunca edite nada lá.
- O trabalho vai virar PR para o projeto original. Escreva como o autor dele escreveria: módulos pequenos e isolados,
  poucas linhas nos arquivos centrais (`model.rs`, `store.rs`, `routes/mod.rs`, `scopes.rs`, `api.ts`, `router.tsx`),
  sem nada que cite o agents-hub no código ou nos textos.

## Escopo

- Altere só os arquivos liberados na tarefa. Se precisar de outro, não mexa nele e explique no relatório.
- Código e nomes em inglês; comentários, docs, testes e textos da interface em português do Brasil (o app também tem
  `en`: toda chave de texto nova entra em `en` e `pt`).
- Dependência nova só quando a tarefa disser qual.
- Processo só por `av_core::process`, caminho por `av_core::paths`, shell por `av_core::shell`, git por `git2`.
- Segredo nunca em log, banco, argv, evento ou resposta da API.
- Toda rota nova tem decisão em `crates/daemon/src/scopes.rs` e entra em `docs/referencia/api-rest.md`. Variável
  `AV_*` nova entra em `docs/referencia/ambiente.md`. Ferramenta MCP nova entra na tabela `TOOLS`
  (`crates/core/src/orchestration.rs`), em `docs/referencia/mcp.md` e, se a skill citar, em
  `crates/core/src/agent_vision_skill.md`.
- Tipo novo que vai para o app usa `#[derive(ts_rs::TS)]` e `#[ts(export, export_to = "core.ts")]`. Depois rode
  `cargo bindings` para regerar `app/src/bindings/core.ts`, que também é liberado nesse caso.
- Banco: SQLite com JSON na coluna `data` (ADR 0002), `CREATE TABLE IF NOT EXISTS` no `init()` do submódulo de
  `crates/core/src/store/`. O banco que já existe precisa continuar abrindo.
- Decisão humana (aprovar, responder) só por rota do token mestre. MCP e token de tarefa nunca aprovam nem respondem.

## Verificar

- Se `cargo` ou `pnpm` não estiverem no PATH, use o caminho completo: `C:/Users/patri/.cargo/bin/cargo.exe` e
  `C:/nvm4w/nodejs/pnpm.cmd`.

- Rode **só** `cargo check -p <crate>` (e `cargo clippy -p <crate> --all-targets -- -D warnings`) nos crates que
  tocou, sempre com `--target-dir C:/Users/patri/.cache/av-target/agents`, para dividir a compilação com os outros
  agentes. Se o cargo disser que espera a trava do diretório, aguarde: é outro agente compilando.
- No app: `pnpm --dir app install --frozen-lockfile` uma vez, se não houver `app/node_modules`, e depois
  `pnpm --dir app typecheck`.
- **Não rode testes** (`cargo test`, `pnpm test`): quem testa é o coordenador, no lote. Escreva os testes que o
  critério pede (`#[cfg(test)]` ao lado do código, `crates/*/tests/`, `app/src/**/*.agent.test.tsx`) e liste-os no
  relatório. A única exceção é o `cargo bindings`.
- Não faça commit, add, checkout, reset nem mude de branch.

## Relatório final

Em português e curto: arquivos criados e alterados, decisões tomadas, testes escritos, comandos que você realmente
rodou com o resultado, e o que ficou pendente.
