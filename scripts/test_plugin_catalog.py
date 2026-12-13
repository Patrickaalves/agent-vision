"""Confere o empacotamento mesmo quando não há plugins oficiais."""
import runpy
import tarfile
import tempfile
import unittest
from pathlib import Path

entry = runpy.run_path(str(Path(__file__).with_name("plugin-catalog.py")))["entry"]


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


if __name__ == "__main__":
    unittest.main()
