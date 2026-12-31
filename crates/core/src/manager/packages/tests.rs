use serde_json::{Value, json};

use super::*;
use crate::model::Autonomy;
use crate::skills::SkillFlags;

struct Desk {
    m: Manager,
    here: Option<InstalledPackage>,
    _dir: tempfile::TempDir,
}

const YAML: &str = "version: 3\nname: ler\nsteps:\n  - {id: a, level: standard, permission: read-only, prompt: leia}\n";
const SKILL: &str = "---\nname: adr\ndescription: Escreve decisões.\n---\nUm\n";

fn guide(version: &str, skill: &str, instructions: &str, yaml: &str) -> (InstalledPackage, BTreeMap<String, Texts>) {
    let named = |mut value: Value| {
        value["name"] = json!({ "pt": "Autor de ADR", "en": "ADR writer" });
        value
    };
    let items = json!([
        named(json!({ "id": "autor", "type": "preset", "preset": { "description": { "pt": "Escreve", "en": "Writes" }, "instructions": instructions, "autonomy": "read_only", "skills": ["adr"] } })),
        named(json!({ "id": "adr", "type": "skill", "path": "adr", "files": ["SKILL.md"] })),
        named(json!({ "id": "ler", "type": "workflow", "path": "ler.yaml", "access": "read_only" })),
    ]);
    let texts = BTreeMap::from([("adr".into(), Texts::from([("SKILL.md".into(), skill.into())])), ("ler".into(), one(yaml))]);
    (package("adr-kit", version, items), texts)
}

fn package(id: &str, version: &str, items: Value) -> InstalledPackage {
    let package: InstalledPackage = serde_json::from_value(json!({
        "id": id, "version": version, "sha256": "0", "name": { "pt": "Um", "en": "One" }, "summary": { "pt": "Resumo", "en": "Summary" },
        "author": "a", "license": "MIT", "installed_at": "2026-12-31T00:00:00Z", "items": items,
    }))
    .unwrap();
    package.check().unwrap();
    package
}

fn server(version: &str, transport: Value, credential: Value) -> (InstalledPackage, BTreeMap<String, Texts>) {
    let item = json!([{ "id": "um", "name": { "pt": "Um", "en": "One" }, "type": "connection", "server": { "transport": transport, "credential": credential } }]);
    (package("um-mcp", version, item), BTreeMap::new())
}

fn stdio(package: &str) -> Value {
    json!({ "kind": "stdio", "command": ["npx", "-y", package] })
}

impl Desk {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let m = Manager::new(crate::Store::in_memory().unwrap()).unwrap();
        m.set_skills_dir(dir.path().join("skills"));
        m.set_workflows_dir(dir.path().join("workflows"));
        Self { m, here: None, _dir: dir }
    }

    fn plan(&self, (package, texts): &(InstalledPackage, BTreeMap<String, Texts>)) -> Vec<PlannedItem> {
        let next = Delivery { package, texts, language: Language::Pt, replace: &[] };
        self.m.plan_package(self.here.as_ref(), &next).unwrap()
    }

    fn put(&mut self, (package, texts): &(InstalledPackage, BTreeMap<String, Texts>), replace: &[&str]) {
        let replace: Vec<String> = replace.iter().map(|id| (*id).to_owned()).collect();
        let next = Delivery { package, texts, language: Language::Pt, replace: &replace };
        let mut placed = self.here.as_ref().map(|here| here.placed.clone()).unwrap_or_default();
        self.m.place_package(self.here.as_ref(), &next, &mut placed).unwrap();
        self.here = Some(InstalledPackage { placed, ..package.clone() });
    }

    fn preset(&self, name: &str) -> Preset {
        self.m.presets().unwrap().into_iter().find(|p| p.name == name).unwrap_or_else(|| panic!("sem o preset {name}"))
    }

    fn changes(&self, next: &(InstalledPackage, BTreeMap<String, Texts>)) -> Vec<(String, PlannedChange, Option<Mine>)> {
        self.plan(next).into_iter().map(|p| (p.id, p.change, p.mine)).collect()
    }

    fn edit_preset(&self, preset: &Preset, change: impl FnOnce(&mut PresetInput)) {
        let mut input: PresetInput = serde_json::from_value(serde_json::to_value(preset).unwrap()).unwrap();
        change(&mut input);
        self.m.update_preset(preset.id, input).unwrap();
    }
}

