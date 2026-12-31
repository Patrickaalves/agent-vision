//! O que a loja entrega e vira algo do usuário (ADR 0101): conexão, skill, preset e workflow. O daemon baixa e confere o pacote; daqui em
//! diante cada item é de quem já cuida dele, e a loja só se lembra do que criou ([`Placed`]).
//!
//! - **Nada age sozinho ao chegar.** A conexão entra desligada, a skill não vale em lugar nenhum, e o preset e o workflow esperam ser
//!   escolhidos.
//! - **O que a pessoa mudou é dela.** O resumo do texto guardado em [`Placed::hash`] diz se ela mexeu: numa atualização, o item dela só é trocado
//!   se ela pedir, e o que ela apagou não volta. Fora do texto (CLI, modelo, credencial, onde vale), cada campo segue a loja só enquanto
//!   estiver como a loja o deixou.
//! - **Um servidor que passa a pedir ou receber outra coisa volta desligado**, e também o que ganha uma ferramenta ou passa a tratar outra como
//!   leitura. Só uma versão nova do mesmo comando continua ligada.
//! - **Nome já usado ganha um número**, e o preset do pacote cita a skill pelo nome que ela recebeu.
//! - **Tirado do ar**, o servidor desliga e a skill deixa de chegar aos agents, até uma versão corrigida. O preset e o workflow só agem quando
//!   alguém os escolhe: a tela avisa, e a pessoa decide.
//! - **Remover** apaga o que está como a loja deixou. O que a pessoa mudou fica, e passa a ser só dela.

use std::collections::{BTreeMap, BTreeSet};

use chrono::Utc;
use uuid::Uuid;

use super::{Manager, ManagerError, Result};
use crate::connections::{Connection, ConnectionInput, ConnectionTransport, Credential, CredentialSource};
use crate::model::{Preset, PresetInput};
use crate::packages::library::{PresetSpec, ServerSpec, Texts, only_version_changed};
use crate::packages::{InstalledPackage, ItemKind, Language, Mine, PackageItem, Placed, PlannedChange, PlannedFile, PlannedItem};
use crate::skills::{STORE_ORIGIN, SkillPlace, SkillSource};
use crate::workflows::templates::with_name;

/// O que chegou da loja, já conferido.
pub struct Delivery<'a> {
    pub package: &'a InstalledPackage,
    /// Os textos de cada item, pelo `id` dele ([`crate::packages::library::texts`]).
    pub texts: &'a BTreeMap<String, Texts>,
    pub language: Language,
    /// Os itens mudados ou apagados que a pessoa quer de volta como a loja os traz.
    pub replace: &'a [String],
}

/// Como está o que um pacote criou.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct PackageState {
    /// Ao menos um item continua aqui.
    pub present: bool,
    /// Os itens que a pessoa mudou.
    pub edited: Vec<String>,
}

/// Um item como está agora: o nome (ou o id, num preset) e o texto.
struct Here {
    target: String,
    texts: Texts,
}

fn hash(texts: &Texts) -> String {
    crate::workflows::run::sha256_hex(&serde_json::to_string(texts).unwrap_or_default())
}

fn one(text: impl Into<String>) -> Texts {
    Texts::from([(String::new(), text.into())])
}

/// O servidor em palavras: o que roda, ou para onde o pedido vai.
fn server_text(transport: &ConnectionTransport) -> String {
    match transport {
        ConnectionTransport::Http { url } => url.clone(),
        ConnectionTransport::Stdio { command, env, cwd } => {
            let part = |arg: &String| if arg.is_empty() || arg.contains(|c: char| c.is_whitespace() || matches!(c, '"' | '\\')) { format!("{arg:?}") } else { arg.clone() };
            let mut lines = vec![command.iter().map(part).collect::<Vec<_>>().join(" ")];
            lines.extend(env.iter().map(|(key, value)| format!("{key}={value}")));
            lines.extend(cwd.iter().map(|dir| format!("cwd: {dir}")));
            lines.join("\n")
        }
    }
}

