import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { toast } from "@ui-sdk/react/toast";
import { AlertTriangleIcon, CheckIcon, FileCheckIcon, PowerIcon, RefreshCwIcon } from "lucide-react";
import {
  AGENT_LABEL,
  type AiMemoryAgentWiring,
  type AiMemoryDockerState,
  type AiMemoryKind,
  type AiMemorySettings,
  type AiMemoryState,
  type AiMemoryStatus,
  type AiMemoryWiring,
  type AgentKind,
  type Project,
} from "@/api";
import { PanelBlock } from "@/components/settings/PanelBlock";
import { cx } from "@/lib/cx";
import {
  useAiMemoryBusy,
  useAiMemoryDocker,
  useAiMemoryDockerAction,
  useAiMemoryMarker,
  useCreateAiMemoryMarker,
  useAiMemoryPreview,
  useAiMemorySettings,
  useAiMemoryStatus,
  useAiMemoryWiring,
  useApplyAiMemoryCli,
  useSaveAiMemorySettings,
} from "@/lib/daemon/ai-memory";
import { count } from "@/lib/format";
import { useProjects } from "@/lib/daemon/projects";
import { BridgeNotice } from "@/components/BridgeNotice";

const KINDS: readonly AiMemoryKind[] = ["mcp", "hooks"];
const WITH_TOOLS: readonly AiMemoryState[] = ["server_down", "needs_token", "ready"];

/**
 * Configurações → Memória: o estado do ai-memory e o que fazer, o servidor em Docker quando existe, a
 * matriz de ligação de cada CLI (a prévia vem antes de qualquer `--apply`) e o handoff no fim da tarefa.
 */
