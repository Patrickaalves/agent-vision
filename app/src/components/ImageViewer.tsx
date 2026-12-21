// Uma imagem para olhar de perto (a aba de um arquivo do chamado): ajustada à área por padrão, em 100% com rolagem,
// zoom pelos botões, por Ctrl+roda ou por +/−, e em tela cheia ao clicar.
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { Maximize2Icon, MinusIcon, PlusIcon, XIcon } from "lucide-react";
import { cx } from "@/lib/cx";

/** `fit` cabe na área sem passar do tamanho real; um número é a escala (1 = 100%). */
export type ImageZoom = "fit" | number;

const MIN = 0.1;
const MAX = 8;
const STEP = 1.25;
const small = "h-auto px-2 py-1 text-xs";

/** O próximo zoom a partir do atual; do ajustado, parte da escala em que a imagem aparece. */
export function stepZoom(zoom: ImageZoom, fitScale: number, direction: 1 | -1): number {
  const from = zoom === "fit" ? fitScale : zoom;
  const next = direction > 0 ? from * STEP : from / STEP;
  return Math.min(MAX, Math.max(MIN, Math.round(next * 100) / 100));
}

export function ImageViewer({ url, alt, className }: { url: string; alt: string; className?: string }) {
  const { t } = useTranslation();
  const [full, setFull] = useState(false);
  return (
    <>
      <ImageStage url={url} alt={alt} className={className} onFullscreen={() => setFull(true)} />
      <Dialog open={full} onOpenChange={setFull}>
        <DialogBackdrop />
        <DialogContent className="h-[calc(100dvh-1rem)] max-h-none w-[calc(100vw-1rem)] gap-2 p-3">
          <div className="flex min-w-0 items-center gap-2">
            <DialogTitle className="min-w-0 flex-1 truncate font-mono text-sm font-medium">{alt}</DialogTitle>
            <DialogClose aria-label={t("imageViewer.close")} title={t("imageViewer.close")} className="h-auto px-1.5 py-1">
              <XIcon aria-hidden className="size-4" />
            </DialogClose>
          </div>
          <ImageStage url={url} alt={alt} className="min-h-0 flex-1" />
        </DialogContent>
      </Dialog>
    </>
  );
}

function ImageStage({ url, alt, className, onFullscreen }: {
  url: string;
  alt: string;
  className?: string;
  /** Sem ele (já em tela cheia), clicar na imagem não faz nada. */
  onFullscreen?: () => void;
}) {
  const { t } = useTranslation();
  const [zoom, setZoom] = useState<ImageZoom>("fit");
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const fitScale = useCallback(() => {
    const box = area.current;
    if (!box || !natural) return 1;
    return Math.min(1, box.clientWidth / natural.width, box.clientHeight / natural.height);
  }, [natural]);
  const step = useCallback((direction: 1 | -1) => setZoom((z) => stepZoom(z, fitScale(), direction)), [fitScale]);

  // Ctrl+roda dá zoom; o React registra a roda como passiva, então o preventDefault precisa do ouvinte direto.
  useEffect(() => {
    const box = area.current;
    if (!box) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      step(event.deltaY < 0 ? 1 : -1);
    };
    box.addEventListener("wheel", onWheel, { passive: false });
    return () => box.removeEventListener("wheel", onWheel);
  }, [step]);

  const percent = Math.round((zoom === "fit" ? fitScale() : zoom) * 100);
  const fit = zoom === "fit";
  return (
    <div className={cx("flex min-h-0 min-w-0 flex-col gap-2", className)}>
      <div role="toolbar" aria-label={t("imageViewer.tools")} className="flex shrink-0 flex-wrap items-center gap-1">
        <Button className={small} aria-pressed={fit} onClick={() => setZoom("fit")}>{t("imageViewer.fit")}</Button>
        <Button className={small} aria-pressed={zoom === 1} onClick={() => setZoom(1)}>100%</Button>
        <Button className={small} aria-label={t("imageViewer.zoomOut")} title={t("imageViewer.zoomOut")} onClick={() => step(-1)}>
          <MinusIcon aria-hidden className="size-3.5" />
        </Button>
        <span aria-live="polite" className="text-muted-fg w-12 text-center font-mono text-xs tabular-nums">{natural ? `${percent}%` : ""}</span>
        <Button className={small} aria-label={t("imageViewer.zoomIn")} title={t("imageViewer.zoomIn")} onClick={() => step(1)}>
          <PlusIcon aria-hidden className="size-3.5" />
        </Button>
        {natural && <span className="text-muted-fg ms-1 font-mono text-xs">{natural.width}×{natural.height}</span>}
        {onFullscreen && (
          <Button className={cx(small, "ms-auto")} onClick={onFullscreen}>
            <Maximize2Icon aria-hidden className="size-3.5" /> {t("imageViewer.fullscreen")}
          </Button>
        )}
      </div>
      <div
        ref={area}
        tabIndex={0}
        aria-label={t("imageViewer.area", { name: alt })}
        onKeyDown={(event) => {
          if (event.ctrlKey || event.metaKey || event.altKey) return;
          if (event.key === "+" || event.key === "=") { event.preventDefault(); step(1); }
          else if (event.key === "-") { event.preventDefault(); step(-1); }
          else if (event.key === "0") { event.preventDefault(); setZoom("fit"); }
        }}
        className={cx(
          "bg-muted/60 min-h-0 flex-1 rounded-md",
          fit ? "flex items-center justify-center overflow-hidden p-2" : "overflow-auto",
        )}
      >
        <img
          src={url}
          alt={alt}
          draggable={false}
          onLoad={(event) => setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
          onClick={onFullscreen}
          title={onFullscreen ? t("imageViewer.fullscreen") : undefined}
          style={!fit && natural ? { width: natural.width * zoom, height: natural.height * zoom } : undefined}
          className={cx(
            "block shadow-sm",
            fit ? "max-h-full max-w-full object-contain" : "m-auto max-w-none",
            onFullscreen && "cursor-zoom-in",
          )}
        />
      </div>
    </div>
  );
}