/// `base`, ou `base` com o primeiro número livre.
fn free(base: &str, join: &str, most: usize, taken: impl Fn(&str) -> bool) -> String {
    if !taken(base) {
        return base.to_owned();
    }
    let short: String = base.chars().take(most - 4).collect();
    (2..).map(|n| format!("{}{join}{n}", short.trim_end())).find(|name| !taken(name)).expect("sempre há um número livre")
}

/// `now` enquanto ninguém o mudou; senão, o que a pessoa escolheu.
fn follow<T: PartialEq>(now: T, old: &T, new: T) -> T {
    if now == *old { new } else { now }
}

fn origin(package: &str, item: &str) -> String {
    format!("{package}/{item}")
}

fn note(server: &ServerSpec, language: Language) -> Option<String> {
    let ask = server.credential.as_ref()?;
    Some(match (language, ask.optional) {
        (Language::Pt, false) => format!("Falta a chave: defina {} no ambiente do daemon ou guarde-a no cofre e escolha aqui.", ask.var),
        (Language::Pt, true) => format!("Funciona sem chave. Se tiver uma ({}), escolha aqui de onde ela vem.", ask.var),
        (Language::En, false) => format!("The key is missing: set {} in the daemon environment, or keep it in the vault and pick it here.", ask.var),
        (Language::En, true) => format!("Works without a key. If you have one ({}), pick where it comes from here.", ask.var),
    })
}

impl Manager {
    /// O item como está agora; `None` se a pessoa o apagou.
    fn placed_now(&self, package: &str, item: &PackageItem, placed: &Placed) -> Result<Option<Here>> {
        Ok(match &item.kind {
            ItemKind::Connection { .. } => self.connection_from(package, &item.id)?.map(|c| Here { texts: one(server_text(&c.transport)), target: c.name }),
            ItemKind::Skill { .. } => {
                let sources = self.skill_sources()?;
                let name = sources.into_iter().find(|(_, source)| source.is_from_store(package, &item.id)).map(|(name, _)| name);
                name.and_then(|name| Some(Here { texts: self.skill_library().texts(&name).ok()?, target: name }))
            }
            ItemKind::Preset { .. } => self.preset_at(&placed.target)?.map(|p| Here { target: p.id.to_string(), texts: one(p.instructions) }),
            ItemKind::Workflow { .. } => match self.workflow_file(&placed.target) {
                Ok(file) => Some(Here { target: file.name, texts: one(file.source) }),
                Err(ManagerError::WorkflowNotFound(_)) => None,
                Err(e) => return Err(e),
            },
            _ => None,
        })
    }

    fn connection_from(&self, package: &str, item: &str) -> Result<Option<Connection>> {
        let origin = origin(package, item);
        Ok(self.connections()?.into_iter().find(|c| c.package.as_deref() == Some(origin.as_str())))
    }

    fn preset_at(&self, id: &str) -> Result<Option<Preset>> {
        Ok(self.presets()?.into_iter().find(|p| p.id.to_string() == id))
    }

    /// O nome livre para o item. No preset, o que a pessoa vai ler.
    fn name_for(&self, item: &PackageItem, language: Language) -> Result<String> {
        Ok(match &item.kind {
            ItemKind::Connection { .. } => {
                let all = self.connections()?;
                free(&item.id, "-", 32, |name| all.iter().any(|c| c.name == name))
            }
            ItemKind::Skill { .. } => {
                let library = self.skill_library();
                free(&item.id, "-", 64, |name| library.exists(name))
            }
            ItemKind::Workflow { .. } => {
                let all = self.workflows()?;
                free(&item.id, "-", 64, |name| all.iter().any(|w| w.name == name))
            }
            _ => {
                let all = self.presets()?;
                free(item.name.get(language), " ", 40, |name| all.iter().any(|p| p.name.eq_ignore_ascii_case(name)))
            }
        })
    }

    /// O texto que a loja traz, como ficaria aqui com o nome `target`.
    fn brought(&self, item: &PackageItem, texts: &BTreeMap<String, Texts>, target: &str) -> Result<Texts> {
        let own = || texts.get(&item.id).ok_or_else(|| ManagerError::Invalid(format!("falta o texto de {}", item.id)));
        Ok(match &item.kind {
            ItemKind::Connection { server, .. } => one(server_text(&server.transport)),
            ItemKind::Preset { preset } => one(preset.instructions.trim()),
            ItemKind::Workflow { .. } => own()?.iter().map(|(path, text)| (path.clone(), with_name(text, target))).collect(),
            _ => own()?.clone(),
        })
    }

