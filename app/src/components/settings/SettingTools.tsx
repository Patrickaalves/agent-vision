import { createContext, useContext } from "react";
import { useTranslation } from "react-i18next";
import { StarIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { normalizeSearch, type SettingDef } from "@/lib/settings-registry";
import { cx } from "@/lib/cx";

export const SettingTools = createContext<{ favorites: string[]; toggle: (id: string) => void; query: string } | null>(null);

export function FavoriteButton({ def }: { def: SettingDef }) {
  const tools = useContext(SettingTools);
  const { t } = useTranslation();
  if (!tools) return null;
  const active = tools.favorites.includes(def.id);
  const label = t("settings.favorite", { label: t(def.label) });
  return (
    <Button aria-label={label} title={label} aria-pressed={active} onClick={() => tools.toggle(def.id)}
      className={cx("h-7 w-7 border-transparent bg-transparent p-1 shadow-none hover:bg-muted",
        active ? "text-primary" : "text-muted-fg opacity-50 hover:opacity-100 focus-visible:opacity-100")}>
      <StarIcon aria-hidden className={cx("size-3.5", active && "fill-current")} />
    </Button>
  );
}

export function Match({ text }: { text: string }) {
  const query = useContext(SettingTools)?.query;
  if (!query) return text;
  const words = normalizeSearch(query).split(/\s+/).filter(Boolean);
  return text.split(/([\p{L}\p{M}\p{N}]+)/u).map((part, index) =>
    words.some((word) => normalizeSearch(part).startsWith(word))
      ? <mark key={index} className="bg-primary/20 text-fg rounded-sm">{part}</mark> : part);
}
