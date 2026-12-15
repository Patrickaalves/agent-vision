// Regras de tela do cofre: o nome que o daemon aceita (para avisar antes de enviar; o daemon confere de novo) e o
// texto de quem usa cada nome. O valor nunca passa por aqui.
import type { TFunction } from "i18next";
import type { VaultEntry, VaultUse } from "@/api";

const PART = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

/** O nome do cofre que o daemon aceita: `^[A-Za-z][A-Za-z0-9_-]{0,63}$`, ou escopado `<fonte>/<app>/<nome>`. */
export function validVaultName(name: string): boolean {
  const parts = name.split("/");
  return (parts.length === 1 || parts.length === 3) && parts.every((part) => PART.test(part));
}

/** O texto de um uso ("conexão jira", "app do Dify abc", "workflow api/revisar"); um tipo novo aparece como veio. */
export function vaultUseLabel(t: TFunction, use: VaultUse): string {
  switch (use.kind) {
    case "connection":
      return t("vault.use.connection", { name: use.name });
    case "app_source":
      return t("vault.use.appSource", { name: use.name });
    case "app":
      return t("vault.use.app", { name: use.name });
    case "workflow":
      return t("vault.use.workflow", { name: use.name });
    case "dify": {
      if (use.name === "console") return t("vault.use.difyConsole");
      const [what, id] = splitOnce(use.name);
      if (what === "app") return t("vault.use.difyApp", { name: id });
      if (what === "gatilho") return t("vault.use.difyTrigger", { name: id });
      return t("vault.use.dify", { name: use.name });
    }
    default:
      return `${use.kind} ${use.name}`;
  }
}

function splitOnce(text: string): [string, string] {
  const at = text.indexOf(":");
  return at < 0 ? [text, ""] : [text.slice(0, at), text.slice(at + 1)];
}

/** Os nomes citados que estão sem valor (o que algo pede e o cofre não tem). */
export function missingSecrets(secrets: readonly VaultEntry[]): VaultEntry[] {
  return secrets.filter((s) => !s.defined && s.used_by.length > 0);
}