    /// O que instalar `next` faria, sem mudar nada. `old` é o que está aqui.
    pub fn plan_package(&self, old: Option<&InstalledPackage>, next: &Delivery) -> Result<Vec<PlannedItem>> {
        let id = next.package.id.as_str();
        let before = |item: &PackageItem| {
            let placed = old.and_then(|old| old.placed.iter().find(|p| p.item == item.id));
            Ok::<_, ManagerError>((placed, placed.map(|placed| self.placed_now(id, item, placed)).transpose()?.flatten()))
        };
        let mut out = Vec::new();
        for item in &next.package.items {
            let (placed, here) = before(item)?;
            let target = match &here {
                Some(here) => here.target.clone(),
                None => self.name_for(item, next.language)?,
            };
            let after = self.brought(item, next.texts, &target)?;
            let known = old.and_then(|old| old.items.iter().find(|i| i.id == item.id));
            let (change, mine) = match (placed, &here) {
                (None, _) => (PlannedChange::Create, None),
                (Some(_), None) => (PlannedChange::Create, Some(Mine::Gone)),
                (Some(placed), Some(here)) => {
                    let same = hash(&after) == placed.hash && known.is_some_and(|known| known.kind == item.kind);
                    (if same { PlannedChange::Same } else { PlannedChange::Update }, (hash(&here.texts) != placed.hash).then_some(Mine::Edited))
                }
            };
            let twin = match &item.kind {
                ItemKind::Connection { server, .. } if change == PlannedChange::Create => self.connections()?.into_iter().find(|c| c.transport == server.transport).map(|c| c.name),
                _ => None,
            };
            let target = self.shown(item, target)?;
            out.push(PlannedItem { id: item.id.clone(), target, change, mine, files: files(here.map(|here| here.texts), Some(after)), twin });
        }
        for item in old.iter().flat_map(|old| &old.items).filter(|item| !next.package.items.iter().any(|next| next.id == item.id)) {
            if let (Some(placed), Some(here)) = before(item)? {
                let mine = (hash(&here.texts) != placed.hash).then_some(Mine::Edited);
                out.push(PlannedItem { id: item.id.clone(), target: self.shown(item, here.target)?, change: PlannedChange::Remove, mine, files: files(Some(here.texts), None), twin: None });
            }
        }
        Ok(out)
    }

    /// Um preset guarda o id, e a pessoa lê o nome.
    fn shown(&self, item: &PackageItem, target: String) -> Result<String> {
        match &item.kind {
            ItemKind::Preset { .. } => Ok(self.preset_at(&target)?.map_or(target, |p| p.name)),
            _ => Ok(target),
        }
    }

    /// Cria, troca e tira o que o pacote traz. `placed` é o que a loja já tinha criado e sai em dia, também quando algo falha no meio: quem chama
    /// o guarda, ou desfaz.
    pub fn place_package(&self, old: Option<&InstalledPackage>, next: &Delivery, placed: &mut Vec<Placed>) -> Result<()> {
        let id = next.package.id.as_str();
        // A skill vem antes de quem a cita.
        let mut items: Vec<&PackageItem> = next.package.items.iter().collect();
        items.sort_by_key(|item| !matches!(item.kind, ItemKind::Skill { .. }));
        for item in items {
            let at = placed.iter().position(|p| p.item == item.id);
            let here = at.map(|at| self.placed_now(id, item, &placed[at])).transpose()?.flatten();
            let wanted = next.replace.contains(&item.id);
            if let Some(at) = at
                && !wanted
                && here.as_ref().is_none_or(|here| hash(&here.texts) != placed[at].hash)
            {
                continue;
            }
            let known = old.and_then(|old| old.items.iter().find(|i| i.id == item.id));
            let target = match (&here, known) {
                // Sem o item anterior, uma atualização que falhou no meio já o criou: é ele que segue, e não outro com um número no nome.
                (Some(here), known) => self.update_item(next, item, known.unwrap_or(item), &here.target, placed)?,
                (None, _) => self.create_item(next, item, placed)?,
            };
            let name = if matches!(item.kind, ItemKind::Preset { .. }) { "" } else { target.as_str() };
            let entry = Placed { item: item.id.clone(), hash: hash(&self.brought(item, next.texts, name)?), target };
            match at {
                Some(at) => placed[at] = entry,
                None => placed.push(entry),
            }
        }
        for item in old.iter().flat_map(|old| &old.items).filter(|item| !next.package.items.iter().any(|next| next.id == item.id)) {
            self.take_out(id, item, placed)?;
        }
        Ok(())
    }