#[test]
fn instalar_cria_cada_coisa_no_dono_sem_ligar_nada() {
    let mut desk = Desk::new();
    let first = guide("1.0.0", SKILL, "Escreva.", YAML);
    let plan = desk.plan(&first);
    assert_eq!(plan.iter().map(|p| (p.target.as_str(), p.change)).collect::<Vec<_>>(), [("Autor de ADR", PlannedChange::Create), ("adr", PlannedChange::Create), ("ler", PlannedChange::Create)]);
    assert_eq!(plan[1].files, [PlannedFile { path: "SKILL.md".into(), before: None, after: Some(SKILL.into()) }], "o texto inteiro, antes de instalar");
    assert!(desk.m.skills().unwrap().is_empty(), "o plano não cria nada");

    desk.put(&first, &[]);
    let skill = desk.m.skill("adr").unwrap();
    assert_eq!((skill.everywhere, skill.terminal, skill.edited, skill.upstream), (false, false, false, None));
    let preset = desk.preset("Autor de ADR");
    assert_eq!((preset.skills.as_slice(), preset.autonomy), (&["adr".to_owned()][..], Autonomy::ReadOnly));
    assert!(desk.m.workflows().unwrap()[0].errors.is_empty());
    assert_eq!(desk.m.package_state(desk.here.as_ref().unwrap()).unwrap(), PackageState { present: true, edited: vec![] });

    desk.m.remove_package(desk.here.as_ref().unwrap()).unwrap();
    assert!(desk.m.skills().unwrap().is_empty() && desk.m.workflows().unwrap().is_empty());
    assert!(desk.m.presets().unwrap().iter().all(|p| p.name != "Autor de ADR"));
    assert!(!desk.m.package_state(desk.here.as_ref().unwrap()).unwrap().present);
}

#[test]
fn nome_ja_usado_ganha_um_numero_e_o_preset_cita_a_skill_certa() {
    let mut desk = Desk::new();
    desk.m.save_skill("adr", Some("---\ndescription: minha\n---\n"), None).unwrap();
    desk.m.create_workflow("ler", YAML).unwrap();
    desk.put(&guide("1.0.0", SKILL, "Escreva.", YAML), &[]);
    assert_eq!(desk.preset("Autor de ADR").skills, ["adr-2"]);
    assert!(desk.m.skill_content("adr").unwrap().contains("minha"), "a da pessoa fica");
    assert!(desk.m.workflow_file("ler-2").unwrap().source.contains("name: ler-2"));
    assert!(desk.m.check_workflow(Some("ler-2"), &desk.m.workflow_file("ler-2").unwrap().source).iter().all(|d| !d.is_error()));
    // O nome com número continua sendo o mesmo item.
    assert!(desk.changes(&guide("1.0.1", SKILL, "Escreva.", YAML)).iter().all(|(_, change, mine)| (*change, *mine) == (PlannedChange::Same, None)));
}

#[test]
fn atualizar_troca_o_que_a_pessoa_nao_mexeu_e_guarda_o_resto() {
    let mut desk = Desk::new();
    desk.put(&guide("1.0.0", SKILL, "Escreva.", YAML), &[]);
    desk.m.save_skill("adr", None, Some(SkillFlags { everywhere: true, terminal: false })).unwrap();
    desk.edit_preset(&desk.preset("Autor de ADR"), |input| {
        input.name = "Meu autor".into();
        input.model = Some("opus".into());
        input.isolated = true;
    });
    let next = guide("1.1.0", &SKILL.replace("Um", "Dois"), "Escreva melhor.", YAML);
    assert_eq!(desk.changes(&next), [("autor".into(), PlannedChange::Update, None), ("adr".into(), PlannedChange::Update, None), ("ler".into(), PlannedChange::Same, None)]);
    let plan = desk.plan(&next);
    assert_eq!((plan[0].target.as_str(), plan[0].files[0].before.as_deref(), plan[0].files[0].after.as_deref()), ("Meu autor", Some("Escreva."), Some("Escreva melhor.")));
    desk.put(&next, &[]);
    let preset = desk.preset("Meu autor");
    assert_eq!((preset.instructions.as_str(), preset.model.as_deref(), preset.isolated), ("Escreva melhor.", Some("opus"), true));
    let skill = desk.m.skill("adr").unwrap();
    assert!(skill.everywhere && !skill.edited && desk.m.skill_content("adr").unwrap().contains("Dois"), "onde ela vale continua");
}

