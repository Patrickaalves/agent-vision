import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { BlocksIcon, CheckIcon, PuzzleIcon, ShieldCheckIcon, StoreIcon, WorkflowIcon } from "lucide-react";
import {
  AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
import { Button } from "@ui-sdk/react/button";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { toast } from "@ui-sdk/react/toast";
import type { Approval, ApprovalKind, ApprovalPolicy, PluginInfo, Project } from "@/api";
import { ApprovalDiff } from "@/components/approvals/ApprovalDiff";
import { ApprovalSummary } from "@/components/approvals/ApprovalSummary";
import { AreaPage, PRIMARY } from "@/components/bots/BotsArea";
import { CopyButton } from "@/components/CopyButton";
import { runAction } from "@/lib/actions";
import { approvalSubject, previousApproval, summaryDiff } from "@/lib/approval-diff";
import { useProjects } from "@/lib/daemon";
import { useApprovalPolicy, useApprovals, useApprove, useRevokeApproval, useSetApprovalPolicy } from "@/lib/daemon/approvals";
import { projectName } from "@/lib/bot-links";
import { count, relative } from "@/lib/format";
import { usePlugins } from "@/lib/plugins";
import { useNow } from "@/hooks/use-now";

const POLICIES: readonly ApprovalPolicy[] = ["ask", "never", "always"];
const KINDS: readonly ApprovalKind[] = ["workflow", "app", "source"];

const KIND_ICON: Record<ApprovalKind, typeof WorkflowIcon> = { workflow: WorkflowIcon, app: BlocksIcon, source: StoreIcon };

/** Filtro de onde vem: tudo, só o global (sem projeto) ou um projeto. */
const ALL = "all";
const GLOBAL = "global";

/** O nome que a tela mostra: o título do resumo ou, sem ele, o caminho (ou id). */
const nameOf = (approval: Approval) => approval.summary.title || approval.subject;

/** O começo do hash (`sha256:0123456789ab`), como no painel de plugins. */
const shortHash = (hash: string) => hash.slice(0, "sha256:".length + 12);

type Confirming = { approval: Approval; action: "approve" | "revoke" };

/** O que aparece em "Aprovadas": a versão mais nova de cada assunto e as anteriores que ainda valem. */
type ApprovedGroup = { latest: Approval; older: Approval[] };

const approvedAt = (a: Approval) => a.approved_at ?? a.requested_at;

function groupApproved(list: readonly Approval[]): ApprovedGroup[] {
  const groups = new Map<string, Approval[]>();
  for (const a of list) {
    const key = approvalSubject(a);
    groups.set(key, [...(groups.get(key) ?? []), a]);
  }
  return [...groups.values()]
    .map((items) => {
      const sorted = [...items].sort((x, y) => (approvedAt(x) < approvedAt(y) ? 1 : -1));
      return { latest: sorted[0], older: sorted.slice(1) };
    })
    .sort((x, y) => (approvedAt(x.latest) < approvedAt(y.latest) ? 1 : -1));
}

/**
 * `#/approvals`: o que pede aprovação por conteúdo (workflows, apps e fontes da loja) e o que já foi aprovado, com o
 * resumo do que cada um pode fazer e, num pedido que mudou, o que mudou desde a última versão aprovada. Os workflows
 * pendentes podem ser aprovados juntos (cada um com o hash que a tela mostrou); apps e fontes, um a um. Os plugins
 * esperando aprovação das permissões aparecem nos pendentes, com o caminho para o painel de plugins, que é quem os
 * aprova. No fim, a política de cada projeto.
 */
export function ApprovalsScreen() {
  const { t } = useTranslation();
  const approvals = useApprovals();
  const plugins = usePlugins();
  const projects = useProjects();
  const approve = useApprove();
  const revoke = useRevokeApproval();
  const [confirming, setConfirming] = useState<Confirming>();
  const [batch, setBatch] = useState<Approval[]>();
  const [kind, setKind] = useState<ApprovalKind | typeof ALL>(ALL);
  const [origin, setOrigin] = useState<string>(ALL);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  // A recusa da última decisão, na linha do assunto (o conteúdo mudou, a aprovação sumiu...).
  const [failure, setFailure] = useState<{ key: string; message: string }>();
  const all = useMemo(() => approvals.data ?? [], [approvals.data]);
  const visible = all.filter((a) =>
    (kind === ALL || a.kind === kind)
    && (origin === ALL || (origin === GLOBAL ? !a.project : a.project === origin)));
  const pending = visible.filter((a) => a.state === "pending");
  const approved = groupApproved(visible.filter((a) => a.state === "approved"));
  const waiting = kind === ALL && origin === ALL ? (plugins.data ?? []).filter((p) => p.status === "needs_approval") : [];
  const pendingCount = pending.length + waiting.length;
  const busy = approve.isPending || revoke.isPending;
  // Só workflows entram na aprovação em grupo; a seleção vale só para o que ainda está pendente e à vista.
  const selectable = pending.filter((a) => a.kind === "workflow");
  const chosen = selectable.filter((a) => selected.has(a.id));
  const allChosen = selectable.length > 0 && chosen.length === selectable.length;

  const decide = ({ approval, action }: Confirming) => {
    const name = nameOf(approval);
    setFailure(undefined);
    const fail = (error: Error) => setFailure({ key: approvalSubject(approval), message: error.message });
    if (action === "approve") {
      approve.mutate(approval, { onSuccess: () => void toast.success(t("approvals.approved", { name })), onError: fail });
    } else {
      revoke.mutate(approval.id, { onSuccess: () => void toast.success(t("approvals.revoked", { name })), onError: fail });
    }
  };
  /** Aprova um por um, cada um com o hash que a tela mostrou; um que mudou fica pendente com o motivo na linha. */
  const approveBatch = async (items: readonly Approval[]) => {
    setFailure(undefined);
    let ok = 0;
    for (const approval of items) {
      try {
        await approve.mutateAsync(approval);
        ok += 1;
      } catch (e) {
        setFailure({ key: approvalSubject(approval), message: e instanceof Error ? e.message : String(e) });
      }
    }
    setSelected(new Set());
    if (ok === items.length) toast.success(t("approvals.batch.done", { count: ok, n: count(ok) }));
    else toast.error(t("approvals.batch.partial", { ok: count(ok), total: count(items.length) }));
  };
  const toggle = (id: string, on: boolean) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const row = (approval: Approval, older: readonly Approval[] = []) => (
    <ApprovalRow
      key={approval.id}
      approval={approval}
      previous={approval.state === "pending" ? previousApproval(approval, all) : undefined}
      older={older}
      projects={projects.data}
      busy={busy}
      selectable={approval.state === "pending" && approval.kind === "workflow"}
      selected={selected.has(approval.id)}
      onSelect={(on) => toggle(approval.id, on)}
      failure={failure?.key === approvalSubject(approval) ? failure.message : undefined}
      onConfirm={setConfirming}
    />
  );

  const kindItems = [{ value: ALL, label: t("approvals.filter.allKinds") }, ...KINDS.map((k) => ({ value: k, label: t(`approvals.kind.${k}`) }))];
  const originItems = [
    { value: ALL, label: t("approvals.filter.allOrigins") },
    { value: GLOBAL, label: t("approvals.scope.global") },
    ...(projects.data ?? []).map((p) => ({ value: p.id, label: p.name })),
  ];

  return (
    <AreaPage title={t("approvals.screen.title")} subtitle={t("approvals.screen.subtitle")}>
      {approvals.isError ? (
        <p role="alert" className="text-failed text-sm">{approvals.error.message}</p>
      ) : approvals.isPending ? (
        <p role="status" className="av-shimmer text-muted-fg text-sm">{t("approvals.loading")}</p>
      ) : (
        <>
          <div role="group" aria-label={t("approvals.filter.label")} className="flex flex-wrap items-center gap-2">
            <FilterSelect label={t("approvals.filter.kind")} value={kind} items={kindItems}
              onChange={(value) => setKind(KINDS.find((k) => k === value) ?? ALL)} />
            <FilterSelect label={t("approvals.filter.origin")} value={origin} items={originItems} onChange={setOrigin} />
          </div>
          <Tabs defaultValue="pending" className="flex flex-col">
            <TabsList aria-label={t("approvals.tabs")} className="mb-3 shrink-0">
              <TabsTab value="pending">
                {t("approvals.tab.pending")}
                {pendingCount > 0 && <span className="text-muted-fg ml-1 tabular-nums">{count(pendingCount)}</span>}
              </TabsTab>
              <TabsTab value="approved">
                {t("approvals.tab.approved")}
                {approved.length > 0 && <span className="text-muted-fg ml-1 tabular-nums">{count(approved.length)}</span>}
              </TabsTab>
            </TabsList>
            <TabsPanel value="pending" className="flex flex-col gap-2">
              {selectable.length > 0 && (
                <div className="flex flex-wrap items-center gap-3">
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox aria-label={t("approvals.batch.selectAll")} checked={allChosen}
                      onCheckedChange={(on) => setSelected(on === true ? new Set(selectable.map((a) => a.id)) : new Set())}>
                      <CheckboxIndicator><CheckIcon aria-hidden /></CheckboxIndicator>
                    </Checkbox>
                    <span className="text-muted-fg">{t("approvals.batch.selected", { count: chosen.length, n: count(chosen.length) })}</span>
                  </label>
                  <Button className={PRIMARY} disabled={chosen.length === 0 || busy} onClick={() => setBatch(chosen)}>
                    <ShieldCheckIcon aria-hidden className="size-4" /> {t("approvals.batch.approve", { n: count(chosen.length) })}
                  </Button>
                </div>
              )}
              {pendingCount === 0 ? (
                <p className="text-muted-fg text-sm">{t("approvals.pending.empty")}</p>
              ) : (
                <ul aria-label={t("approvals.tab.pending")} className="border-line divide-line flex flex-col divide-y rounded-lg border">
                  {pending.map((a) => row(a))}
                  {waiting.map((plugin) => <PluginRow key={plugin.id} plugin={plugin} />)}
                </ul>
              )}
            </TabsPanel>
            <TabsPanel value="approved">
              {approved.length === 0 ? (
                <p className="text-muted-fg text-sm">{t("approvals.approved.empty")}</p>
              ) : (
                <ul aria-label={t("approvals.tab.approved")} className="border-line divide-line flex flex-col divide-y rounded-lg border">
                  {approved.map((group) => row(group.latest, group.older))}
                </ul>
              )}
            </TabsPanel>
          </Tabs>
        </>
      )}
      <PolicySection projects={projects.data ?? []} />
      {confirming && <ConfirmDialog confirming={confirming} onConfirm={() => decide(confirming)} onClose={() => setConfirming(undefined)} />}
      {batch && <BatchDialog items={batch} onConfirm={() => void approveBatch(batch)} onClose={() => setBatch(undefined)} />}
    </AreaPage>
  );
}

function FilterSelect({ label, value, items, onChange }: {
  label: string;
  value: string;
  items: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <Select value={value} items={items} onValueChange={(next) => { if (typeof next === "string") onChange(next); }}>
      <SelectTrigger aria-label={label} title={label} className="min-w-44 justify-between">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

function ApprovalRow({ approval, previous, older, projects, busy, selectable, selected, onSelect, failure, onConfirm }: {
  approval: Approval;
  /** A versão aprovada de antes, para um pedido que mudou. */
  previous: Approval | undefined;
  /** As versões anteriores ainda aprovadas do mesmo assunto (só em "Aprovadas"). */
  older: readonly Approval[];
  projects: readonly Project[] | undefined;
  busy: boolean;
  selectable: boolean;
  selected: boolean;
  onSelect: (on: boolean) => void;
  failure?: string;
  onConfirm: (confirming: Confirming) => void;
}) {
  const { t } = useTranslation();
  const now = useNow(60_000);
  const name = nameOf(approval);
  const Icon = KIND_ICON[approval.kind];
  const isPending = approval.state === "pending";
  const where = approval.project ? projectName(projects, approval.project) : t("approvals.scope.global");
  return (
    <li aria-label={name} className="flex flex-col gap-2 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-2">
          {selectable && (
            <Checkbox aria-label={t("approvals.batch.select", { name })} checked={selected} className="mt-0.5"
              onCheckedChange={(on) => onSelect(on === true)}>
              <CheckboxIndicator><CheckIcon aria-hidden /></CheckboxIndicator>
            </Checkbox>
          )}
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="flex items-center gap-2 font-medium">
              <Icon aria-hidden className="text-muted-fg size-4 shrink-0" />
              <span className="truncate">{name}</span>
              {isPending && (
                <span className="border-line text-muted-fg rounded-pill border px-2 text-xs font-normal">
                  {previous ? t("approvals.changed") : t("approvals.new")}
                </span>
              )}
            </span>
            <span className="text-muted-fg flex flex-wrap items-center gap-x-2 text-xs">
              <span>{t(`approvals.kind.${approval.kind}`)}</span>
              <span>· {where}</span>
              {approval.subject !== name && <span className="break-all">· {approval.subject}</span>}
              <span className="inline-flex items-center" title={approval.sha256}>
                · {previous
                  ? t("approvals.hashChange", { before: shortHash(previous.sha256), after: shortHash(approval.sha256) })
                  : t("approvals.hash", { hash: shortHash(approval.sha256) })}
                <CopyButton text={approval.sha256} label={t("approvals.copyHash", { name })} />
              </span>
              <span>
                · {isPending || !approval.approved_at
                  ? t("approvals.requestedAt", { when: relative(approval.requested_at, now) })
                  : t("approvals.approvedAt", { when: relative(approval.approved_at, now) })}
              </span>
            </span>
            <span className="text-muted-fg text-xs">{t("approvals.validIn", { where: t(`approvals.scope.${approval.scope}`) })}</span>
          </div>
        </div>
        <div className="flex shrink-0 gap-2">
          {isPending ? (
            <>
              <Button aria-label={t("approvals.discardLabel", { name })} onClick={() => onConfirm({ approval, action: "revoke" })}>
                {t("approvals.discard")}
              </Button>
              <Button aria-label={t("approvals.approveLabel", { name })} className={PRIMARY} disabled={busy}
                onClick={() => onConfirm({ approval, action: "approve" })}>
                <ShieldCheckIcon aria-hidden className="size-4" /> <span>{t("approvals.approve")}</span>
              </Button>
            </>
          ) : (
            <Button aria-label={t("approvals.revokeLabel", { name })} className="text-failed" disabled={busy}
              onClick={() => onConfirm({ approval, action: "revoke" })}>
              {t("approvals.revoke")}
            </Button>
          )}
        </div>
      </div>
      {approval.project && <PolicyNote project={approval.project} pending={isPending} />}
      {previous && (
        <div className="bg-muted flex flex-col gap-1 rounded-md p-2">
          <span className="text-xs font-medium">{t("approvals.diff.since", { when: relative(approvedAt(previous), now) })}</span>
          <ApprovalDiff lines={summaryDiff(previous.summary, approval.summary)} />
        </div>
      )}
      <ApprovalSummary summary={approval.summary} />
      {older.length > 0 && <OlderVersions items={older} busy={busy} onRevoke={(a) => onConfirm({ approval: a, action: "revoke" })} />}
      {failure && <p role="alert" className="text-failed text-sm">{failure}</p>}
    </li>
  );
}

/** A política do projeto, quando ela muda o efeito da aprovação: `never` recusa mesmo aprovado; `always` dispensa. */
function PolicyNote({ project, pending }: { project: string; pending: boolean }) {
  const { t } = useTranslation();
  const policy = useApprovalPolicy(project);
  if (policy.data === "never") return <p className="text-failed text-xs">{t("approvals.policyNote.never")}</p>;
  if (policy.data === "always" && pending) return <p className="text-muted-fg text-xs">{t("approvals.policyNote.always")}</p>;
  return null;
}

/** As versões anteriores do mesmo assunto que continuam aprovadas (valem onde o arquivo ainda está assim). */
function OlderVersions({ items, busy, onRevoke }: { items: readonly Approval[]; busy: boolean; onRevoke: (a: Approval) => void }) {
  const { t } = useTranslation();
  const now = useNow(60_000);
  return (
    <details className="text-xs">
      <summary className="text-muted-fg cursor-pointer">{t("approvals.older.title", { count: items.length, n: count(items.length) })}</summary>
      <p className="text-muted-fg mt-1">{t("approvals.older.hint")}</p>
      <ul aria-label={t("approvals.older.list")} className="mt-1 flex flex-col gap-1">
        {items.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-2">
            <span className="font-mono" title={a.sha256}>{shortHash(a.sha256)}</span>
            <span className="text-muted-fg">{t("approvals.approvedAt", { when: relative(approvedAt(a), now) })}</span>
            <Button className="text-failed ms-auto" disabled={busy} aria-label={t("approvals.older.revokeLabel", { hash: shortHash(a.sha256) })}
              onClick={() => onRevoke(a)}>
              {t("approvals.revoke")}
            </Button>
          </li>
        ))}
      </ul>
    </details>
  );
}

function PluginRow({ plugin }: { plugin: PluginInfo }) {
  const { t } = useTranslation();
  const name = plugin.manifest?.name || plugin.id;
  return (
    <li aria-label={name} className="flex flex-wrap items-start justify-between gap-2 p-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="flex items-center gap-2 font-medium">
          <PuzzleIcon aria-hidden className="text-muted-fg size-4 shrink-0" />
          <span className="truncate">{name}</span>
        </span>
        <span className="text-muted-fg text-xs">
          {t("approvals.kind.plugin")} · {t("approvals.plugin.hint")}
          {plugin.changes.length > 0 && ` ${t("approvals.plugin.changes", { changes: plugin.changes.join(", ") })}`}
        </span>
      </div>
      <Button aria-label={t("approvals.plugin.openLabel", { name })} onClick={() => runAction("app.settings", { tab: "plugins" })}>
        {t("approvals.plugin.open")}
      </Button>
    </li>
  );
}

/** Confirma aprovar (ou revogar, ou descartar o pedido) antes de mandar ao daemon; quem manda é a tela. */
function ConfirmDialog({ confirming, onConfirm, onClose }: { confirming: Confirming; onConfirm: () => void; onClose: () => void }) {
  const { t } = useTranslation();
  const { approval, action } = confirming;
  const name = nameOf(approval);
  const isPending = approval.state === "pending";
  const title = action === "approve"
    ? t("approvals.approveTitle", { name })
    : isPending ? t("approvals.discardTitle", { name }) : t("approvals.revokeTitle", { name });
  const description = action === "approve"
    ? t("approvals.approveDescription")
    : isPending ? t("approvals.discardDescription") : t("approvals.revokeDescription");
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <AlertDialogBackdrop />
      <AlertDialogContent className="modal-confirm">
        <div className="space-y-1">
          <AlertDialogTitle className="text-lg font-semibold">{title}</AlertDialogTitle>
          <AlertDialogDescription className="text-muted-fg text-sm">{description}</AlertDialogDescription>
        </div>
        {action === "approve" && <ApprovalSummary summary={approval.summary} />}
        <div className="flex justify-end gap-2">
          <AlertDialogClose>{t("approvals.cancel")}</AlertDialogClose>
          <AlertDialogClose value="confirm" className={action === "approve" ? PRIMARY : "text-failed"} data-agent-confirm={title} onClick={onConfirm}>
            {action === "approve" ? t("approvals.approveConfirm") : isPending ? t("approvals.discard") : t("approvals.revokeConfirm")}
          </AlertDialogClose>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Confirma a aprovação em grupo: a lista do que vai ser aprovado, com a autonomia máxima de cada um. */
function BatchDialog({ items, onConfirm, onClose }: { items: readonly Approval[]; onConfirm: () => void; onClose: () => void }) {
  const { t } = useTranslation();
  const title = t("approvals.batch.title", { count: items.length, n: count(items.length) });
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <AlertDialogBackdrop />
      <AlertDialogContent className="modal-confirm max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <div className="space-y-1">
          <AlertDialogTitle className="text-lg font-semibold">{title}</AlertDialogTitle>
          <AlertDialogDescription className="text-muted-fg text-sm">{t("approvals.batch.description")}</AlertDialogDescription>
        </div>
        <ul aria-label={t("approvals.batch.list")} className="flex flex-col gap-1 text-sm">
          {items.map((a) => (
            <li key={a.id} className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="font-medium">{nameOf(a)}</span>
              <span className={a.summary.max_autonomy === "full" || a.summary.max_autonomy === "ask" ? "text-cancelled text-xs font-medium" : "text-muted-fg text-xs"}>
                {a.summary.max_autonomy ? t(`task.autonomy.${a.summary.max_autonomy}`) : t("approvals.summary.none")}
              </span>
            </li>
          ))}
        </ul>
        <div className="flex justify-end gap-2">
          <AlertDialogClose>{t("approvals.cancel")}</AlertDialogClose>
          <AlertDialogClose value="confirm" className={PRIMARY} data-agent-confirm={title} onClick={onConfirm}>
            {t("approvals.batch.confirm", { n: count(items.length) })}
          </AlertDialogClose>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function PolicySection({ projects }: { projects: readonly Project[] }) {
  const { t } = useTranslation();
  return (
    <section aria-labelledby="approvals-policy" className="flex flex-col gap-2">
      <h2 id="approvals-policy" className="text-muted-fg text-xs font-semibold tracking-wide uppercase">{t("approvals.policy.title")}</h2>
      <p className="text-muted-fg text-sm">{t("approvals.policy.hint")}</p>
      {projects.length === 0 ? (
        <p className="text-muted-fg text-sm">{t("approvals.policy.empty")}</p>
      ) : (
        <ul className="border-line divide-line flex flex-col divide-y rounded-lg border">
          {projects.map((project) => <PolicyRow key={project.id} project={project} />)}
        </ul>
      )}
    </section>
  );
}

function PolicyRow({ project }: { project: Project }) {
  const { t } = useTranslation();
  const policy = useApprovalPolicy(project.id);
  const save = useSetApprovalPolicy();
  const items = POLICIES.map((value) => ({ value, label: t(`approvals.policy.${value}`) }));
  const label = t("approvals.policy.label", { project: project.name });
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 p-3">
      <span className="truncate text-sm">{project.name}</span>
      <Select
        value={policy.data ?? "ask"}
        items={items}
        disabled={!policy.isSuccess || save.isPending}
        onValueChange={(next) => {
          const value = POLICIES.find((p) => p === next);
          if (value) save.mutate({ project: project.id, policy: value });
        }}
      >
        <SelectTrigger aria-label={label} title={label} className="min-w-56 justify-between">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
        </SelectContent>
      </Select>
      {save.isError && <p role="alert" className="text-failed w-full text-sm">{save.error.message}</p>}
    </li>
  );
}