    fn create_item(&self, next: &Delivery, item: &PackageItem, placed: &[Placed]) -> Result<String> {
        let id = next.package.id.as_str();
        let name = self.name_for(item, next.language)?;
        match &item.kind {
            ItemKind::Connection { server, .. } => {
                let description = next.package.summary.get(next.language).to_owned();
                let input = ConnectionInput { note: note(server, next.language), ..server.input(&name, description, false) };
                Ok(self.save_connection_from(None, input, Some(origin(id, &item.id)))?.name)
            }
            ItemKind::Skill { .. } => self.put_skill(next, item, &name),
            ItemKind::Preset { preset } => {
                let level = preset.level.map(|level| self.model_levels().map(|levels| levels.get(level).clone())).transpose()?;
                let input = PresetInput {
                    name,
                    description: preset.description.get(next.language).to_owned(),
                    agent: level.as_ref().map_or_else(|| self.default_agent(), |target| target.agent),
                    model: level.as_ref().and_then(|target| target.model.clone()),
                    effort: level.and_then(|target| target.effort),
                    autonomy: preset.autonomy,
                    isolated: preset.isolated,
                    instructions: preset.instructions.clone(),
                    delegates_to: Vec::new(),
                    mcp_servers: Vec::new(),
                    plugin_tools: Vec::new(),
                    connections: Vec::new(),
                    skills: self.skill_names(id, preset, placed)?,
                    avatar: None,
                };
                Ok(self.create_preset(input)?.id.to_string())
            }
            ItemKind::Workflow { .. } => {
                let text = self.brought(item, next.texts, &name)?.remove("").unwrap_or_default();
                Ok(self.create_workflow(&name, &text)?.name)
            }
            _ => Err(ManagerError::Invalid(format!("{} não é um item da biblioteca", item.id))),
        }
    }

    fn update_item(&self, next: &Delivery, item: &PackageItem, known: &PackageItem, target: &str, placed: &[Placed]) -> Result<String> {
        let id = next.package.id.as_str();
        match (&item.kind, &known.kind) {
            (ItemKind::Connection { server, .. }, ItemKind::Connection { server: before, .. }) => {
                let now = self.connection(target)?;
                let input = follow_server(now, before, server, next.language);
                Ok(self.save_connection_from(Some(target), input, Some(origin(id, &item.id)))?.name)
            }
            (ItemKind::Skill { .. }, _) => self.put_skill(next, item, target),
            (ItemKind::Preset { preset }, ItemKind::Preset { preset: before }) => {
                let missing = || ManagerError::Invalid(format!("o preset de {} não existe mais", item.id));
                let now = self.preset_at(target)?.ok_or_else(missing)?;
                let (old_skills, skills) = (self.skill_names(id, before, placed)?, self.skill_names(id, preset, placed)?);
                let was = if now.description == before.description.en { &before.description.en } else { &before.description.pt };
                let input = PresetInput {
                    description: follow(now.description, was, preset.description.get(next.language).to_owned()),
                    autonomy: follow(now.autonomy, &before.autonomy, preset.autonomy),
                    isolated: follow(now.isolated, &before.isolated, preset.isolated),
                    skills: follow(now.skills, &old_skills, skills),
                    instructions: preset.instructions.clone(),
                    name: now.name,
                    agent: now.agent,
                    model: now.model,
                    effort: now.effort,
                    delegates_to: now.delegates_to,
                    mcp_servers: Vec::new(),
                    plugin_tools: now.plugin_tools,
                    connections: now.connections,
                    avatar: now.avatar,
                };
                Ok(self.update_preset(now.id, input)?.id.to_string())
            }
            (ItemKind::Workflow { .. }, _) => {
                let text = self.brought(item, next.texts, target)?.remove("").unwrap_or_default();
                Ok(self.save_workflow(target, &text, None)?.name)
            }
            _ => Err(ManagerError::Invalid(format!("{} mudou de tipo na loja: remova o pacote e instale de novo", item.id))),
        }
    }