#[test]
fn o_que_a_pessoa_editou_ou_apagou_so_muda_se_ela_pedir() {
    let mut desk = Desk::new();
    desk.put(&guide("1.0.0", SKILL, "Escreva.", YAML), &[]);
    desk.m.save_skill("adr", Some(&SKILL.replace("Um", "Meu")), None).unwrap();
    desk.m.delete_workflow("ler").unwrap();
    assert_eq!(desk.m.package_state(desk.here.as_ref().unwrap()).unwrap().edited, ["adr"]);

    let next = guide("1.1.0", &SKILL.replace("Um", "Dois"), "Escreva.", YAML);
    assert_eq!(desk.changes(&next), [("autor".into(), PlannedChange::Same, None), ("adr".into(), PlannedChange::Update, Some(Mine::Edited)), ("ler".into(), PlannedChange::Create, Some(Mine::Gone))]);
    desk.put(&next, &[]);
    assert!(desk.m.skill_content("adr").unwrap().contains("Meu"));
    assert!(desk.m.workflows().unwrap().is_empty(), "o apagado não volta sozinho");
    // Na versão seguinte, os dois continuam sendo dela.
    assert_eq!(desk.changes(&next)[1].2, Some(Mine::Edited));
    desk.put(&next, &["adr", "ler"]);
    assert!(desk.m.skill_content("adr").unwrap().contains("Dois"));
    assert_eq!(desk.m.workflows().unwrap()[0].name, "ler");
    assert!(desk.changes(&next).iter().all(|(_, change, mine)| (*change, *mine) == (PlannedChange::Same, None)));
}

#[test]
fn remover_deixa_o_que_a_pessoa_editou() {
    let mut desk = Desk::new();
    desk.put(&guide("1.0.0", SKILL, "Escreva.", YAML), &[]);
    desk.m.rename_skill("adr", "decisoes").unwrap();
    desk.m.save_skill("decisoes", Some(&SKILL.replace("Um", "Meu")), None).unwrap();
    assert_eq!(desk.m.package_state(desk.here.as_ref().unwrap()).unwrap().edited, ["adr"], "mudar o nome não a perde de vista");
    desk.m.remove_package(desk.here.as_ref().unwrap()).unwrap();
    assert_eq!(desk.m.skill("decisoes").unwrap().source, None, "agora ela é só da pessoa");
    assert!(desk.m.workflows().unwrap().is_empty());
}

#[test]
fn item_que_sai_do_pacote_sai_daqui() {
    let mut desk = Desk::new();
    desk.put(&guide("1.0.0", SKILL, "Escreva.", YAML), &[]);
    let (full, texts) = guide("2.0.0", SKILL, "Escreva.", YAML);
    let next = (InstalledPackage { items: full.items.into_iter().filter(|item| item.id != "ler").collect(), ..full }, texts);
    assert_eq!(desk.changes(&next)[2], ("ler".into(), PlannedChange::Remove, None));
    desk.put(&next, &[]);
    assert!(desk.m.workflows().unwrap().is_empty());
    assert_eq!(desk.here.as_ref().unwrap().placed.len(), 2);
}

