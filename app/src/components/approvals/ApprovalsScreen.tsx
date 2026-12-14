import { useState } from "react";
import { useTranslation } from "react-i18next";
import { BlocksIcon, PuzzleIcon, ShieldCheckIcon, StoreIcon, WorkflowIcon } from "lucide-react";
import {
  AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
import { Button } from "@ui-sdk/react/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { toast } from "@ui-sdk/react/toast";
import type { Approval, ApprovalKind, ApprovalPolicy, PluginInfo, Project } from "@/api";
import { ApprovalSummary } from "@/components/approvals/ApprovalSummary";
import { AreaPage, PRIMARY } from "@/components/bots/BotsArea";
import { runAction } from "@/lib/actions";
import { useProjects } from "@/lib/daemon";
import { useApprovalPolicy, useApprovals, useApprove, useRevokeApproval, useSetApprovalPolicy } from "@/lib/daemon/approvals";
import { projectName } from "@/lib/docbot";
import { count, relative } from "@/lib/format";
import { usePlugins } from "@/lib/plugins";
import { useNow } from "@/hooks/use-now";

const POLICIES: readonly ApprovalPolicy[] = ["ask", "never", "always"];

const KIND_ICON: Record<ApprovalKind, typeof WorkflowIcon> = { workflow: WorkflowIcon, app: BlocksIcon, source: StoreIcon };

/** O nome que a tela mostra: o título do resumo ou, sem ele, o caminho (ou id). */
const nameOf = (approval: Approval) => approval.summary.title || approval.subject;

/** O assunto, que não muda quando o conteúdo muda (o pedido novo ganha outro id). */
const subjectKey = (approval: Approval) => `${approval.kind}:${approval.project ?? ""}:${approval.subject}`;

/** O começo do hash (`sha256:0123456789ab`), como no painel de plugins. */
const shortHash = (hash: string) => hash.slice(0, "sha256:".length + 12);

type Confirming = { approval: Approval; action: "approve" | "revoke" };

/**
 * `#/approvals`: o que pede aprovação por conteúdo (workflows, apps e fontes da loja) e o que já foi aprovado, com o
 * resumo do que cada um pode fazer. Os plugins esperando aprovação das permissões aparecem nos pendentes, com o
 * caminho para o painel de plugins, que é quem os aprova. No fim, a política de cada projeto.
 */
export function ApprovalsScreen() {
  const { t } = useTranslation();
  const approvals = useApprovals();
  const plugins = usePlugins();
  const projects = useProjects();
  const approve = useApprove();
  const revoke = useRevokeApproval();
  const [confirming, setConfirming] = useState<Confirming>();
  // A recusa da última decisão, na linha do assunto (o conteúdo mudou, a aprovação sumiu...).
  const [failure, setFailure] = useState<{ key: string; message: string }>();
  const list = approvals.data ?? [];
  const pending = list.filter((a) => a.state === "pending");
  const approved = list.filter((a) => a.state === "approved");
  const waiting = (plugins.data ?? []).filter((p) => p.status === "needs_approval");
  const pendingCount = pending.length + waiting.length;
  const busy = approve.isPending || revoke.isPending;

  const decide = ({ approval, action }: Confirming) => {
    const name = nameOf(approval);
    setFailure(undefined);
    const fail = (error: Error) => setFailure({ key: subjectKey(approval), message: error.message });
    if (action === "approve") {
      approve.mutate(approval, { onSuccess: () => void toast.success(t("approvals.approved", { name })), onError: fail });
    } else {
      revoke.mutate(approval.id, { onSuccess: () => void toast.success(t("approvals.revoked", { name })), onError: fail });
    }
  };
  const row = (approval: Approval) => (
    <ApprovalRow key={approval.id} approval={approval} projects={projects.data} busy={busy}
      failure={failure?.key === subjectKey(approval) ? failure.message : undefined} onConfirm={setConfirming} />
  );

  return (
    <AreaPage title={t("approvals.screen.title")} subtitle={t("approvals.screen.subtitle")}>
      {approvals.isError ? (
        <p role="alert" className="text-failed text-sm">{approvals.error.message}</p>
      ) : approvals.isPending ? (
        <p role="status" className="av-shimmer text-muted-fg text-sm">{t("approvals.loading")}</p>
      ) : (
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
          <TabsPanel value="pending">
            {pendingCount === 0 ? (
              <p className="text-muted-fg text-sm">{t("approvals.pending.empty")}</p>
            ) : (
              <ul aria-label={t("approvals.tab.pending")} className="border-line divide-line flex flex-col divide-y rounded-lg border">
                {pending.map(row)}
                {waiting.map((plugin) => <PluginRow key={plugin.id} plugin={plugin} />)}
              </ul>
            )}
          </TabsPanel>
          <TabsPanel value="approved">
            {approved.length === 0 ? (
              <p className="text-muted-fg text-sm">{t("approvals.approved.empty")}</p>
            ) : (
              <ul aria-label={t("approvals.tab.approved")} className="border-line divide-line flex flex-col divide-y rounded-lg border">
                {approved.map(row)}
              </ul>
            )}
          </TabsPanel>
        </Tabs>
      )}
      <PolicySection projects={projects.data ?? []} />
      {confirming && <ConfirmDialog confirming={confirming} onConfirm={() => decide(confirming)} onClose={() => setConfirming(undefined)} />}
    </AreaPage>
  );
}

function ApprovalRow({ approval, projects, busy, failure, onConfirm }: {
  approval: Approval;
  projects: readonly Project[] | undefined;
  busy: boolean;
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
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="flex items-center gap-2 font-medium">
            <Icon aria-hidden className="text-muted-fg size-4 shrink-0" />
            <span className="truncate">{name}</span>
          </span>
          <span className="text-muted-fg flex flex-wrap gap-x-2 text-xs">
            <span>{t(`approvals.kind.${approval.kind}`)}</span>
            <span>· {where}</span>
            {approval.subject !== name && <span className="break-all">· {approval.subject}</span>}
            <span title={approval.sha256}>· {t("approvals.hash", { hash: shortHash(approval.sha256) })}</span>
            <span title={t(`approvals.scope.${approval.scope}`)}>
              · {isPending || !approval.approved_at
                ? t("approvals.requestedAt", { when: relative(approval.requested_at, now) })
                : t("approvals.approvedAt", { when: relative(approval.approved_at, now) })}
            </span>
          </span>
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
      <ApprovalSummary summary={approval.summary} />
      {failure && <p role="alert" className="text-failed text-sm">{failure}</p>}
    </li>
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
