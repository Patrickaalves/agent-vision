// O nome de um item de pacote da loja dentro do app: `pkg:<pacote>/<item>`. É o que fica gravado nas preferências, no lugar do id de
// um tema, visual ou mascote que vem com o app.
import type { PackageItem } from "@/api";

export type PackageType = PackageItem["type"];
export const PACKAGE_TYPES = ["theme", "skin", "mascot", "plugin", "connection", "skill", "preset", "workflow"] as const satisfies readonly PackageType[];

/**
 * O que um tipo pode fazer, e por isso o que a loja pergunta antes de instalar: mudar a aparência, rodar código ou virar algo da pessoa
 * (uma conexão, uma skill, um preset, um workflow), que ela lê antes. Um pacote tem uma classe só.
 */
export type PackageClass = "look" | "plugin" | "owned";
export const classOf = (type: PackageType): PackageClass =>
  type === "plugin" ? "plugin" : type === "theme" || type === "skin" || type === "mascot" ? "look" : "owned";

export type PackageItemId = `pkg:${string}/${string}`;

const FORMAT = /^pkg:([a-z][a-z0-9-]{0,39})\/([a-z][a-z0-9-]{0,39})$/;

export const packageItemId = (pkg: string, item: string): PackageItemId => `pkg:${pkg}/${item}`;
export const isPackageItem = (value: unknown): value is PackageItemId => typeof value === "string" && FORMAT.test(value);
/** O pacote de onde um item vem; `null` no que é do próprio app. */
export const packageOf = (value: string): string | null => FORMAT.exec(value)?.[1] ?? null;
