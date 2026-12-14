//! Os nomes do cofre, para o daemon: o registro (`vault_names`) fica no [`crate::store`], e o valor, no chaveiro
//! do sistema, que só o daemon conhece. **Nada aqui recebe ou devolve um valor.**

use crate::store::VaultName;

use super::{Manager, Result};

impl Manager {
    /// Os nomes registrados no cofre, em ordem alfabética.
    pub fn vault_names(&self) -> Result<Vec<VaultName>> {
        Ok(self.inner.store.vault_names()?)
    }

    /// Registra o nome (quem chama já gravou o valor no chaveiro). Já existindo, não muda nada.
    pub fn vault_add(&self, name: &str) -> Result<()> {
        Ok(self.inner.store.vault_add(name)?)
    }

    /// Tira o nome do registro. Devolve se ele estava lá.
    pub fn vault_remove(&self, name: &str) -> Result<bool> {
        Ok(self.inner.store.vault_remove(name)?)
    }
}