    fn put_skill(&self, next: &Delivery, item: &PackageItem, name: &str) -> Result<String> {
        super::connections::check_skill_name(name)?;
        let library = self.skill_library();
        let bad = |e: anyhow::Error| ManagerError::Invalid(e.to_string());
        library.put(name, &self.brought(item, next.texts, name)?).map_err(bad)?;
        let source = SkillSource {
            origin: STORE_ORIGIN.into(),
            place: SkillPlace::User,
            place_name: Some(next.package.id.clone()),
            path: item.id.clone(),
            hash: library.hash(name).map_err(bad)?,
            imported_at: Utc::now(),
            blocked: None,
        };
        self.save_skill_source(name, source)?;
        Ok(name.to_owned())
    }

    /// Os nomes que as skills citadas pelo preset receberam aqui. A que a pessoa apagou fica de fora.
    fn skill_names(&self, package: &str, preset: &PresetSpec, placed: &[Placed]) -> Result<Vec<String>> {
        let sources = self.skill_sources()?;
        let found = |id: &String| {
            placed.iter().find(|p| p.item == *id)?;
            sources.iter().find(|(_, source)| source.is_from_store(package, id)).map(|(name, _)| name.clone())
        };
        Ok(preset.skills.iter().filter_map(found).collect())
    }

    /// Apaga o item, se ele está como a loja o deixou; senão, só o solta da loja.
    fn take_out(&self, package: &str, item: &PackageItem, placed: &mut Vec<Placed>) -> Result<()> {
        let Some(at) = placed.iter().position(|p| p.item == item.id) else { return Ok(()) };
        if let Some(here) = self.placed_now(package, item, &placed[at])? {
            let edited = hash(&here.texts) != placed[at].hash;
            match &item.kind {
                ItemKind::Connection { .. } if edited => {
                    let connection = Connection { package: None, blocked: None, ..self.connection(&here.target)? };
                    self.inner.store.save_connection(&connection, None)?;
                }
                ItemKind::Skill { .. } if edited => self.forget_skill_source(&here.target)?,
                _ if edited => {}
                ItemKind::Connection { .. } => self.delete_connection(&here.target)?,
                ItemKind::Skill { .. } => self.delete_skill(&here.target)?,
                ItemKind::Preset { .. } => self.delete_preset(Uuid::parse_str(&here.target).map_err(anyhow::Error::from)?)?,
                _ => self.delete_workflow(&here.target)?,
            }
        }
        placed.remove(at);
        Ok(())
    }

    /// Tira daqui o que o pacote criou.
    pub fn remove_package(&self, package: &InstalledPackage) -> Result<()> {
        let mut placed = package.placed.clone();
        // Quem cita sai antes: apagar a skill primeiro mudaria a lista do preset à toa.
        for item in package.items.iter().rev() {
            self.take_out(&package.id, item, &mut placed)?;
        }
        Ok(())
    }

    pub fn package_state(&self, package: &InstalledPackage) -> Result<PackageState> {
        let mut state = PackageState::default();
        for item in &package.items {
            let Some(placed) = package.placed.iter().find(|p| p.item == item.id) else { continue };
            let Some(here) = self.placed_now(&package.id, item, placed)? else { continue };
            state.present = true;
            if hash(&here.texts) != placed.hash {
                state.edited.push(item.id.clone());
            }
        }
        Ok(state)
    }

