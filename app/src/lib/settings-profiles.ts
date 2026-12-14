import { SETTINGS } from "@/lib/settings-registry";
import { DEFAULT_SETTINGS, parseUserSettings, type UserSettings } from "@/lib/user-settings";

type Key = keyof UserSettings;
type Patch = Partial<UserSettings>;
const keys = Object.keys(DEFAULT_SETTINGS) as Key[];

export function changedKeys(current: UserSettings, patch: Patch) {
  return keys.filter((key) => Object.hasOwn(patch, key) && JSON.stringify(current[key]) !== JSON.stringify(patch[key]));
}

export function changeLabels(changed: Key[]) {
  return SETTINGS.filter((def) => {
    if (def.kind === "panel") return false;
    if (def.kind === "switch") return changed.includes(def.key);
    return def.keys.some((key) => changed.includes(key));
  }).map((def) => def.label);
}

export function previousValues(settings: UserSettings, changed: Key[]): Patch {
  return Object.fromEntries(changed.map((key) => [key, settings[key]]));
}

// O arquivo pode vir de outra máquina. Não transfira código de shader nem a conta local.
export function exportSettings(settings: UserSettings) {
  const portable = { ...settings, terminalShaderCode: undefined, claudeAccount: undefined };
  return JSON.stringify({ format: "av.settings", version: 1, settings: portable }, null, 2);
}

export function importSettings(text: string): Patch {
  const data = JSON.parse(text);
  if (data?.format !== "av.settings" || data.version !== 1 || !data.settings || typeof data.settings !== "object") {
    throw new Error("Formato inválido");
  }
  const patch = data.settings;
  const valid = keys.filter((key) => key !== "terminalShaderCode" && key !== "claudeAccount" && Object.hasOwn(patch, key));
  const parsed = parseUserSettings(patch);
  if (!valid.length || valid.some((key) => JSON.stringify(parsed[key]) !== JSON.stringify(patch[key]))) {
    throw new Error("Preferência inválida");
  }
  return previousValues(parsed, valid);
}

export type Profile = { name: string; settings: UserSettings };
export const PROFILE_KEY = "av.settings.profiles";

export function loadProfiles(): Profile[] {
  try {
    const list = JSON.parse(localStorage.getItem(PROFILE_KEY) ?? "[]");
    if (!Array.isArray(list)) return [];
    return list.flatMap((item) => typeof item?.name === "string" && item.name.trim() && item.settings && typeof item.settings === "object"
      ? [{ name: item.name, settings: parseUserSettings(item.settings) }] : []);
  } catch {
    return [];
  }
}
