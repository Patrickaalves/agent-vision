//! Loja de apps no daemon (ADR 0050). O contrato (`app.yaml`, `index.yaml`, plano e registro) fica em
//! `av_core::apps`; aqui fica o que precisa de rede, disco e jobs.
//!
//! - [`catalog`]: o catálogo oficial embutido no build (`apps/catalog.json`), a fonte `official`, sem rede.
//! - [`sources`]: as fontes cadastradas (em `settings`) e a porta para o cofre, que dá o segredo da autenticação
//!   pelo nome.
//! - [`fetch`]: a busca do índice e dos arquivos, com cache por hash e `ETag`, tetos, conferência do SHA-256 de cada
//!   arquivo antes de gravar e o cabeçalho de autenticação só na origem da base.
//! - [`screens`]: as telas dos apps instalados, gravadas na pasta de dados e conferidas de novo a cada leitura.
//! - [`publish`]: empacotar um app com o que a pessoa tem aqui, numa loja local (`<dados>/apps/local`).
//! - [`install`]: o plano (com o `plan_hash`), a instalação como job e a remoção que só apaga o que não foi editado.
//!
//! Regras:
//!
//! - **HTTP de saída só aqui** (o core não tem rede, ADR 0005), com prazo e teto de tamanho em todo pedido.
//! - **Tudo o que vem da fonte é não confiável**: passa pela leitura estrita do core e pela conferência do hash
//!   antes de ser lido ou gravado.
//! - Cadastrar, remover e confiar numa fonte, planejar, instalar e remover são do token mestre (`routes/apps.rs`,
//!   sem linha em `scopes.rs`).

pub(crate) mod catalog;
pub(crate) mod fetch;
pub(crate) mod install;
pub(crate) mod publish;
pub(crate) mod screens;
pub(crate) mod sources;
