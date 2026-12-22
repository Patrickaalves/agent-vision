// Um chamado: o trabalho da etapa escolhida (conversa, automação e ambientes) com quase toda a tela e, numa linha só acima
// dele, as abas e a barra das etapas. A barra abre o painel do chamado (dados, etapas, ações, passos, espera, itens,
// memória e histórico), que fica fechado até o usuário pedir. Os arquivos abertos pelo Explorador ficam em abas à direita.
import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ArrowLeftIcon, CheckIcon, ChevronDownIcon, EllipsisIcon, FilesIcon, PencilIcon, Trash2Icon, XIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Input } from "@ui-sdk/react/input";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { toast } from "@ui-sdk/react/toast";
import type { CaseSettings, CaseView, CaseWaiting } from "@/api";
import { PRIMARY } from "@/components/bots/BotsArea";
import { ExternalNumber } from "@/components/board/work/WorkCard";
import { usePersistentState } from "@/hooks/use-persistent-state";
import { DONE, editOf, nextStage } from "@/lib/cases";
import { showCaseFiles } from "@/lib/files-panel";
import { cx } from "@/lib/cx";
import { useCases, useCheckCaseStep, useDeleteCase, useEditCase, useRememberCase } from "@/lib/daemon/cases";
import { dateTimeShort } from "@/lib/format";
import { validateRootSearch } from "@/router-search";
import { CaseAutomation } from "./CaseAutomation";
import { CaseChats } from "./CaseChats";
import { CaseComments } from "./CaseComments";
import { CaseFilesSplit } from "./CaseFileTabs";
import { CaseEnvironments } from "./CaseEnvironments";
import { EditCaseDialog } from "./EditCaseDialog";
import { Choice, useCaseMove, useStageName } from "./parts";

const BLOCK = "border-line flex min-w-0 flex-col gap-2 rounded-lg border p-4";

export function CaseScreen({ caseId }: { caseId: string }) {
  const { t } = useTranslation();
  const query = useCases();
  const item = query.data?.cases.find((c) => c.id === caseId);
  if (query.isError) return <p role="alert" className="text-failed p-8 text-sm">{query.error.message}</p>;
  if (!query.data) return <p role="status" className="text-muted-fg p-8 text-sm">{t("cases.loading")}</p>;
  if (!item) return <p className="text-muted-fg p-8 text-sm">{t("cases.notFound")}</p>;
  return <CaseDetail item={item} settings={query.data.settings} />;
}

