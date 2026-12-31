import { useTranslation } from "react-i18next";
import type { PageChange } from "@/api";
import { day } from "@/lib/format";
import { localized } from "@/lib/packages";

/** O que cada versão mudou, da mais nova para a mais antiga. */
export function PackageChanges({ changes }: { changes: readonly PageChange[] }) {
  const { i18n } = useTranslation();
  return (
    <ul className="flex flex-col gap-3 text-sm">
      {changes.map(({ version, date, notes }) => (
        <li key={version}>
          <p className="font-medium tabular-nums">{version} <span className="text-muted-fg font-normal">· {day(date)}</span></p>
          <ul className="ms-4 list-disc">{notes.map((note, i) => <li key={i} className="mt-0.5">{localized(note, i18n.language)}</li>)}</ul>
        </li>
      ))}
    </ul>
  );
}
