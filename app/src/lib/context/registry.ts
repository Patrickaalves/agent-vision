import type { Bot } from "@/api";
import { rankFiles } from "@/lib/file-match";

type Scope = { files: string[]; folders: string[]; bots?: Bot[] };
type Choice = { kind: "bot"; bot: Bot } | { kind: "path"; path: string };

type Source = {
  id: string;
  label: string;
  search: (scope: Scope, query: string) => Choice[];
};

function reference(path: string): Choice {
  return { kind: "path", path };
}

// A ordem também é a de navegação. Limite as pastas para manter os arquivos ao alcance.
const sources: Source[] = [
  {
    id: "bots",
    label: "bots.mention.bots",
    search({ bots }, query) {
      const q = query.trim().toLowerCase();
      return (bots ?? []).filter(bot => bot.name.toLowerCase().includes(q)).map(bot => ({ kind: "bot", bot }));
    },
  },
  {
    id: "folders",
    label: "delegate.folders",
    search: ({ folders }, query) => rankFiles(folders, query, query.trim() ? 5 : 3).map(reference),
  },
  {
    id: "files",
    label: "bots.mention.files",
    search: ({ files }, query) => rankFiles(files, query).map(reference),
  },
];

export function contextGroups(scope: Scope, query: string) {
  return sources.map(({ id, label, search }) => ({
    id,
    label,
    items: search(scope, query).map(choice => ({
      value: id + ":" + (choice.kind === "bot" ? choice.bot.id : choice.path),
      choice,
    })),
  })).filter(group => group.items.length > 0);
}