function CaseDetail({ item, settings }: { item: CaseView; settings: CaseSettings }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const next = nextStage(item);
  const kind = settings.kinds.find((k) => k.id === item.kind)?.name;
  const stageName = useStageName(settings);
  const moving = useCaseMove(settings);
  const check = useCheckCaseStep();
  const remove = useDeleteCase();
  const [removing, setRemoving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [tab, setTab] = useState("chat");
  const [picked, setPicked] = useState<string | null>(null);
  // Aberto ou fechado vale para todos os chamados: quem usa o painel costuma querê-lo sempre.
  const [panel, setPanel] = usePersistentState("av.case-panel", false);
  const rootRef = useRef<HTMLElement>(null);
  const current = item.stage === DONE ? item.stages.length : item.stages.findIndex((s) => s.id === item.stage);
  const shown = item.stages.find((s) => s.id === picked) ?? item.stages[Math.min(current, item.stages.length - 1)]!;
  const fail = (e: unknown) => toast.error(t("cases.error"), { description: e instanceof Error ? e.message : undefined });
  const go = async (stage: string) => {
    await moving.move(item, stage);
    setPicked(null);
  };

  // Quando o painel de baixo cresce (a divisória é arrastável como no VS Code), o chamado rola o próprio
  // conteúdo até o campo de mensagem da conversa, em vez de escondê-lo atrás do painel.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || tab !== "chat") return;
    const reveal = (form: HTMLElement) => {
      const overflow = form.getBoundingClientRect().bottom - root.getBoundingClientRect().bottom;
      if (overflow > 0) root.scrollTop += overflow;
    };
    let form = root.querySelector<HTMLElement>('form[data-scope="conversation"]');
    if (form) reveal(form);
    // A conversa carrega depois da tela e troca ao mudar de conversa/etapa; até o campo existir, acompanha.
    const mutations = typeof MutationObserver === "undefined" ? undefined : new MutationObserver(() => {
      if (form?.isConnected) return;
      const next = root.querySelector<HTMLElement>('form[data-scope="conversation"]');
      if (!next) return;
      form = next;
      reveal(next);
    });
    mutations?.observe(root, { childList: true, subtree: true });
    // Arrastar a divisória ou redimensionar a janela recalcula a altura visível.
    const resizes = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => { if (form?.isConnected) reveal(form); });
    resizes?.observe(root);
    return () => { mutations?.disconnect(); resizes?.disconnect(); };
  }, [tab, shown.id, item.id]);

  return (
    <CaseFilesSplit item={item}>
    <section ref={rootRef} className="@container flex h-full min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-4 py-2 md:px-8">
      {!panel && <h1 className="sr-only">{item.title}</h1>}
      {item.folder_missing && <p role="alert" className="text-failed text-sm">{t("cases.folderMissing")}</p>}
      {/* O trabalho ocupa a altura que sobra (o painel de baixo a encolhe) e a conversa estica até o fim dela, com o campo
          de mensagem à vista; com o chamado estreito, o painel vai para baixo e a tela rola. Mede-se a largura do chamado,
          não a da janela: as abas de arquivos e as janelas laterais também tomam espaço. */}
      <div className={cx("grid gap-2 @4xl:min-h-0 @4xl:flex-1", panel && "@4xl:grid-cols-[minmax(0,1fr)_minmax(16rem,22rem)]")}>
        <Tabs value={tab} onValueChange={(value) => setTab(String(value))} className="flex min-h-0 min-w-0 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Link to="/board" search={(s) => ({ ...validateRootSearch(s), view: "cases" })} aria-label={t("cases.back")} title={t("cases.back")}
              className="text-muted-fg hover:text-fg flex size-7 shrink-0 items-center justify-center rounded-md">
              <ArrowLeftIcon aria-hidden className="size-4" />
            </Link>
            <TabsList aria-label={t("cases.work", { stage: shown.name })}>
              <TabsTab value="chat">{t("cases.tab.chat")}</TabsTab>
              <TabsTab value="automation">{t("cases.tab.automation")}</TabsTab>
              <TabsTab value="environments">{t("cases.tab.environments")}</TabsTab>
            </TabsList>
            <StageBar item={item} current={current} open={panel} onToggle={() => setPanel(!panel)} />
          </div>
          <TabsPanel value="chat" className={cx(tab === "chat" && "flex min-h-0 flex-1 flex-col")}>{tab === "chat" && <CaseChats key={shown.id} item={item} stage={shown} settings={settings} />}</TabsPanel>
          <TabsPanel value="automation">{tab === "automation" && <CaseAutomation key={shown.id} item={item} stage={shown} settings={settings} />}</TabsPanel>
          <TabsPanel value="environments">{tab === "environments" && <CaseEnvironments item={item} stage={shown.id} />}</TabsPanel>
        </Tabs>
        {panel && (
        <aside id="case-panel" aria-label={t("cases.panel")} className="flex min-w-0 flex-col gap-3 @4xl:min-h-0 @4xl:overflow-y-auto">
          <section className={BLOCK}>
            <div className="flex items-start justify-between gap-2">
              <h1 className="min-w-0 text-base font-semibold break-words">{item.title}</h1>
              <Button aria-label={t("cases.panel.close")} title={t("cases.panel.close")} className="size-7 shrink-0 p-0" onClick={() => setPanel(false)}>
                <XIcon aria-hidden className="size-4" />
              </Button>
            </div>
            {item.goal && <p className="text-muted-fg text-sm whitespace-pre-wrap">{item.goal}</p>}
            {item.details.length > 0 && (
              <dl className="grid gap-x-3 gap-y-1 text-sm">
                {item.details.map(({ id, name, text }) => (
                  <Fragment key={id}><dt className="font-medium">{name}</dt><dd className="text-muted-fg min-w-0 whitespace-pre-wrap">{text}</dd></Fragment>
                ))}
              </dl>
            )}
            <nav aria-label={t("cases.stages")}>
              <ol className="flex flex-col gap-1">
                {item.stages.map((stage, i) => (
                  <li key={stage.id}>
                    <button type="button" aria-pressed={stage.id === shown.id} aria-current={i === current ? "step" : undefined} onClick={() => setPicked(stage.id)}
                      className="border-line hover:bg-muted aria-pressed:bg-muted flex w-full items-center justify-between gap-2 rounded-md border px-2.5 py-1 text-left text-sm">
                      <span className="min-w-0 truncate font-medium">{i + 1}. {stage.name}</span>
                      <span className={cx("shrink-0 text-xs", i === current ? "text-running" : i < current && stage.steps.every((s) => s.done) ? "text-completed" : "text-muted-fg")}>
                        {t(`cases.stage.${i < current ? "done" : i === current ? "current" : "next"}`)} · {stage.steps.filter((s) => s.done).length}/{stage.steps.length}
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            </nav>
            <div className="flex flex-wrap gap-2">
              {next && <Button className={cx(PRIMARY, "flex-1")} disabled={moving.pending} onClick={() => void go(next)}>{t("cases.advance", { stage: stageName(next) })}</Button>}
              <Button onClick={showCaseFiles} title={t("filesPanel.openCase")}><FilesIcon aria-hidden className="size-4" /> {t("cases.files")}</Button>
              <Menu>
                <MenuTrigger aria-label={t("cases.more")} title={t("cases.more")} className="border-line hover:bg-muted flex size-8 items-center justify-center rounded-md border">
                  <EllipsisIcon aria-hidden className="size-4" />
                </MenuTrigger>
                <MenuContent>
                  <MenuItem onSelect={() => setEditing(true)}><PencilIcon aria-hidden /> {t("cases.edit")}</MenuItem>
                  <MenuItem className="text-danger" onSelect={() => setRemoving(true)}><Trash2Icon aria-hidden /> {t("cases.delete")}</MenuItem>
                </MenuContent>
              </Menu>
            </div>
          </section>
          <section aria-label={t("cases.steps")} className={BLOCK}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">{shown.name}</h2>
              {shown.id !== item.stage && <Button disabled={moving.pending} onClick={() => void go(shown.id)}>{t("cases.moveHere")}</Button>}
            </div>
            {shown.description && <p className="text-muted-fg text-xs">{shown.description}</p>}
            {shown.steps.length === 0 ? <p className="text-muted-fg text-sm">{t("cases.noSteps")}</p> : (
              <ul className="flex flex-col gap-1">
                {shown.steps.map((step) => (
                  <li key={step.id}>
                    <label className="flex items-start gap-2 py-1 text-sm">
                      <Checkbox checked={step.done} disabled={step.by_file !== null || check.isPending}
                        onCheckedChange={(done) => check.mutate({ id: item.id, stage: shown.id, step: step.id, done: done === true }, { onError: fail })}>
                        <CheckboxIndicator><CheckIcon aria-hidden /></CheckboxIndicator>
                      </Checkbox>
                      <span className="min-w-0">
                        <span className={cx(step.done && "text-muted-fg")}>{step.title}</span>
                        {step.by_file && <span className="text-muted-fg block text-xs break-all">{t("cases.byFile", { file: step.by_file })}</span>}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <CaseComments item={item} className={BLOCK} />
          <Waiting key={`${item.waiting?.who}${item.waiting?.note}`} item={item} onError={fail} />
          <section aria-label={t("cases.links")} className={BLOCK}>
            <h2 className="text-sm font-semibold">{t("cases.links")}{kind && <span className="text-muted-fg font-normal"> · {kind}</span>}</h2>
            {item.links.length === 0 ? <p className="text-muted-fg text-sm">{t("cases.noLinks")}</p>
              : <p className="flex flex-wrap gap-3 text-sm">{item.links.map((link) => <ExternalNumber key={`${link.provider}${link.id}`} provider={link.provider ?? ""} id={link.id} url={link.url} label={`#${link.id}`} />)}</p>}
          </section>
          <Memory item={item} on={settings.memory} onError={fail} />
          <section aria-label={t("cases.history")} className={BLOCK}>
            <h2 className="text-sm font-semibold">{t("cases.history")}</h2>
            <ol className="flex flex-col gap-1 text-sm">
              {[...item.moves].reverse().map((move, i) => (
                <li key={`${move.at}${i}`} className="flex flex-wrap justify-between gap-2">
                  <span>{move.from ? `${stageName(move.from)} → ${stageName(move.to)}` : t("cases.entered", { stage: stageName(move.to) })}</span>
                  <time dateTime={move.at} className="text-muted-fg text-xs">{dateTimeShort(move.at)}</time>
                </li>
              ))}
            </ol>
          </section>
        </aside>
        )}
      </div>
      {moving.dialog}
      {editing && <EditCaseDialog item={item} settings={settings} onClose={() => setEditing(false)} />}
      <Dialog open={removing} onOpenChange={setRemoving}>
        <DialogBackdrop />
        <DialogContent className="modal-confirm">
          <DialogTitle>{t("cases.delete.title")}</DialogTitle>
          <DialogDescription className="text-muted-fg text-sm">{t("cases.delete.text")}</DialogDescription>
          <div className="flex justify-end gap-2">
            <DialogClose>{t("cases.cancel")}</DialogClose>
            <Button className="text-danger" disabled={remove.isPending} onClick={() => remove.mutate(item.id, {
              onSuccess: () => void navigate({ to: "/board", search: { view: "cases" } }),
              onError: fail,
            })}>{t("cases.delete")}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
    </CaseFilesSplit>
  );
}

/** As etapas numa linha: o número do chamado, um segmento por etapa e a atual. Abre e fecha o painel do chamado. */
function StageBar({ item, current, open, onToggle }: { item: CaseView; current: number; open: boolean; onToggle: () => void }) {
  const { t } = useTranslation();
  const stage = item.stages[Math.min(current, item.stages.length - 1)];
  const done = stage?.steps.filter((s) => s.done).length ?? 0;
  const label = item.stage === DONE ? t("cases.panel.finished") : `${stage?.name ?? ""} · ${done}/${stage?.steps.length ?? 0}`;
  return (
    <button type="button" aria-expanded={open} aria-controls="case-panel" onClick={onToggle}
      aria-label={t("cases.panel.toggle", { title: item.title, stage: label, n: Math.min(current + 1, item.stages.length), total: item.stages.length })}
      className={cx("border-line hover:bg-muted ms-auto flex h-8 min-w-0 items-center gap-2 rounded-md border px-2.5 text-sm", open && "bg-muted")}>
      <span className="max-w-48 truncate font-semibold">{item.title}</span>
      <span aria-hidden className="flex shrink-0 gap-0.5">
        {item.stages.map((s, i) => (
          <span key={s.id} className={cx("h-1.5 w-4 rounded-pill", i < current ? "bg-completed" : i === current ? "bg-running" : "bg-line")} />
        ))}
      </span>
      <span className="text-muted-fg truncate">{label}</span>
      <ChevronDownIcon aria-hidden className={cx("text-muted-fg size-4 shrink-0 transition-transform", open && "rotate-180")} />
    </button>
  );
}

function Waiting({ item, onError }: { item: CaseView; onError: (e: unknown) => void }) {
  const { t } = useTranslation();
  const edit = useEditCase();
  const [note, setNote] = useState(item.waiting?.note ?? "");
  const save = (waiting: CaseWaiting | null) =>
    edit.mutate({ id: item.id, edit: editOf(item, { waiting }) }, { onError });
  return (
    <section aria-label={t("cases.waiting.label")} className={BLOCK}>
      <h2 className="text-sm font-semibold">{t("cases.waiting.label")}</h2>
      <Choice label={t("cases.waiting.label")} value={item.waiting?.who ?? "none"}
        options={(["none", "you", "others"] as const).map((value) => ({ value, label: t(`cases.waiting.${value}`) }))}
        onChange={(who) => save(who === "none" ? null : { who: who as CaseWaiting["who"], note, since: null })} />
      {item.waiting && (
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); save({ ...item.waiting!, note }); }}>
          <Input className="min-w-0 flex-1" aria-label={t("cases.waiting.note")} placeholder={t("cases.waiting.note")} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
          <Button type="submit" disabled={edit.isPending || note === item.waiting.note}>{t("cases.save")}</Button>
        </form>
      )}
    </section>
  );
}

/** A página do chamado no ai-memory. Ela se grava sozinha; a falha aparece aqui, porque não para o trabalho. */
function Memory({ item, on, onError }: { item: CaseView; on: boolean; onError: (e: unknown) => void }) {
  const { t } = useTranslation();
  const remember = useRememberCase();
  return (
    <section aria-label={t("cases.memory")} className={BLOCK}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{t("cases.memory")}</h2>
        {on && <Button className="h-auto px-2 py-0.5 text-xs" disabled={remember.isPending} onClick={() => remember.mutate(item.id, { onError })}>{t("cases.memory.save")}</Button>}
      </div>
      {!on ? <p className="text-muted-fg text-sm">{t("cases.memory.off")}</p>
        : !item.memory ? <p className="text-muted-fg text-sm">{t("cases.memory.never")}</p>
        : item.memory.error ? <p role="alert" className="text-failed text-sm break-words">{t("cases.memory.failed", { error: item.memory.error })}</p>
        : <p className="text-muted-fg text-sm">{t("cases.memory.saved", { time: dateTimeShort(item.memory.at) })}</p>}
    </section>
  );
}

/** Os arquivos da pasta do chamado, com os da etapa escolhida primeiro. */
