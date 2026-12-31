import { ArrowUpCircleIcon, CheckIcon, DownloadIcon, EyeIcon, Trash2Icon } from "lucide-react";
import { packageClass, type PackageView } from "@/lib/packages";
import { resourceAction, targetReader } from "./resource";

/** As operações de um pacote da loja. O alvo é só dado; quem executa é o `PackageActionHost`. */
export type PackageTarget = { kind: "package"; pkg: PackageView };

export const packageTargetOf = targetReader<PackageTarget>("package", "pkg");
const action = resourceAction("package", packageTargetOf);
const when = (rule: (pkg: PackageView) => boolean) => ({ pkg }: PackageTarget) => rule(pkg);
const available = (pkg: PackageView) => pkg.listed && !pkg.needsApp && !pkg.installed;

export const PACKAGE_ACTIONS = [
  // Só a aparência tem o que experimentar: o resto roda código, ou é texto que se lê antes de instalar.
  action("packages.try", "store.try", EyeIcon, [0, 0], { rule: when((pkg) => available(pkg) && packageClass(pkg) === "look") }),
  action("packages.install", "store.install", DownloadIcon, [0, 1], { rule: when(available) }),
  action("packages.update", "store.update", ArrowUpCircleIcon, [0, 0], { rule: when((pkg) => pkg.update) }),
  action("packages.use", "store.use", CheckIcon, [0, 1], { rule: when((pkg) => !!pkg.installed && packageClass(pkg) === "look" && !pkg.used && pkg.installed.revoked?.action !== "disable") }),
  action("packages.remove", "store.remove", Trash2Icon, [1, 0], { destructive: true, rule: when((pkg) => !!pkg.installed) }),
];