export function MemoryPanel() {
  const { t } = useTranslation();
  const status = useAiMemoryStatus();
  const settings = useAiMemorySettings();
  const state = status.data?.state;
  // O servidor e a matriz só fazem sentido com a integração ligada e a CLI instalada.
  const withTools = state !== undefined && WITH_TOOLS.includes(state);
  const docker = useAiMemoryDocker(withTools);
  const wiring = useAiMemoryWiring(withTools);
  const save = useSaveAiMemorySettings();
  const dockerAction = useAiMemoryDockerAction();
  const busy = useAiMemoryBusy();
  const [link, setLink] = useState<{ item: AiMemoryAgentWiring; kind: AiMemoryKind } | null>(null);
  const [feedback, setFeedback] = useState<{ error?: boolean; text: string } | null>(null);

  const loadError = status.isError ? status.error : settings.isError ? settings.error : null;
  if (!status.data || !settings.data) {
    return (
      <PanelBlock id="settings-memory" title={t("memory.title")} description={t("memory.description")}>
        {loadError ? (
          <div role="alert" className="text-failed flex flex-wrap items-center gap-2 text-sm">
            <span>{loadError.message || t("memory.loadError")}</span>
            <Button onClick={() => { void status.refetch(); void settings.refetch(); }}>
              {t("memory.recheck")}
            </Button>
          </div>
        ) : (
          <p role="status" className="av-shimmer text-muted-fg text-sm">{t("memory.loading")}</p>
        )}
      </PanelBlock>
    );
  }

  const current: AiMemoryStatus = status.data;
  const prefs: AiMemorySettings = settings.data;

  const changeSetting = async (patch: Partial<AiMemorySettings>) => {
    setFeedback(null);
    try {
      await save.mutateAsync({ ...prefs, ...patch });
    } catch (e) {
      setFeedback({ error: true, text: e instanceof Error ? e.message : t("memory.saveError") });
    }
  };

  const recheck = () => {
    setFeedback(null);
    void status.refetch();
    if (withTools) {
      void docker.refetch();
      void wiring.refetch();
    }
  };

  const runDocker = async (action: "start" | "stop") => {
    setFeedback(null);
    try {
      await dockerAction.mutateAsync(action);
    } catch (e) {
      const fallback = t(action === "start" ? "memory.server.startError" : "memory.server.stopError");
      setFeedback({ error: true, text: e instanceof Error ? e.message : fallback });
    }
  };

  return (
    <PanelBlock id="settings-memory" title={t("memory.title")} description={t("memory.description")}>
      <BridgeNotice ids={["ai-memory"]} />
      <section aria-labelledby="memory-status-title" className="border-line flex flex-col gap-3 rounded-lg border p-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <h4 id="memory-status-title" className="text-sm font-medium">{t("memory.status.title")}</h4>
              <StatePill state={current.state} />
            </div>
            {current.problem && <p className="text-muted-fg text-sm">{current.problem}</p>}
          </div>
          <Button onClick={recheck} disabled={status.isFetching} className="shrink-0">
            <RefreshCwIcon aria-hidden className={cx("size-3.5", status.isFetching && "animate-spin motion-reduce:animate-none")} />
            {t("memory.recheck")}
          </Button>
        </div>
        <StatusDetails status={current} />
        {current.state === "off" && (
          <div>
            <Button
              onClick={() => void changeSetting({ enabled: true })}
              disabled={save.isPending || busy}
              className="bg-primary text-primary-fg border-primary"
            >
              <PowerIcon aria-hidden className="size-4" /> {t("memory.enable")}
            </Button>
          </div>
        )}
      </section>

      {withTools && (
        <section aria-labelledby="memory-server-title" className="border-line flex flex-col gap-2 rounded-lg border p-3">
          <div className="flex flex-col gap-0.5">
            <h4 id="memory-server-title" className="text-sm font-medium">{t("memory.server.title")}</h4>
            <p className="text-muted-fg text-xs">{t("memory.server.description")}</p>
          </div>
          {docker.isError ? (
            <p role="alert" className="text-failed text-sm">{docker.error.message || t("memory.server.loadError")}</p>
          ) : !docker.data ? (
            <p role="status" className="av-shimmer text-muted-fg text-sm">{t("memory.loading")}</p>
          ) : (
            <ServerState
              docker={docker.data}
              busy={busy || dockerAction.isPending}
              onAction={(action) => void runDocker(action)}
            />
          )}
        </section>
      )}

      {withTools && (
        <section aria-labelledby="memory-matrix-title" className="border-line flex flex-col gap-2 rounded-lg border p-3">
          <div className="flex flex-col gap-0.5">
            <h4 id="memory-matrix-title" className="text-sm font-medium">{t("memory.matrix.title")}</h4>
            <p className="text-muted-fg text-xs">{t("memory.matrix.description")}</p>
          </div>
          <WiringMatrix
            wiring={wiring.data}
            error={wiring.isError ? wiring.error : null}
            loading={wiring.isPending}
            handoff={{ enabled: prefs.handoff, ready: current.state === "ready" }}
            onLink={(item, kind) => setLink({ item, kind })}
          />
        </section>
      )}

      <div className="border-line flex flex-col gap-3 border-t pt-3">
        <ToggleRow
          label={t("memory.enabled")}
          description={t("memory.enabledHint")}
          checked={prefs.enabled}
          disabled={save.isPending || busy}
          onChange={(value) => void changeSetting({ enabled: value })}
        />
        <ToggleRow
          label={t("memory.handoff")}
          description={t("memory.handoffHint")}
          checked={prefs.handoff}
          disabled={save.isPending || busy}
          onChange={(value) => void changeSetting({ handoff: value })}
        />
        <HandoffExample />
      </div>

      {withTools && <MarkerSection />}

      {feedback && (
        <p role={feedback.error ? "alert" : "status"} className={cx("text-sm", feedback.error ? "text-failed" : "text-muted-fg")}>
          {feedback.text}
        </p>
      )}

      {link && (
        <LinkDialog
          key={`${link.item.agent}:${link.kind}`}
          agent={link.item.agent}
          kind={link.kind}
          label={link.item.label || AGENT_LABEL[link.item.agent]}
          onClose={() => setLink(null)}
          onApplied={() => setLink(null)}
        />
      )}
    </PanelBlock>
  );
}

