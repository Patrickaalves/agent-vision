/**
 * A linguagem de um arquivo, na ordem do VS Code: a associação do usuário, o nome exato, o padrão de nome, a extensão mais longa e, por
 * último, a primeira linha (`#!/usr/bin/env python`). O registro vem do Monaco (`monaco.languages.getLanguages()`), que é só o editor:
 * no VS Code, quem faz esta escolha é outra camada.
 */
export interface LanguagePoint {
  id: string;
  extensions?: string[];
  filenames?: string[];
  filenamePatterns?: string[];
  firstLine?: string;
}

/**
 * Arquivos comuns que o Monaco não reconhece e o VS Code sim. Onde ele não tem a linguagem (TOML, Groovy, Vue), vale a mais parecida
 * das que ele colore.
 */
const EXTRA: LanguagePoint[] = [
  { id: "json", extensions: [".jsonc", ".json5", ".webmanifest", ".code-workspace", ".jsonl", ".ipynb"],
    filenames: [".babelrc", ".eslintrc", ".prettierrc", ".swcrc", ".jshintrc", "composer.lock", "flake.lock"] },
  { id: "ini", extensions: [".toml", ".env", ".cfg", ".conf", ".service", ".desktop"], filenamePatterns: [".env.*"],
    filenames: ["cargo.lock", "poetry.lock", "uv.lock", ".npmrc", ".gitignore", ".gitmodules", ".dockerignore", ".prettierignore", ".eslintignore"] },
  { id: "shell", extensions: [".zsh", ".ksh", ".fish"], filenames: [".bashrc", ".bash_profile", ".profile", ".zshrc", ".zprofile", ".envrc", "pkgbuild", "gradlew", "mvnw"] },
  { id: "java", extensions: [".groovy", ".gradle", ".gvy"], filenames: ["jenkinsfile"], filenamePatterns: ["jenkinsfile.*"] },
  { id: "html", extensions: [".vue", ".svelte", ".astro", ".ejs"] },
  { id: "xml", extensions: [".wsdl", ".plist", ".fxml", ".resx", ".vbproj", ".fsproj", ".xmi", ".iml"], filenames: ["pom.xml"] },
  { id: "yaml", extensions: [".eyaml"], filenames: [".clang-format", "pnpm-lock.yaml"] },
  { id: "dockerfile", filenames: ["containerfile"], filenamePatterns: ["dockerfile.*", "containerfile.*"] },
  { id: "python", extensions: [".pyi", ".pyx", ".bzl"], filenames: ["snakefile", "sconstruct"] },
  { id: "ruby", extensions: [".rake", ".ru"], filenames: ["vagrantfile", "podfile", "fastfile", "brewfile"] },
  { id: "shell", firstLine: "^#!.*\\b(bash|zsh|sh|ksh|dash)\\b" },
  { id: "ruby", firstLine: "^#!.*\\bruby\\b" },
  { id: "perl", firstLine: "^#!.*\\bperl\\b" },
];

/** `*` vale qualquer trecho, e `?`, um caractere. Sem `/`, o padrão olha só o nome. */
function globMatches(pattern: string, path: string, name: string): boolean {
  const regex = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*+/g, ".*").replace(/\?/g, ".");
  return new RegExp(pattern.includes("/") ? `(^|/)${regex}$` : `^${regex}$`).test(pattern.includes("/") ? path : name);
}

/** As associações escritas nas configurações (`*.myphp: php, Procfile: yaml`). O que não tem os dois lados fica de fora. */
export function parseAssociations(text: string): [pattern: string, language: string][] {
  return text.split(/[,\n]/).flatMap((entry) => {
    const at = entry.lastIndexOf(":");
    const [pattern, language] = [entry.slice(0, Math.max(at, 0)).trim().toLowerCase(), entry.slice(at + 1).trim().toLowerCase()];
    return pattern && language ? [[pattern, language] as [string, string]] : [];
  });
}

const longest = <T>(items: [T, string][]): T | undefined =>
  items.reduce<[T, string] | undefined>((best, item) => (!best || item[1].length > best[1].length ? item : best), undefined)?.[0];

export function languageOf(path: string, firstLine: string, registered: readonly LanguagePoint[], associations = ""): string {
  const full = path.toLowerCase().replaceAll("\\", "/");
  const name = full.slice(full.lastIndexOf("/") + 1);
  const known = new Set(registered.map((language) => language.id));
  // Uma associação com uma linguagem que o editor não tem não esconde a detecção.
  const own = longest(parseAssociations(associations).filter(([pattern, id]) => known.has(id) && globMatches(pattern, full, name))
    .map(([pattern, id]) => [id, pattern]));
  if (own) return own;
  const all = [...registered, ...EXTRA.filter((language) => known.has(language.id))];
  const exact = all.find((language) => language.filenames?.some((file) => file.toLowerCase() === name));
  if (exact) return exact.id;
  const matching = (of: (language: LanguagePoint) => string[] | undefined, test: (value: string) => boolean) =>
    longest(all.flatMap((language) => (of(language) ?? []).map((v) => v.toLowerCase()).filter(test).map((v): [string, string] => [language.id, v])));
  return matching((l) => l.filenamePatterns, (pattern) => globMatches(pattern, full, name))
    ?? matching((l) => l.extensions, (ext) => name.endsWith(ext))
    ?? all.find((language) => language.firstLine && new RegExp(language.firstLine, "i").test(firstLine))?.id
    ?? "plaintext";
}
