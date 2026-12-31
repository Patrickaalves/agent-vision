//! Os plugins que vinham dentro do app até a 0.41 e hoje só saem pela loja (ADR 0100): My TODO, Excalidraw, Explorador, Git e Pesquisar.
//!
//! Aqui ficam só os resumos ([`super::digest`]) de cada pacote que uma versão do app já instalou. Com eles a loja reconhece uma pasta que
//! ninguém mexeu, mostra o plugin como instalado e o atualiza no lugar. **A lista não cresce:** o que a loja instala tem o resumo no
//! registro dela. Não tire um resumo daqui, ou quem ainda tem aquele pacote deixa de receber versões novas.

use std::collections::HashMap;
use std::sync::LazyLock;

static DIGESTS: LazyLock<HashMap<String, Vec<String>>> =
    LazyLock::new(|| serde_json::from_str(include_str!("distributed.json")).expect("resumos dos pacotes inválidos"));

/// O conteúdo é o de um pacote que alguma versão do app instalou.
pub(crate) fn came_with_app(id: &str, digest: &str) -> bool {
    DIGESTS.get(id).is_some_and(|known| known.iter().any(|known| known == digest))
}