function StatePill({ state }: { state: AiMemoryState }) {
  const { t } = useTranslation();
  const color = state === "ready" ? "text-completed" : state === "server_down" || state === "needs_token" ? "text-cancelled" : "text-muted-fg";
  const dot = state === "ready" ? "bg-completed" : state === "server_down" || state === "needs_token" ? "bg-cancelled" : "bg-muted-fg";
  return (
    <span className={cx("border-line rounded-pill inline-flex items-center gap-1.5 border px-2 py-0.5 text-xs", color)}>
      <span aria-hidden="true" className={cx("rounded-pill size-1.5", dot)} />
      {t(`memory.state.${state}`)}
    </span>
  );
}

function StatusDetails({ status }: { status: AiMemoryStatus }) {
  const { t } = useTranslation();
  return (
    <dl className="text-muted-fg grid grid-cols-[fit-content(9rem)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
      {status.version && (
        <>
          <dt>{t("memory.versionLabel")}</dt>
          <dd>{status.version}</dd>
        </>
      )}
      {status.server_version && (
        <>
          <dt>{t("memory.serverVersionLabel")}</dt>
          <dd>{status.server_version}</dd>
        </>
      )}
      <dt>{t("memory.urlLabel")}</dt>
      <dd><code className="font-mono break-all">{status.url}</code></dd>
      {status.path && (
        <>
          <dt>{t("memory.pathLabel")}</dt>
          <dd><code className="font-mono break-all">{status.path}</code></dd>
        </>
      )}
      {status.counts && (
        <>
          <dt>{t("memory.countsLabel")}</dt>
          <dd>
            {t("memory.counts", {
              sessions: count(status.counts.sessions),
              observations: count(status.counts.observations),
              pages: count(status.counts.pages_latest),
            })}
          </dd>
        </>
      )}
    </dl>
  );
}

function ServerState({ docker, busy, onAction }: {
  docker: AiMemoryDockerState;
  busy: boolean;
  onAction: (action: "start" | "stop") => void;
}) {
  const { t } = useTranslation();
  const ready = docker.installed && docker.running && docker.server_os === "linux";
  const container = docker.container;
  const canStart = ready && (!container || (container.pinned && !container.running));
  const canStop = ready && container?.running === true;
  return (
    <>
      {docker.problem && <p className="text-muted-fg text-sm">{docker.problem}</p>}
      {docker.installed && docker.running && docker.version && (
        <p className="text-muted-fg text-xs">{t("memory.server.dockerVersion", { version: docker.version })}</p>
      )}
      {container && (
        <div className="flex flex-col gap-1 text-xs">
          <p className="text-muted-fg">{t("memory.server.containerStatus", { status: container.status })}</p>
          <code className="text-muted-fg font-mono break-all">{container.image}</code>
          {!container.pinned && (
            <p className="text-cancelled flex items-start gap-1.5">
              <AlertTriangleIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span>{t("memory.server.unpinned", { image: container.image })}</span>
            </p>
          )}
        </div>
      )}
      {(canStart || canStop) && (
        <div className="flex flex-wrap gap-2">
          {canStart && (
            <Button onClick={() => onAction("start")} disabled={busy} className="bg-primary text-primary-fg border-primary">
              {t("memory.server.start")}
            </Button>
          )}
          {canStop && (
            <Button onClick={() => onAction("stop")} disabled={busy}>
              {t("memory.server.stop")}
            </Button>
          )}
        </div>
      )}
      {busy && <p role="status" className="av-shimmer text-muted-fg text-xs">{t("memory.busy")}</p>}
    </>
  );
}

/** O handoff do fim da tarefa: a preferência e se o servidor está pronto (cada CLI diz o resto). */
type HandoffState = { enabled: boolean; ready: boolean };

