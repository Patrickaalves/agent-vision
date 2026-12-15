//! Loja de apps no daemon (ADR 0043). O contrato (`app.yaml`, `index.yaml`, plano e registro) fica em
//! `av_core::apps`; aqui fica o que precisa de rede, disco e jobs.
//!
//! - [`sources`]: as fontes cadastradas (em `settings`) e a porta para o cofre, que dá o segredo da autenticação
//!   pelo nome.
//! - [`fetch`]: a busca do índice e dos arquivos, com cache por hash e `ETag`, tetos, conferência do SHA-256 de cada
//!   arquivo antes de gravar e o cabeçalho de autenticação só na origem da base.
//! - [`install`]: o plano (com o `plan_hash`), a instalação como job e a remoção que só apaga o que não foi editado.
//!
//! Regras:
//!
//! - **HTTP de saída só aqui** (o core não tem rede, ADR 0005), com prazo e teto de tamanho em todo pedido.
//! - **Tudo o que vem da fonte é não confiável**: passa pela leitura estrita do core e pela conferência do hash
//!   antes de ser lido ou gravado.
//! - Cadastrar, remover e confiar numa fonte é do token mestre (as rotas chegam no LO-4).

// As rotas e o estado do daemon que usam este módulo chegam no LO-4; até lá, só os testes o chamam.
#![allow(dead_code, reason = "as rotas da loja chegam no LO-4")]

pub(crate) mod fetch;
pub(crate) mod install;
pub(crate) mod sources;
