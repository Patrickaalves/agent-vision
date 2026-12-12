import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Command, CommandEmpty, CommandGroup, CommandGroupLabel, CommandInput, CommandItem, CommandList } from "@ui-sdk/react/command";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/react/popover";
import { AtSignIcon, FileIcon, FolderIcon } from "lucide-react";
import type { Bot } from "@/api";
import { useContextSources } from "@/hooks/use-context-sources";
import type { ContextOption } from "@/lib/context/registry";
import { contextIcon } from "./ContextChips";
import { EntityAvatar } from "./EntityAvatar";

export function ContextPicker({
  projectId,
  iconOnly = false,
  className = "text-muted-fg h-auto border-transparent bg-transparent px-1 py-0 text-xs shadow-none",
  open,
  onOpenChange,
  onPick,
  bots,
  onPickBot,
  conversation,
}: {
  projectId: string | undefined;
  /** Só o ícone `@` (a caixa de mensagem); o rótulo continua para leitores de tela. */
  iconOnly?: boolean;
  className?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (path: string) => void;
  bots?: Bot[];
  conversation?: { taskId?: string; add: (option: ContextOption) => void };
  onPickBot?: (bot: Bot) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const { groups, truncated, empty } = useContextSources(projectId, open, query, onPickBot ? bots : undefined, conversation);
  const pick = (value: string) => {
    for (const group of groups) {
      const choice = group.items.find(item => item.value === value)?.choice;
      if (!choice) continue;
      if (choice.kind === "bot") onPickBot?.(choice.bot);
      else if (choice.kind === "context") conversation?.add(choice.option);
      else onPick(choice.path);
      return;
    }
  };

  return (
    <Popover open={open} onOpenChange={(next) => {
      if (next) setQuery("");
      onOpenChange(next);
    }}>
      <PopoverTrigger
        disabled={!projectId && !onPickBot}
        aria-label={t("delegate.insertReference")}
        title={t("delegate.insertReference")}
        className={className}
      >
        <AtSignIcon aria-hidden className={iconOnly ? "size-4" : "size-3.5"} />
        {!iconOnly && <> <span>{t("delegate.reference")}</span></>}
      </PopoverTrigger>
      <PopoverContent className="flex w-[min(28rem,90vw)] flex-col gap-2">
        <PopoverTitle className="sr-only">{t("delegate.insertReference")}</PopoverTitle>
        <Command filter={false} onAction={pick} query={query} onQueryChange={setQuery}
          className="flex min-h-0 flex-col gap-2">
          <CommandInput aria-label={t("delegate.searchReferences")} placeholder={t("delegate.searchReferencesPlaceholder")} />
          <CommandEmpty className="text-muted-fg p-2 text-sm">
            {empty}
          </CommandEmpty>
          <CommandList className="max-h-72 overflow-y-auto">
            {groups.map(({ id, label, items }) => (
              <CommandGroup key={id}>
                <CommandGroupLabel className="text-muted-fg px-2 py-1 text-xs">{t(label)}</CommandGroupLabel>
                {items.map(({ value, choice }) => {
                  if (choice.kind === "bot") {
                    const { bot } = choice;
                    return (
                      <CommandItem key={value} value={value} label={t("bots.mention.ask", { bot: bot.name })}>
                        <EntityAvatar avatar={bot.avatar} name={bot.name} size="xs" />
                        <span className="min-w-0 truncate text-sm">{bot.name}</span>
                        {bot.description && <span className="text-muted-fg min-w-0 truncate text-xs">{bot.description}</span>}
                      </CommandItem>
                    );
                  }
                  if (choice.kind === "context") {
                    const { option } = choice;
                    const Icon = contextIcon(option);
                    return (
                      <CommandItem key={value} value={value} label={option.label}>
                        <Icon aria-hidden className="text-muted-fg size-3.5 shrink-0" />
                        <span className="min-w-0 truncate text-sm">{option.label}</span>
                      </CommandItem>
                    );
                  }
                  const folder = choice.path.endsWith("/");
                  const Icon = folder ? FolderIcon : FileIcon;
                  const name = folder ? t("delegate.folderOption", { path: choice.path }) : choice.path;
                  return (
                    <CommandItem key={value} value={value} label={name} aria-label={name}>
                      <Icon aria-hidden className="text-muted-fg size-3.5 shrink-0" />
                      <span className="min-w-0 truncate font-mono text-xs">{choice.path}</span>
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
        {truncated && <p className="text-muted-fg text-xs">{t("delegate.filesTruncated")}</p>}
      </PopoverContent>
    </Popover>
  );
}