function WiringMatrix({ wiring, error, loading, handoff, onLink }: {
  wiring: AiMemoryWiring | undefined;
  error: Error | null;
  loading: boolean;
  handoff: HandoffState;
  onLink: (item: AiMemoryAgentWiring, kind: AiMemoryKind) => void;
}) {
  const { t } = useTranslation();
  if (error) return <p role="alert" className="text-failed text-sm">{error.message || t("memory.matrix.loadError")}</p>;
  if (!wiring) return <p role="status" className="av-shimmer text-muted-fg text-sm">{loading ? t("memory.loading") : t("memory.matrix.loadError")}</p>;
  return (
    <>
      {wiring.problem && <p className="text-muted-fg text-sm">{wiring.problem}</p>}
      <ul aria-label={t("memory.matrix.list")} className="flex flex-col gap-3">
        {wiring.agents.map((item) => (
          <AgentRow key={item.agent} item={item} sharedProblem={wiring.problem} handoff={handoff} onLink={(kind) => onLink(item, kind)} />
        ))}
      </ul>
    </>
  );
}

function AgentRow({ item, sharedProblem, handoff, onLink }: {
  item: AiMemoryAgentWiring;
  sharedProblem?: string;
  handoff: HandoffState;
  onLink: (kind: AiMemoryKind) => void;
}) {
  const { t } = useTranslation();
  const label = item.label || AGENT_LABEL[item.agent];
  if (!item.supported) {
    return (
      <li aria-label={label} className="border-line flex flex-col gap-1 rounded-lg border p-3 text-sm">
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{label}</span>
          <span className="border-line text-muted-fg rounded-pill border px-2 text-xs">{t("memory.unsupported")}</span>
        </span>
        {item.problem && <p className="text-muted-fg text-xs">{item.problem}</p>}
      </li>
    );
  }
  const blocked = !!item.problem || !!sharedProblem;
  const problem = item.problem && item.problem !== sharedProblem ? item.problem : null;
  const endOfTask = endOfTaskState(item, handoff);
  return (
    <li aria-label={label} className="border-line flex flex-col gap-2 rounded-lg border p-3 text-sm">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-medium">{label}</span>
        {item.name && <code className="text-muted-fg font-mono text-xs">{item.name}</code>}
      </div>
      {problem && <p className="text-muted-fg text-xs">{problem}</p>}
      <div className="flex flex-col gap-1.5">
        {KINDS.map((kind) => {
          const linked = item[kind];
          const kindLabel = t(`memory.kind.${kind}`);
          return (
            <div key={kind} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              <span className="text-muted-fg w-12 shrink-0">{kindLabel}</span>
              <span className={cx("inline-flex items-center gap-1", linked ? "text-completed" : "text-muted-fg")}>
                {linked && <CheckIcon aria-hidden className="size-3.5" />}
                {t(linked ? "memory.linked" : "memory.notLinked")}
              </span>
              {!linked && !blocked && (
                <Button
                  onClick={() => onLink(kind)}
                  aria-label={t("memory.linkFor", { kind: kindLabel, agent: label })}
                  className="ms-auto"
                >
                  {t("memory.link")}
                </Button>
              )}
            </div>
          );
        })}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" data-testid="memory-end-of-task">
          <span className="text-muted-fg w-12 shrink-0">{t("memory.endOfTask.label")}</span>
          <span className={cx(endOfTask === "on" ? "text-completed" : "text-muted-fg")}>{t(`memory.endOfTask.${endOfTask}`)}</span>
        </div>
      </div>
    </li>
  );
}

/**
 * O que o handoff do fim da tarefa faz nesta CLI, como o daemon decide (ADR 0057): desligado na preferência, a cargo
 * dos hooks quando eles estão ligados, parado sem o servidor pronto, ou gravado pelo agent-vision.
 */
function endOfTaskState(item: AiMemoryAgentWiring, handoff: HandoffState): "off" | "hooks" | "down" | "on" {
  if (!handoff.enabled) return "off";
  if (item.hooks) return "hooks";
  if (!handoff.ready) return "down";
  return "on";
}

