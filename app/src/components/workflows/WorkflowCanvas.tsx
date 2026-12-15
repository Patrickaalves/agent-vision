import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Background, Controls, Handle, MarkerType, Position, ReactFlow, type Edge, type Node, type NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { BlocksIcon, BotIcon, CircleAlertIcon, CombineIcon, GlobeIcon, type LucideIcon, SquareTerminalIcon, UserCheckIcon, WorkflowIcon } from "lucide-react";
import { cx } from "@/lib/cx";
import { stepEdges, stepLevels, type StepType, type WorkflowStepDoc } from "@/lib/workflow-yaml";

const NODE_WIDTH = 208;
const NODE_HEIGHT = 64;
const GAP_X = 40;
const GAP_Y = 56;

type StepNodeData = {
  step: WorkflowStepDoc;
  problems: number;
  selected: boolean;
  onSelect: (index: number) => void;
};
type StepNode = Node<StepNodeData, "step">;

const ICONS: Record<StepType, LucideIcon> = {
  agent: BotIcon,
  confirm: UserCheckIcon,
  reduce: CombineIcon,
  http: GlobeIcon,
  command: SquareTerminalIcon,
  dify: BlocksIcon,
  unknown: WorkflowIcon,
};

/** O resumo do passo abaixo do nome: o agent e o modelo, a operação, o método e o host, o programa ou o app. */
function detailOf(step: WorkflowStepDoc): string | undefined {
  const field = (key: string) => step.fields[key]?.text;
  switch (step.type) {
    case "agent":
      return [field("agent") ?? field("preset"), field("model")].filter(Boolean).join(" · ");
    case "reduce":
      return field("op");
    case "http": {
      const host = /^https?:\/\/([^/:?#{}\s]+)/i.exec(field("url") ?? "")?.[1];
      return [field("method") ?? "GET", host].filter(Boolean).join(" ");
    }
    case "command":
      return step.fields.run?.list?.[0];
    case "dify":
      return field("app");
    default:
      return undefined;
  }
}

/** Um passo no canvas: o nome, o tipo e o agent (ou a operação), com os problemas que a validação achou nele. */
function StepCard({ data }: NodeProps<StepNode>) {
  const { t } = useTranslation();
  const { step, problems, selected, onSelect } = data;
  const Icon = ICONS[step.type];
  const label = step.name || step.id || t("workflows.editor.unnamedStep", { n: step.index + 1 });
  const detail = detailOf(step);
  return (
    <>
      <Handle type="target" position={Position.Top} isConnectable={false} />
      <button type="button" aria-pressed={selected} aria-label={t("workflows.editor.stepLabel", { name: label })}
        onClick={() => onSelect(step.index)}
        className={cx(
          "bg-bg flex h-full w-full flex-col justify-center gap-0.5 rounded-lg border px-3 text-left text-sm",
          selected ? "border-primary ring-primary ring-1" : "border-line hover:border-muted-fg",
        )}>
        <span className="flex min-w-0 items-center gap-1.5 font-medium">
          <Icon aria-hidden className="text-muted-fg size-4 shrink-0" />
          <span className="truncate">{label}</span>
          {problems > 0 && (
            <span className="text-failed ml-auto flex shrink-0 items-center gap-0.5 text-xs" title={t("workflows.editor.problems", { count: problems })}>
              <CircleAlertIcon aria-hidden className="size-3.5" /> {problems}
            </span>
          )}
        </span>
        <span className="text-muted-fg truncate text-xs">
          {t(`workflows.editor.type.${step.type}`)}{detail ? ` · ${detail}` : ""}
        </span>
      </button>
      <Handle type="source" position={Position.Bottom} isConnectable={false} />
    </>
  );
}

const NODE_TYPES = { step: StepCard };

/**
 * O desenho dos passos, gerado do YAML a cada mudança: um nó por passo, em níveis pela dependência, e as arestas do
 * `needs` (tracejadas quando vêm da ordem implícita, sem `needs`). Nada aqui guarda posição: mudar o desenho é mudar o
 * YAML.
 */
export function WorkflowCanvas({ steps, problems, selected, onSelect }: {
  steps: readonly WorkflowStepDoc[];
  /** Problemas por índice de passo. */
  problems: ReadonlyMap<number, number>;
  selected: number | null;
  onSelect: (index: number) => void;
}) {
  const { t } = useTranslation();
  const { nodes, edges } = useMemo(() => {
    const links = stepEdges(steps);
    const levels = stepLevels(steps.length, links);
    const perLevel = new Map<number, number[]>();
    for (const [i, level] of levels.entries()) perLevel.set(level, [...(perLevel.get(level) ?? []), i]);
    const nodes: StepNode[] = steps.map((step, i) => {
      const row = perLevel.get(levels[i]!)!;
      const slot = row.indexOf(i) - (row.length - 1) / 2;
      return {
        id: `s${i}`,
        type: "step",
        position: { x: slot * (NODE_WIDTH + GAP_X), y: levels[i]! * (NODE_HEIGHT + GAP_Y) },
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
        draggable: false,
        connectable: false,
        selectable: false,
        data: { step, problems: problems.get(i) ?? 0, selected: selected === i, onSelect },
      };
    });
    const edges: Edge[] = links.map((link) => ({
      id: `e${link.source}-${link.target}`,
      source: `s${link.source}`,
      target: `s${link.target}`,
      markerEnd: { type: MarkerType.ArrowClosed },
      style: link.implicit ? { strokeDasharray: "4 4" } : undefined,
      focusable: false,
    }));
    return { nodes, edges };
  }, [steps, problems, selected, onSelect]);

  const aria = useMemo(() => ({
    "controls.ariaLabel": t("workflows.editor.a11y.controls"),
    "controls.zoomIn.ariaLabel": t("workflows.editor.a11y.zoomIn"),
    "controls.zoomOut.ariaLabel": t("workflows.editor.a11y.zoomOut"),
    "controls.fitView.ariaLabel": t("workflows.editor.a11y.fitView"),
  }), [t]);

  return (
    <div role="region" aria-label={t("workflows.editor.canvas")}
      className={cx(
        "border-line h-full min-h-72 overflow-hidden rounded-lg border",
        "[--xy-background-color:var(--ui-muted)] [--xy-background-pattern-color:var(--ui-border)]",
        "[--xy-edge-stroke:var(--ui-muted-foreground)] [--xy-edge-stroke-selected:var(--ui-primary)]",
        "[--xy-handle-background-color:var(--ui-muted-foreground)] [--xy-handle-border-color:var(--ui-background)]",
        "[--xy-controls-button-background-color:var(--ui-background)] [--xy-controls-button-color:var(--ui-foreground)]",
        "[--xy-controls-button-background-color-hover:var(--ui-muted)] [--xy-controls-button-border-color:var(--ui-border)]",
      )}>
      {steps.length === 0 ? (
        <p className="text-muted-fg p-4 text-sm">{t("workflows.editor.noSteps")}</p>
      ) : (
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={NODE_TYPES} fitView minZoom={0.3} maxZoom={1.5}
          onNodeClick={(_, node) => onSelect(node.data.step.index)}
          nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} nodesFocusable={false} edgesFocusable={false}
          deleteKeyCode={null} selectionKeyCode={null} multiSelectionKeyCode={null}
          ariaLabelConfig={aria} proOptions={{ hideAttribution: true }}>
          <Background />
          <Controls showInteractive={false} />
        </ReactFlow>
      )}
    </div>
  );
}
