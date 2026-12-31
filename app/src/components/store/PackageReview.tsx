import { useState } from "react";
import type { TFunction } from "i18next";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@ui-sdk/react/button";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import type { InstalledPackage, PackageItem, PlannedItem } from "@/api";
import { Disclosure } from "@/components/Disclosure";
import { cx } from "@/lib/cx";
import { lineDiff } from "@/lib/line-diff";
import { useSaveSkill } from "@/lib/connections";
import { localized, packagePlanQuery, packageType, storeLanguage, useInstallPackage, type PackageView } from "@/lib/packages";
import { changesSince } from "@/lib/store-page";
import { PackageChanges } from "./PackageChanges";
import { itemAccess, ServerFacts } from "./PackageContents";

type File = PlannedItem["files"][number];

/** Um texto do item: inteiro quando ele chega, ou o que muda numa versão nova. */
function FileText({ file: { path, before, after } }: { file: File }) {
  const { t } = useTranslation();
  const text = after ?? before ?? "";
  if (before == null || after == null || before === after) {
    return <pre tabIndex={0} aria-label={path || t("store.review.text")} className="bg-muted max-h-72 overflow-auto rounded-md p-3 font-mono text-xs whitespace-pre-wrap">{text}</pre>;
  }
  return <div tabIndex={0} aria-label={t("store.review.changes", { name: path || t("store.review.text") })} className="border-line max-h-72 overflow-auto rounded-md border py-2 font-mono text-xs leading-5">
    {/* É prosa: a linha longa quebra, para o que mudou nunca ficar fora da vista. */}
    {lineDiff(before, after).lines.map((line, index) => (
      <div key={index} className={cx("px-3 break-words whitespace-pre-wrap", line.startsWith("+") && "bg-completed/15", line.startsWith("-") && "bg-failed/15")}>{line}</div>
    ))}
  </div>;
}

export function Files({ files, change }: { files: File[]; change: PlannedItem["change"] }) {
  // Numa atualização, o que não mudou só faria procurar o que mudou.
  const shown = change === "update" ? files.filter((file) => file.before !== file.after) : files;
  const [first, ...rest] = shown;
  if (!first) return null;
  return (
    <div className="flex flex-col gap-2">
      {files.length > 1 && <span className="font-mono text-xs">{first.path}</span>}
      <FileText file={first} />
      {rest.map((file) => (
        <Disclosure key={file.path} summary={<span className="font-mono text-xs">{file.path}</span>}>
          <FileText file={file} />
        </Disclosure>
      ))}
    </div>
  );
}

interface ItemProps {
  item: PackageItem;
  plan: PlannedItem;
  replace: boolean;
  onReplace: (on: boolean) => void;
  flags: { everywhere: boolean; terminal: boolean };
  onFlag: (key: "everywhere" | "terminal", on: boolean) => void;
}

/** O que a pessoa precisa saber de um item antes de aceitar, além do texto dele. */
export function itemNotes(t: TFunction, language: string, item: PackageItem, { change, mine, target, twin }: PlannedItem): string[] {
  const wanted = item.type === "preset" ? localized(item.name, language) : item.id;
  return [
    change === "create" && !mine && target !== wanted && t("store.review.renamed", { name: wanted, target }),
    twin && t("store.review.twin", { name: twin }),
    change === "same" && t("store.review.same"),
    change === "remove" && t(mine ? "store.review.removedKept" : "store.review.removed"),
    itemAccess(item) === "full" && change !== "remove" && t(`store.review.full.${item.type}`),
  ].filter((note) => typeof note === "string" && note !== "") as string[];
}