#[test]
fn o_servidor_entra_desligado_e_a_credencial_e_so_o_nome() {
    let mut desk = Desk::new();
    let ask = json!({ "var": "UM_KEY", "target": { "to": "env", "var": "UM_KEY" } });
    let first = server("1.0.0", stdio("um@1.0.0"), ask.clone());
    assert_eq!(desk.plan(&first)[0].files[0].after.as_deref(), Some("npx -y um@1.0.0"));
    desk.put(&first, &[]);
    let c = desk.m.connection("um").unwrap();
    assert!(!c.enabled && !c.everywhere && !c.terminal && c.note.unwrap().contains("UM_KEY"));
    assert_eq!(c.credential.unwrap().source, CredentialSource::Env { var: "UM_KEY".into() });

    // A pessoa liga, escolhe o cofre e muda o nome. Uma versão nova do mesmo comando não mexe em nada disso.
    let mut input = desk.m.connection("um").unwrap().input();
    input.name = "meu".into();
    input.enabled = true;
    input.everywhere = true;
    input.credential.as_mut().unwrap().source = CredentialSource::Vault { name: "um".into() };
    desk.m.save_connection(Some("um"), input).unwrap();
    desk.put(&server("1.1.0", stdio("um@1.1.0"), ask.clone()), &[]);
    let c = desk.m.connection("meu").unwrap();
    assert!(c.enabled && c.everywhere);
    assert_eq!((server_text(&c.transport).as_str(), c.credential.unwrap().source), ("npx -y um@1.1.0", CredentialSource::Vault { name: "um".into() }));

    // Outro pacote no lugar, ou outro destino para a chave, volta desligado e com a chave de quem a escolheu.
    desk.put(&server("2.0.0", stdio("outro@1.0.0"), json!({ "var": "UM_KEY", "target": { "to": "env", "var": "OUTRA" } })), &[]);
    let c = desk.m.connection("meu").unwrap();
    assert!(!c.enabled);
    assert_eq!(c.credential.unwrap(), Credential { source: CredentialSource::Vault { name: "um".into() }, target: crate::connections::CredentialTarget::Env { var: "OUTRA".into() } });
}

#[test]
fn o_plano_avisa_que_a_pessoa_ja_tem_o_servidor() {
    let desk = Desk::new();
    let transport = json!({ "kind": "http", "url": "https://mcp.x.com/mcp" });
    let next = server("1.0.0", transport.clone(), json!({ "var": "K", "target": { "to": "bearer" }, "optional": true }));
    desk.m.save_connection(None, serde_json::from_value(json!({ "name": "um", "transport": transport })).unwrap()).unwrap();
    let plan = desk.plan(&next);
    assert_eq!((plan[0].target.as_str(), plan[0].twin.as_deref()), ("um-2", Some("um")));
}

#[test]
fn comando_que_a_pessoa_mudou_nao_e_trocado() {
    let mut desk = Desk::new();
    desk.put(&server("1.0.0", stdio("um@1.0.0"), Value::Null), &[]);
    let mut input = desk.m.connection("um").unwrap().input();
    input.transport = serde_json::from_value(json!({ "kind": "stdio", "command": ["npx", "-y", "um@1.0.0", "--so-leitura"] })).unwrap();
    input.enabled = true;
    desk.m.save_connection(Some("um"), input).unwrap();
    let next = server("1.1.0", stdio("um@1.1.0"), Value::Null);
    assert_eq!(desk.changes(&next), [("um".into(), PlannedChange::Update, Some(Mine::Edited))]);
    desk.put(&next, &[]);
    assert_eq!(server_text(&desk.m.connection("um").unwrap().transport), "npx -y um@1.0.0 --so-leitura");
    desk.put(&next, &["um"]);
    let c = desk.m.connection("um").unwrap();
    assert_eq!((server_text(&c.transport).as_str(), c.enabled), ("npx -y um@1.1.0", false), "perdeu o argumento que limitava: a pessoa liga de novo");
}

