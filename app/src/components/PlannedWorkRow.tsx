import { useTranslation } from "react-i18next";
import type { PlannedWorkItem, Project } from "@/api";
import { cx } from "@/lib/cx";
import { WORK_KIND_ICON, WORK_STATUS_TEXT, WorkLink } from "./WorkTrail";

export function PlannedWorkRow({ item, projects }: { item: PlannedWorkItem; projects: Project[] }) {
  const { t } = useTranslation();
  const Icon = WORK_KIND_ICON[item.kind];
  const project = projects.find((p) => p.id === item.project_id);
  return (
    <li data-flip-id={`work-${item.id}`}>
      <WorkLink item={item} view="work" className="border-line hover:bg-muted flex min-w-0 flex-col gap-0.5 rounded-lg border px-3 py-2 text-sm no-underline">
        <span className="flex min-w-0 items-center gap-2">
          <Icon aria-hidden className="text-muted-fg size-3.5 shrink-0" />
          <span className="sr-only">{t(`plannedWork.kind.${item.kind}`)}: </span>
          <span className="min-w-0 flex-1 truncate font-medium">{item.title}</span>
          <span className={cx("shrink-0 text-xs font-medium", WORK_STATUS_TEXT[item.status])}>
            {t(`plannedWork.status.${item.status}`)}
          </span>
        </span>
        {(project || item.note) && (
          <span className="text-muted-fg truncate ps-5.5 text-xs">
            {[project?.name, item.status === "waiting" ? item.note : null].filter(Boolean).join(" · ")}
          </span>
        )}
      </WorkLink>
    </li>
  );
}