/** O exemplo do que o handoff do fim da tarefa guarda: só fatos, nunca o prompt nem a saída. */
function HandoffExample() {
  const { t } = useTranslation();
  const rows = ["result", "duration", "files"] as const;
  return (
    <details className="text-sm">
      <summary className="text-muted-fg cursor-pointer text-xs">{t("memory.handoffExample.title")}</summary>
      <div className="mt-2 flex flex-col gap-2">
        <dl className="bg-muted grid grid-cols-[fit-content(9rem)_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-md p-2 text-xs">
          {rows.map((row) => (
            <div key={row} className="contents">
              <dt className="text-muted-fg">{t(`memory.handoffExample.${row}`)}</dt>
              <dd>{t(`memory.handoffExample.${row}Value`)}</dd>
            </div>
          ))}
        </dl>
        <p className="text-muted-fg text-xs">{t("memory.handoffExample.never")}</p>
      </div>
    </details>
  );
}

/**
 * O marcador `.ai-memory.toml` de cada projeto: fixa o espaço e o projeto da memória daquela pasta. Criar é sempre
 * pedido da pessoa, com confirmação; o daemon nunca sobrescreve um que já existe.
 */
function MarkerSection() {
  const { t } = useTranslation();
  const projects = useProjects();
  const list = projects.data ?? [];
  if (!projects.data) return null;
  return (
    <section aria-labelledby="memory-marker-title" className="border-line flex flex-col gap-2 rounded-lg border p-3">
      <div className="flex flex-col gap-0.5">
        <h4 id="memory-marker-title" className="text-sm font-medium">{t("memory.marker.title")}</h4>
        <p className="text-muted-fg text-xs">{t("memory.marker.description")}</p>
      </div>
      {list.length === 0 ? (
        <p className="text-muted-fg text-sm">{t("memory.marker.noProjects")}</p>
      ) : (
        <ul aria-label={t("memory.marker.list")} className="divide-line flex flex-col divide-y">
          {list.map((project) => <MarkerRow key={project.id} project={project} />)}
        </ul>
      )}
    </section>
  );
}

