"""Gera `plugins/explorer/icons/material.json` a partir do Material Icon Theme (MIT).

Passe a pasta da extensão instalada ou do pacote npm `material-icon-theme`, já extraída:

    python3 scripts/explorer-icons.py ~/.vscode/extensions/pkief.material-icon-theme-5.41.0

Um arquivo só, com cada SVG e os nomes que o usam. Nada é executado nem baixado.
"""
import json
from pathlib import Path
import re
import sys

OUT = Path(__file__).resolve().parents[1] / "plugins" / "explorer" / "icons"
# O VS Code escolhe estes pela linguagem do arquivo, e não pelo tema: aqui não há detecção de linguagem.
LANGUAGE_EXTENSIONS = {
    "bat": ["bat", "cmd"], "c": ["c"], "cpp": ["cc", "cpp", "cxx", "hh", "hpp"], "csharp": ["cs"], "clojure": ["clj", "cljs", "edn"],
    "coffeescript": ["coffee"], "css": ["css"], "dart": ["dart"], "diff": ["diff", "patch"], "dockerfile": ["dockerfile"],
    "elixir": ["ex", "exs"], "erlang": ["erl"], "fsharp": ["fs", "fsx"], "go": ["go"], "graphql": ["graphql", "gql"],
    "groovy": ["groovy", "gradle"], "handlebars": ["hbs"], "haskell": ["hs"], "html": ["html"], "ini": ["ini", "cfg", "conf"],
    "java": ["java", "jav"], "javascript": ["js", "cjs", "mjs"], "javascriptreact": ["jsx"], "json": ["json"], "jsonc": ["jsonc"],
    "julia": ["jl"], "kql": ["kql"], "less": ["less"], "log": ["log"], "lua": ["lua"], "makefile": ["mk"], "markdown": ["md", "mdx"],
    "objective-c": ["m"], "objective-cpp": ["mm"], "perl": ["pl", "pm"], "php": ["php"], "plaintext": ["txt"], "powershell": ["ps1", "psm1"],
    "properties": ["properties"], "proto": ["proto"], "python": ["py", "pyi", "pyw"], "r": ["r"], "ruby": ["rb"], "rust": ["rs"],
    "sass": ["sass"], "scala": ["scala", "sc"], "scss": ["scss"], "shellscript": ["sh", "bash", "zsh", "fish"], "sql": ["sql"],
    "svelte": ["svelte"], "swift": ["swift"], "terraform": ["tf", "tfvars"], "toml": ["toml"], "typescript": ["ts", "cts", "mts"],
    "typescriptreact": ["tsx"], "vb": ["vb"], "vue": ["vue"], "xml": ["xml", "xsd", "wsdl"], "yaml": ["yml", "yaml"],
}
UNSAFE = re.compile(r"<(script|foreignobject|image|iframe)|\son\w+=|(?<!xmlns=\")(?<!xlink=\")https?://", re.I)


def main():
    source = Path(sys.argv[1]).expanduser()
    theme = json.loads((source / "dist" / "material-icons.json").read_text(encoding="utf-8"))
    package = json.loads((source / "package.json").read_text(encoding="utf-8"))
    used = {theme[key] for key in ("file", "folder", "folderExpanded")}
    maps = {}
    for name, origin in (("", theme), ("light", theme["light"])):
        extensions = dict(origin["fileExtensions"])
        for language, names in LANGUAGE_EXTENSIONS.items():
            icon = origin["languageIds"].get(language)
            for ext in names if icon else ():
                extensions.setdefault(ext, icon)
        folders = {k.lower(): v for k, v in origin["folderNames"].items()}
        # A pasta aberta usa sempre o ícone da fechada mais "-open": só o que foge disso vai para o arquivo.
        opened = {k.lower(): v for k, v in origin["folderNamesExpanded"].items()}
        odd = {k: v for k, v in opened.items() if v != open_name(folders.get(k, ""))}
        if odd:
            raise SystemExit(f"pasta aberta fora do padrão: {sorted(odd)[:5]}")
        found = {"extensions": {k.lower(): v for k, v in extensions.items()},
                 "files": {k.lower(): v for k, v in origin["fileNames"].items()}, "folders": folders}
        used |= {icon for part in found.values() for icon in part.values()} | set(opened.values())
        maps[name] = found
    icons = {}
    # Todos os do tema, e não só os ligados a um nome: o usuário pode escolher qualquer um.
    for name in sorted(theme["iconDefinitions"]):
        path = source / "dist" / theme["iconDefinitions"][name]["iconPath"]
        svg = path.resolve().read_text(encoding="utf-8").strip()
        if UNSAFE.search(svg):
            raise SystemExit(f"SVG com conteúdo ativo: {name}")
        icons[name] = svg
    missing = used - set(icons)
    if missing:
        raise SystemExit(f"ícones sem arquivo: {sorted(missing)[:5]}")
    data = {"version": package["version"], "file": theme["file"], "folder": theme["folder"],
            **maps[""], "light": maps["light"], "icons": icons}
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "material.json").write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    license_text = next(source.glob("LICENSE*")).read_text(encoding="utf-8")
    (OUT / "LICENSE-material-icon-theme.txt").write_text(license_text, encoding="utf-8")


def open_name(icon):
    return icon[:-len("_light")] + "-open_light" if icon.endswith("_light") else icon + "-open"


if __name__ == "__main__":
    main()