function ReviewItem({ item, plan, replace, onReplace, flags, onFlag }: ItemProps) {
  const { t, i18n } = useTranslation();
  const { change, mine, target } = plan;
  const kept = mine && change !== "same";
  const notes = itemNotes(t, i18n.language, item, plan);
  return (
    <section aria-label={target} className="border-line flex flex-col gap-3 rounded-lg border p-3">
      <h3 className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium"><span className="break-all">{target}</span> <span className="text-muted-fg text-xs font-normal">{t(`store.type.${item.type}`)}</span></h3>
      {notes.map((note) => <p key={note} className="text-muted-fg text-sm">{note}</p>)}
      {item.type === "connection" && <ServerFacts item={item} />}
      {change !== "same" && !(item.type === "connection" && change === "create") && <Files files={plan.files} change={change} />}
      {kept && change !== "remove" && (
        <label className="flex items-start gap-2 text-sm">
          <Checkbox checked={replace} onCheckedChange={(on) => onReplace(on === true)} className="mt-0.5"><CheckboxIndicator /></Checkbox>
          <span>{t(mine === "gone" ? "store.review.gone" : "store.review.edited")}</span>
        </label>
      )}
      {item.type === "skill" && change === "create" && (!mine || replace) && (
        <div className="flex flex-col gap-2">
          <p className="text-muted-fg text-sm">{t("store.review.where")}</p>
          <div className="flex flex-wrap gap-4 text-sm">
            {(["everywhere", "terminal"] as const).map((key) => (
              <label key={key} className="flex items-center gap-2">
                <Switch aria-label={t(`skills.${key}For`, { name: target })} checked={flags[key]} onCheckedChange={(on) => onFlag(key, on)}><SwitchThumb /></Switch>
                {t(`skills.${key}`)}
              </label>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

const NOWHERE = { everywhere: false, terminal: false };

/** Ler antes de instalar ou atualizar o que instrui os agents ou liga o app a um servidor. Nada muda até o botão. */
export function PackageReview({ pkg, onClose, onDone }: { pkg: PackageView; onClose: () => void; onDone: (record: InstalledPackage, flagged: boolean) => void }) {
  const { t, i18n } = useTranslation();
  const language = storeLanguage(i18n.language);
  const wanted = { id: pkg.id, sha256: pkg.sha256, language };
  const plan = useQuery(packagePlanQuery(wanted));
  const install = useInstallPackage();
  const save = useSaveSkill();
  const [replace, setReplace] = useState<readonly string[]>([]);
  const [flags, setFlags] = useState<Record<string, typeof NOWHERE>>({});
  const name = localized(pkg.name, i18n.language);
  const updating = pkg.installed !== null;
  const changes = pkg.installed ? changesSince(pkg.page, pkg.installed.version) : [];
  const items = plan.data?.items ?? [];
  const busy = install.isPending || save.isPending;
  const known = [...pkg.items, ...(pkg.installed?.items ?? [])];

  const confirm = async () => {
    const record = await install.mutateAsync({ ...wanted, replace: [...replace] });
    const chosen = Object.entries(flags).filter(([id, flag]) => (flag.everywhere || flag.terminal)
      // A que a pessoa apagou e desistiu de trazer de volta não existe para valer em algum lugar.
      && (replace.includes(id) || !items.find((one) => one.id === id)?.mine));
    for (const [id, flag] of chosen) {
      const target = record.placed?.find((one) => one.item === id)?.target;
      if (target) await save.mutateAsync({ name: target, ...flag });
    }
    onDone(record, chosen.length > 0);
  };
  const error = plan.error ?? install.error ?? save.error;

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogBackdrop />
      <DialogContent className="modal-md max-h-[calc(100dvh-2rem)] gap-4 overflow-hidden">
        <div className="space-y-1">
          <DialogTitle className="text-lg font-semibold">{t(updating ? "store.review.updateTitle" : "store.review.title", { name })}</DialogTitle>
          <DialogDescription className="text-muted-fg text-sm">{t(packageType(pkg) === "connection" ? "store.review.server" : "store.review.guide")}</DialogDescription>
        </div>
        {/* Só o texto rola: quem lê vê sempre onde aceitar ou desistir. */}
        <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-1">
        {changes.length > 0 && <section aria-label={t("store.page.changes")}><h3 className="mb-2 text-sm font-medium">{t("store.page.changes")}</h3><PackageChanges changes={changes} /></section>}
        {plan.isPending && <p role="status" className="av-shimmer text-muted-fg text-sm">{t("store.loading")}</p>}
        {items.map((one) => {
          const item = known.find((other) => other.id === one.id);
          return item && (
            <ReviewItem key={one.id} item={item} plan={one}
              replace={replace.includes(one.id)} onReplace={(on) => setReplace((prev) => (on ? [...prev, one.id] : prev.filter((id) => id !== one.id)))}
              flags={flags[one.id] ?? NOWHERE} onFlag={(key, on) => setFlags((prev) => ({ ...prev, [one.id]: { ...NOWHERE, ...prev[one.id], [key]: on } }))} />
          );
        })}
        </div>
        {error && <p role="alert" className="text-failed text-sm break-words">{error.message}</p>}
        <div className="flex justify-end gap-2">
          <DialogClose disabled={busy}>{t("store.cancel")}</DialogClose>
          <Button className="bg-primary text-primary-fg border-primary" disabled={!plan.data || busy} onClick={() => void confirm().catch(() => {})}>{t(updating ? "store.update" : "store.install")}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