function MarkerRow({ project }: { project: Project }) {
  const { t } = useTranslation();
  const marker = useAiMemoryMarker(project.id);
  const create = useCreateAiMemoryMarker();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    setError(null);
    try {
      const created = await create.mutateAsync(project.id);
      setConfirming(false);
      toast.success(t("memory.marker.created", { project: project.name, path: created.path }));
    } catch (e) {
      setConfirming(false);
      setError(e instanceof Error && e.message ? e.message : t("memory.marker.error"));
    }
  };
  const folder = project.path.split(/[\\/]/).filter(Boolean).pop() ?? project.name;
  return (
    <li aria-label={project.name} className="flex flex-col gap-1 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 truncate font-medium">{project.name}</span>
        {marker.data?.exists ? (
          <span className="text-completed inline-flex items-center gap-1 text-xs">
            <FileCheckIcon aria-hidden className="size-3.5" /> {t("memory.marker.exists")}
          </span>
        ) : marker.data ? (
          <>
            <span className="text-muted-fg text-xs">{t("memory.marker.missing")}</span>
            <Button className="ms-auto" disabled={create.isPending} onClick={() => setConfirming(true)}
              aria-label={t("memory.marker.createLabel", { project: project.name })}>
              {t("memory.marker.create")}
            </Button>
          </>
        ) : marker.isError ? (
          <span className="text-failed text-xs">{marker.error.message}</span>
        ) : null}
      </div>
      {error && <p role="alert" className="text-failed text-xs break-words">{error}</p>}
      {confirming && marker.data && (
        <Dialog open onOpenChange={(next) => { if (!next && !create.isPending) setConfirming(false); }}>
          <DialogBackdrop />
          <DialogContent className="modal-sm flex flex-col gap-4">
            <div className="space-y-1">
              <DialogTitle className="text-lg font-semibold">{t("memory.marker.confirmTitle", { project: project.name })}</DialogTitle>
              <DialogDescription className="text-muted-fg text-sm">{t("memory.marker.confirmDescription")}</DialogDescription>
            </div>
            <pre className="bg-muted rounded-md p-2 font-mono text-xs break-words whitespace-pre-wrap">
              {`# ${marker.data.path}\nworkspace = "default"\nproject = "${folder}"`}
            </pre>
            <div className="flex justify-end gap-2">
              <DialogClose>{t("memory.preview.cancel")}</DialogClose>
              <Button onClick={() => void confirm()} disabled={create.isPending} className="bg-primary text-primary-fg border-primary">
                {t("memory.marker.confirm")}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </li>
  );
}

function ToggleRow({ label, description, checked, disabled, onChange }: {
  label: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Field>
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-0.5">
          <FieldLabel>{label}</FieldLabel>
          {description && <FieldDescription>{description}</FieldDescription>}
        </div>
        <Switch aria-label={label} checked={checked} disabled={disabled} onCheckedChange={(value) => onChange(value)}>
          <SwitchThumb />
        </Switch>
      </div>
    </Field>
  );
}

function LinkDialog({ agent, kind, label, onClose, onApplied }: {
  agent: AgentKind;
  kind: AiMemoryKind;
  label: string;
  onClose: () => void;
  onApplied: () => void;
}) {
  const { t } = useTranslation();
  const preview = useAiMemoryPreview(agent, kind);
  const apply = useApplyAiMemoryCli();
  const [error, setError] = useState<string | null>(null);
  const kindLabel = t(`memory.kind.${kind}`);
  const title = t("memory.linkFor", { kind: kindLabel, agent: label });
  const confirm = async () => {
    setError(null);
    try {
      await apply.mutateAsync({ agent, kind, confirm: true });
      onApplied();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("memory.preview.applyError"));
    }
  };
  const output = preview.data ? [preview.data.stdout, preview.data.stderr].filter(Boolean).join("\n") : "";
  return (
    <Dialog open onOpenChange={(next) => { if (!next && !apply.isPending) onClose(); }}>
      <DialogBackdrop />
      <DialogContent className="modal-md max-h-[calc(100dvh-2rem)] gap-4 overflow-y-auto">
        <div className="space-y-1">
          <DialogTitle className="text-lg font-semibold">{title}</DialogTitle>
          <DialogDescription className="text-muted-fg text-sm">{t("memory.preview.description")}</DialogDescription>
        </div>
        {preview.isError ? (
          <p role="alert" className="text-failed text-sm break-words">{preview.error.message}</p>
        ) : !preview.data ? (
          <p role="status" className="av-shimmer text-muted-fg text-sm">{t("memory.preview.loading")}</p>
        ) : (
          <>
            <div className="flex flex-col gap-1">
              <span className="text-muted-fg text-xs font-medium">{t("memory.preview.command")}</span>
              <pre className="bg-muted rounded-md p-2 font-mono text-xs break-words whitespace-pre-wrap">{preview.data.command}</pre>
            </div>
            {output && (
              <div className="flex flex-col gap-1">
                <span className="text-muted-fg text-xs font-medium">{t("memory.preview.output")}</span>
                <pre className="bg-muted rounded-md p-2 font-mono text-xs break-words whitespace-pre-wrap">{output}</pre>
              </div>
            )}
          </>
        )}
        {error && <p role="alert" className="text-failed text-sm break-words">{error}</p>}
        <div className="flex justify-end gap-2">
          <DialogClose>{t("memory.preview.cancel")}</DialogClose>
          {preview.data && (
            <Button
              onClick={() => void confirm()}
              disabled={apply.isPending}
              className="bg-primary text-primary-fg border-primary"
            >
              {apply.isPending ? t("memory.preview.applying") : t("memory.preview.apply")}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