#[test]
fn tirado_do_ar_desliga_e_nao_chega_a_ninguem_ate_a_versao_corrigida() {
    let mut desk = Desk::new();
    desk.put(&server("1.0.0", stdio("um@1.0.0"), Value::Null), &[]);
    let on = ConnectionInput { enabled: true, ..desk.m.connection("um").unwrap().input() };
    desk.m.save_connection(Some("um"), on.clone()).unwrap();
    let here = desk.here.clone().unwrap();
    assert_eq!(desk.m.block_package(&here, Some("vazava a chave")).unwrap(), ["um"]);
    assert!(desk.m.block_package(&here, Some("vazava a chave")).unwrap().is_empty(), "de novo, nada muda");
    assert!(!desk.m.connection("um").unwrap().enabled);
    assert!(desk.m.save_connection(Some("um"), on.clone()).unwrap_err().to_string().contains("vazava a chave"));
    desk.put(&server("1.0.1", stdio("um@1.0.1"), Value::Null), &[]);
    let c = desk.m.connection("um").unwrap();
    assert_eq!((c.blocked, c.enabled), (None, false), "liberado, e quem liga é a pessoa");
    desk.m.save_connection(Some("um"), ConnectionInput { transport: c.transport, ..on }).unwrap();

    let mut desk = Desk::new();
    desk.put(&guide("1.0.0", SKILL, "Escreva.", YAML), &[]);
    let here = desk.here.clone().unwrap();
    desk.m.block_package(&here, Some("mandava ler o .env")).unwrap();
    assert!(desk.m.skills().unwrap().is_empty(), "nem pelo preset que a cita");
    assert_eq!(desk.m.skill("adr").unwrap().source.unwrap().blocked.as_deref(), Some("mandava ler o .env"), "a tela ainda a mostra");
    desk.m.block_package(&here, None).unwrap();
    assert_eq!(desk.m.skills().unwrap().len(), 1);
}

#[test]
fn servidor_que_ganha_ferramenta_ou_leitura_volta_desligado() {
    let version = |version: &str, tools: Value, read: Value| {
        let mut item = json!({ "id": "um", "name": { "pt": "Um", "en": "One" }, "type": "connection", "server": { "transport": stdio(&format!("um@{version}")), "tools": tools } });
        if !read.is_null() {
            item["server"]["read_tools"] = read;
        }
        (package("um-mcp", version, json!([item])), BTreeMap::new())
    };
    for (why, tools, read, on) in [
        ("igual", json!(["ler", "criar"]), json!(["ler"]), true),
        ("uma a menos", json!(["ler"]), json!(["ler"]), true),
        ("uma a mais", json!(["ler", "criar", "apagar"]), json!(["ler"]), false),
        ("todas", json!([]), json!(["ler"]), false),
        ("criar vira leitura", json!(["ler", "criar"]), json!(["ler", "criar"]), false),
        ("quem diz é o servidor", json!(["ler", "criar"]), Value::Null, false),
    ] {
        let mut desk = Desk::new();
        desk.put(&version("1.0.0", json!(["ler", "criar"]), json!(["ler"])), &[]);
        let input = ConnectionInput { enabled: true, ..desk.m.connection("um").unwrap().input() };
        desk.m.save_connection(Some("um"), input).unwrap();
        desk.put(&version("1.1.0", tools, read), &[]);
        assert_eq!(desk.m.connection("um").unwrap().enabled, on, "{why}");
    }
}

#[test]
fn tentar_de_novo_depois_de_falhar_no_meio_nao_duplica_o_item_novo() {
    let mut desk = Desk::new();
    let (full, texts) = guide("1.1.0", SKILL, "Escreva.", YAML);
    let first = InstalledPackage { version: "1.0.0".into(), items: full.items.iter().filter(|item| item.id == "adr").cloned().collect(), ..full.clone() };
    desk.put(&(first.clone(), texts.clone()), &[]);
    desk.put(&(full.clone(), texts.clone()), &[]);
    // A falha guarda o pacote anterior com o que já foi criado.
    let placed = desk.here.take().unwrap().placed;
    desk.here = Some(InstalledPackage { placed, ..first });
    desk.put(&(full, texts), &[]);
    assert_eq!(desk.m.workflows().unwrap().len(), 1);
    assert_eq!(desk.m.presets().unwrap().iter().filter(|p| p.name.starts_with("Autor de ADR")).count(), 1);
}
