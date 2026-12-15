"""Confere o empacotamento mesmo quando não há plugins oficiais, e o catálogo oficial de apps."""
import hashlib
import runpy
import tarfile
import tempfile
import unittest
from pathlib import Path

script = runpy.run_path(str(Path(__file__).with_name("plugin-catalog.py")))
entry, sync_sdk = script["entry"], script["sync_sdk"]
apps_catalog = script["apps_catalog"]


class Catalogo(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name) / "exemplo"
        self.output = Path(tmp.name) / "pacotes"
        self.folder.mkdir()
        (self.folder / "plugin.toml").write_text(
            'id="exemplo"\nname="Exemplo"\nversion="1.2.3"\napi=1\ncommand=["programa"]\n'
        )
        (self.folder / "programa").write_bytes(b"teste")
        (self.folder / "privado").write_bytes(b"ignorar")

    def pacote(self, nome):
        (self.folder / "package.toml").write_text(
            'category="teste"\nruntime="rust"\nlicense="MIT"\n'
            f'files=["plugin.toml","{nome}"]\nexecutables=["{nome}"]\n'
        )
        return entry(self.folder, self.output)

    def test_so_inclui_arquivos_listados_e_gera_bytes_identicos(self):
        meta = self.pacote("programa")
        arquivo = self.output / "av-plugin-exemplo-1.2.3.tar.gz"
        original = arquivo.read_bytes()
        with tarfile.open(arquivo) as pacote:
            self.assertEqual(pacote.getnames(), ["exemplo/plugin.toml", "exemplo/programa"])
            self.assertEqual(pacote.getmember("exemplo/programa").mode, 0o755)
        self.assertEqual(meta, self.pacote("programa"))
        self.assertEqual(original, arquivo.read_bytes())

    def test_recusa_links_ocultos_dados_e_travessia(self):
        (self.folder / "atalho").symlink_to("privado")
        for nome in ("atalho", ".env", "data/banco", "../privado"):
            with self.subTest(nome=nome), self.assertRaisesRegex(ValueError, "link proibido|caminho inválido"):
                self.pacote(nome)
        self.assertFalse(self.output.exists())

    def test_iguala_a_copia_do_sdk_e_so_confere_com_check(self):
        sdk = self.folder.parent / "sdk"
        (sdk / "ts").mkdir(parents=True)
        (sdk / "ts" / "av-plugin-sdk.ts").write_text("novo")
        copia = self.folder / "av-plugin-sdk.ts"
        copia.write_text("antigo")
        self.assertEqual(sync_sdk(self.folder, True, sdk), ["plugins/exemplo/av-plugin-sdk.ts"])
        self.assertEqual(copia.read_text(), "antigo")
        self.assertEqual(sync_sdk(self.folder, False, sdk), ["plugins/exemplo/av-plugin-sdk.ts"])
        self.assertEqual(copia.read_text(), "novo")
        self.assertEqual(sync_sdk(self.folder, True, sdk), [])
        # Plugin sem cópia (o Python, aqui) não ganha uma.
        self.assertFalse((self.folder / "av_plugin_sdk.py").exists())


MANIFESTO = """schema: agent-vision/app@1
id: demo
version: 1.2.0
name: Demo
summary: Um app de teste
tags: [teste, demo]
items:
  - { type: skill, id: demo, path: skills/demo }
  - type: preset
    id: revisor
config:
  - { id: pasta, label: Pasta, type: path }
"""


SKILL = b"---\nname: demo\n---\n"


class CatalogoDeApps(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / "apps"
        self.app = self.root / "demo"
        (self.app / "skills" / "demo").mkdir(parents=True)
        (self.app / "app.yaml").write_bytes(MANIFESTO.encode())
        (self.app / "skills" / "demo" / "SKILL.md").write_bytes(SKILL)

    def test_lista_cada_arquivo_com_hash_tamanho_e_os_tipos_dos_itens(self):
        indice = apps_catalog(self.root)
        self.assertEqual((indice["contract"], indice["store"]["id"]), (1, "official"))
        app = indice["apps"]["demo"]
        # O `type: path` do config não é tipo de item.
        self.assertEqual((app["types"], app["tags"], app["latest"]), (["preset", "skill"], ["teste", "demo"], "1.2.0"))
        versao = app["versions"][0]
        self.assertEqual(versao["manifest"], "demo/app.yaml")
        self.assertEqual(versao["sha256"], hashlib.sha256(MANIFESTO.encode()).hexdigest())
        self.assertEqual(versao["files"], [{
            "path": "demo/skills/demo/SKILL.md",
            "sha256": hashlib.sha256(SKILL).hexdigest(),
            "size": len(SKILL),
        }])
        self.assertEqual(indice, apps_catalog(self.root), "a mesma pasta gera o mesmo índice")

    def test_recusa_oculto_id_diferente_da_pasta_e_link(self):
        (self.app / ".env").write_text("segredo")
        with self.assertRaisesRegex(ValueError, "caminho inválido"):
            apps_catalog(self.root)
        (self.app / ".env").unlink()
        (self.app / "app.yaml").write_text(MANIFESTO.replace("id: demo", "id: outro"))
        with self.assertRaisesRegex(ValueError, "id ou versão inválida"):
            apps_catalog(self.root)
        (self.app / "app.yaml").write_text(MANIFESTO)
        try:
            (self.app / "atalho").symlink_to("app.yaml")
        except OSError:
            self.skipTest("sem permissão para criar link")
        with self.assertRaisesRegex(ValueError, "link proibido"):
            apps_catalog(self.root)

    def test_sem_pasta_de_apps_o_indice_vem_vazio(self):
        self.assertEqual(apps_catalog(self.root / "nada")["apps"], {})


if __name__ == "__main__":
    unittest.main()