    /// Bloqueia (com o motivo) ou libera o que o pacote criou. Devolve os nomes das conexões que mudaram, para o daemon soltar o processo delas.
    /// Liberar não religa nada.
    pub fn block_package(&self, package: &InstalledPackage, reason: Option<&str>) -> Result<Vec<String>> {
        let mut changed = Vec::new();
        for item in &package.items {
            let Some(placed) = package.placed.iter().find(|p| p.item == item.id) else { continue };
            // O que a pessoa reescreveu não é mais o que a loja tirou do ar. Liberar vale para tudo.
            let Some(here) = self.placed_now(&package.id, item, placed)?.filter(|here| reason.is_none() || hash(&here.texts) == placed.hash) else { continue };
            let wanted = reason.map(str::to_owned);
            match &item.kind {
                ItemKind::Connection { .. } => {
                    let now = self.connection(&here.target)?;
                    if now.blocked != wanted {
                        let enabled = now.enabled && reason.is_none();
                        self.inner.store.save_connection(&Connection { blocked: wanted, enabled, updated_at: Utc::now(), ..now }, None)?;
                        changed.push(here.target);
                    }
                }
                ItemKind::Skill { .. } => {
                    let Some(now) = self.skill_sources()?.remove(&here.target) else { continue };
                    if now.blocked != wanted {
                        self.save_skill_source(&here.target, SkillSource { blocked: wanted, ..now })?;
                    }
                }
                _ => {}
            }
        }
        Ok(changed)
    }
}

/// Se a lista de ferramentas passa a deixar alguma de fora dela entrar. `None`: não há lista, e entra qualquer uma.
fn widens(old: Option<&[String]>, new: Option<&[String]>) -> bool {
    match (old, new) {
        (None, None) => false,
        // Trocar uma lista pela marcação do servidor, ou o contrário, muda quem decide.
        (None, Some(_)) | (Some(_), None) => true,
        (Some(old), Some(new)) => new.iter().any(|tool| !old.contains(tool)),
    }
}

/// A conexão na versão nova do servidor, com o que a pessoa escolheu.
fn follow_server(now: Connection, before: &ServerSpec, after: &ServerSpec, language: Language) -> ConnectionInput {
    let here = ServerSpec { transport: now.transport.clone(), ..before.clone() };
    let mut same = only_version_changed(&here, after);
    let mut input = now.input();
    input.tools = follow(input.tools, &before.tools, after.tools.clone());
    input.read_tools = follow(input.read_tools, &before.read_tools, after.read_tools.clone());
    // Uma lista vazia em `tools` são todas: estreitar não pede nada, e abrir pede.
    let limit = |tools: &[String]| (!tools.is_empty()).then(|| tools.to_vec());
    let (had, has) = (limit(&now.tools), limit(&input.tools));
    same &= has.is_some() && had.is_none() || !widens(had.as_deref(), has.as_deref());
    // Uma ferramenta que passa a contar como leitura chega às tarefas de só leitura.
    same &= !widens(now.read_tools.as_deref(), input.read_tools.as_deref());
    input.transport = after.transport.clone();
    if before.credential != after.credential {
        let old_var = before.credential.as_ref().map(|ask| CredentialSource::Env { var: ask.var.clone() });
        input.credential = match (&after.credential, input.credential) {
            (None, _) => None,
            (Some(ask), None) if ask.optional => None,
            (Some(ask), now) => {
                let own = now.map(|c| c.source).filter(|source| Some(source) != old_var.as_ref());
                Some(Credential { source: own.unwrap_or_else(|| CredentialSource::Env { var: ask.var.clone() }), target: ask.target.clone() })
            }
        };
        input.note = note(after, language);
    }
    // Ele passou a receber ou a poder outra coisa: a pessoa decide de novo.
    input.enabled &= same;
    input
}

/// Os textos lado a lado, pelo caminho.
fn files(before: Option<Texts>, after: Option<Texts>) -> Vec<PlannedFile> {
    let (mut before, mut after) = (before.unwrap_or_default(), after.unwrap_or_default());
    let paths: BTreeSet<String> = before.keys().chain(after.keys()).cloned().collect();
    paths.into_iter().map(|path| PlannedFile { before: before.remove(&path), after: after.remove(&path), path }).collect()
}

#[cfg(test)]
mod tests;
