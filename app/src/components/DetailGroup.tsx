import { useState, type ReactNode } from "react";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { ChevronRightIcon, type LucideIcon } from "lucide-react";
import type { DetailSection } from "@/lib/detail-layout";
import { useUpdateUserSettings, useUserSettings } from "@/lib/settings-context";

export function useDetailOpen(id: DetailSection, initial = true) {
  const { detailLayout, detailRemember } = useUserSettings();
  const update = useUpdateUserSettings();
  const { expanded } = detailLayout;
  const [local, setLocal] = useState<{ open: boolean; layout: typeof expanded }>();
  const localOpen = local?.layout === expanded ? local.open : undefined;
  const open = (detailRemember ? expanded[id] : localOpen) ?? initial;
  return {
    open,
    onOpenChange(next: boolean) {
      if (!detailRemember) setLocal({ open: next, layout: expanded });
      else update({ detailLayout: { ...detailLayout, expanded: { ...expanded, [id]: next } } });
    },
  };
}

export function DetailGroup({ id, label, icon: Icon, children, summary, initial }: {
  id: DetailSection; label: string; icon: LucideIcon; children: ReactNode; summary?: ReactNode; initial?: boolean;
}) {
  const state = useDetailOpen(id, initial ?? true);
  return (
    <section aria-label={label}>
      <Collapsible {...state}>
        <h3>
          <CollapsibleTrigger className="group hover:bg-muted flex h-auto min-h-7 whitespace-normal text-start w-full justify-start gap-2 border-0 bg-transparent px-0 text-sm font-medium shadow-none">
            <Icon aria-hidden className="text-muted-fg size-4" />
            {label}
            <span className="text-muted-fg ms-auto flex min-w-0 flex-wrap items-center justify-end gap-x-1 text-xs font-normal tabular-nums">{summary}</span>
            <ChevronRightIcon aria-hidden className="text-muted-fg group-aria-expanded:rotate-90" />
          </CollapsibleTrigger>
        </h3>
        <CollapsiblePanel className="flex flex-col gap-2 pt-2">{children}</CollapsiblePanel>
      </Collapsible>
    </section>
  );
}
