import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { JsonFile } from "./store.ts";

interface Names {
  extensions: Record<string, string>;
  files: Record<string, string>;
  folders: Record<string, string>;
}
interface Theme extends Names {
  version: string;
  file: string;
  folder: string;
  light: Names;
  icons: Record<string, string>;
}
/** As trocas do usuário, por nome de arquivo, extensão ou nome de pasta, e os SVGs que ele trouxe. */
interface Overrides extends Names {
  custom: Record<string, string>;
}

export const THEMES = ["material", "simple", "none"] as const;
export type IconTheme = (typeof THEMES)[number];
export const themeOf = (value: unknown): IconTheme => THEMES.find((theme) => theme === value) ?? "material";

export type IconKind = keyof Names;
export const KINDS: readonly IconKind[] = ["extensions", "files", "folders"];
export const MAX_SVG = 64 * 1024;
const MAX_OVERRIDES = 2000;

const has = (record: Record<string, string>, key: string) => Object.hasOwn(record, key);

let theme: Theme | undefined;
/** O tema tem 1,3 MB: só entra na memória no primeiro uso. */
const material = (): Theme =>
  (theme ??= JSON.parse(readFileSync(new URL("./icons/material.json", import.meta.url), "utf8")) as Theme);

/** `a.test.ts` → `test.ts`, `ts`: a extensão mais longa vale primeiro. */
function* extensionsOf(name: string): Generator<string> {
  for (let at = name.indexOf("."); at >= 0; at = name.indexOf(".", at + 1)) {
    if (at + 1 < name.length) yield name.slice(at + 1);
  }
}

/** A ordem do VS Code: a pasta com o nome, o nome, a extensão mais longa. */
function lookup(names: Names, name: string, directory: boolean, parent: string): string | undefined {
  if (directory) return has(names.folders, name) ? names.folders[name] : undefined;
  if (parent && has(names.files, `${parent}/${name}`)) return names.files[`${parent}/${name}`];
  if (has(names.files, name)) return names.files[name];
  for (const ext of extensionsOf(name)) if (has(names.extensions, ext)) return names.extensions[ext];
  return undefined;
}

export class Icons {
  #own: JsonFile<Overrides>;

  constructor(dataDir: string) {
    this.#own = new JsonFile<Overrides>(dataDir, "icons.json", { extensions: {}, files: {}, folders: {}, custom: {} });
  }

  /** O ícone de um nome. `simple`: uma cor só, com as trocas do usuário. `none`: vazio, a árvore fica só com os nomes. */
  of(name: string, directory: boolean, light: boolean, theme: IconTheme, folder = ""): string {
    if (theme === "none") return "";
    const parent = folder.slice(folder.lastIndexOf("/") + 1).toLowerCase();
    const key = name.toLowerCase();
    const own = lookup(this.#own.value, key, directory, parent);
    if (own) return own;
    if (theme === "simple") return directory ? "simple-folder" : "simple-file";
    const all = material();
    return (light ? lookup(all.light, key, directory, parent) : undefined) ?? lookup(all, key, directory, parent) ?? (directory ? all.folder : all.file);
  }

  svg(name: string): string | undefined {
    if (name.startsWith("custom:")) return has(this.#own.value.custom, name) ? this.#own.value.custom[name] : undefined;
    const icons = material().icons;
    if (has(icons, name)) return icons[name];
    // Pasta aberta sem desenho próprio usa o da fechada.
    const closed = name.replace(/-open(_light)?$/, "$1");
    return closed !== name && has(icons, closed) ? icons[closed] : undefined;
  }

  search(query: string, folders: boolean, limit: number): string[] {
    const wanted = query.trim().toLowerCase();
    const names = Object.keys(material().icons).filter((name) =>
      !/-open(_light)?$/.test(name) && !name.endsWith("_light") && name.startsWith("folder") === folders && name.includes(wanted));
    // Começo do nome antes do meio.
    const rank = (name: string) => (name.replace(/^folder-/, "").startsWith(wanted) ? 0 : 1);
    return names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).slice(0, limit);
  }

  has(kind: IconKind, key: string): boolean {
    return has(this.#own.value[kind], key.toLowerCase());
  }

  /** Troca o ícone de um nome ou extensão. Sem `icon` nem `svg`, volta ao do tema. */
  set(kind: IconKind, rawKey: string, icon: string | null, svg: string | null): void {
    const key = rawKey.trim().toLowerCase().slice(kind === "extensions" && rawKey.trim().startsWith(".") ? 1 : 0);
    if (!key || key.length > 255 || /[/\\\0]/.test(key)) throw new Error("Nome ou extensão inválida.");
    const next = structuredClone(this.#own.value);
    delete next[kind][key];
    if (svg !== null) {
      if (Buffer.byteLength(svg) > MAX_SVG) throw new Error("O SVG pode ter até 64 KB.");
      if (!isSvg(svg)) throw new Error("O arquivo não é um SVG.");
      const id = `custom:${createHash("sha256").update(svg).digest("hex").slice(0, 16)}`;
      next.custom[id] = svg;
      next[kind][key] = id;
    } else if (icon !== null) {
      if (!this.svg(icon)) throw new Error("Esse ícone não existe.");
      next[kind][key] = icon;
    }
    if (KINDS.reduce((n, k) => n + Object.keys(next[k]).length, 0) > MAX_OVERRIDES) throw new Error("Limite de trocas de ícone atingido.");
    // SVG que ninguém mais usa sai do arquivo.
    const used = new Set(KINDS.flatMap((k) => Object.values(next[k])));
    for (const id of Object.keys(next.custom)) if (!used.has(id)) delete next.custom[id];
    this.#own.save(next);
  }
}

/** Se o texto começa como um SVG, depois do cabeçalho e dos comentários. Um passo por vez: numa expressão só, muitos comentários travariam. */
function isSvg(text: string): boolean {
  let rest = text.trimStart().replace(/^<\?xml[^>]*>/i, "").trimStart();
  while (rest.startsWith("<!--")) {
    const end = rest.indexOf("-->", 4);
    if (end < 0) return false;
    rest = rest.slice(end + 3).trimStart();
  }
  return /^<svg[\s>]/i.test(rest.replace(/^<!DOCTYPE svg[^>]*>/i, "").trimStart());
}
