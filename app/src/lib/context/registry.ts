import type { Bot } from "@/api";
import { matchScore, rankFiles } from "@/lib/file-match";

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

// Em empate, preserve a prioridade dos arquivos. Bots continuam no início.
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
    id: "files",
    label: "bots.mention.files",
    search: ({ files }, query) => rankFiles(files, query).map(reference),
  },
  {
    id: "folders",
    label: "delegate.folders",
    search: ({ folders }, query) => rankFiles(folders, query, query.trim() ? 5 : 3).map(reference),
  },
];

export function contextGroups(scope: Scope, query: string) {
  const q = query.trim().toLowerCase();
  const groups = sources.map(({ id, label, search }) => ({
    id,
    label,
    items: search(scope, query).map(choice => ({
      value: id + ":" + (choice.kind === "bot" ? choice.bot.id : choice.path),
      choice,
    })),
  })).filter(group => group.items.length > 0);

  // Enter escolhe a primeira opção. Compare o melhor caminho de cada grupo.
  function priority({ items }: (typeof groups)[number]) {
    const first = items[0].choice;
    if (first.kind === "bot") return Number.MAX_VALUE;
    return q ? matchScore(first.path, q) ?? 0 : 0;
  }
  return groups.sort((a, b) => priority(b) - priority(a));
}
