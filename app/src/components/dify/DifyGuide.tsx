// «Ligar ao Dify» passo a passo: o que é o Dify e como ele se liga ao agent-vision, os passos para subir o Dify na
// máquina (1 a 3, com os comandos para copiar) e o passo 4, que é o formulário da ligação (`children`). O passo 5 diz
// o que fazer depois de ligar. Os endereços de fora vão como texto para copiar: o app não abre página de fora daqui.
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CopyButton } from "@/components/CopyButton";

const STEPS = [
  { id: "docker", command: "docker compose version" },
  { id: "compose", command: "docs.dify.ai/en/self-host/quick-start/docker-compose" },
  { id: "account", command: "http://localhost" },
] as const;

/** Um comando ou endereço para copiar, com o que ele faz. */
export function CopyLine({ text, label, hint }: { text: string; label: string; hint?: string }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <code className="bg-muted rounded px-2 py-1 font-mono break-all">{text}</code>
      <CopyButton text={text} label={label} />
      {hint && <span className="text-muted-fg">{hint}</span>}
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span aria-hidden className="bg-muted text-muted-fg flex size-6 shrink-0 items-center justify-center rounded-pill text-xs font-semibold tabular-nums">
        {n}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <h3 className="text-sm font-semibold">{title}</h3>
        {children}
      </div>
    </li>
  );
}

export function DifyGuide({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-4">
      <section aria-labelledby="dify-what" className="border-line flex flex-col gap-2 rounded-lg border p-4">
        <h2 id="dify-what" className="text-sm font-semibold">{t("dify.guide.whatTitle")}</h2>
        <div className="grid gap-3 md:grid-cols-3">
          {(["what", "benefits", "together"] as const).map((part) => (
            <div key={part} className="flex flex-col gap-0.5">
              <h3 className="text-xs font-semibold">{t(`dify.guide.${part}.title`)}</h3>
              <p className="text-muted-fg text-xs">{t(`dify.guide.${part}.text`)}</p>
            </div>
          ))}
        </div>
      </section>
      <section aria-labelledby="dify-steps" className="flex flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 id="dify-steps" className="text-sm font-semibold">{t("dify.guide.stepsTitle")}</h2>
          <p className="text-muted-fg text-sm">{t("dify.guide.stepsText")}</p>
        </div>
        <ol className="flex flex-col gap-4">
          {STEPS.map((step, i) => (
            <Step key={step.id} n={i + 1} title={t(`dify.guide.step.${step.id}.title`)}>
              <p className="text-muted-fg text-xs">{t(`dify.guide.step.${step.id}.text`)}</p>
              <CopyLine text={step.command} label={t(`dify.guide.step.${step.id}.copy`)} hint={t(`dify.guide.step.${step.id}.hint`)} />
            </Step>
          ))}
          <Step n={4} title={t("dify.guide.step.connect.title")}>
            <p className="text-muted-fg text-xs">{t("dify.guide.step.connect.text")}</p>
            {children}
          </Step>
          <Step n={5} title={t("dify.guide.step.next.title")}>
            <ul className="text-muted-fg list-disc ps-4 text-xs">
              <li>{t("dify.guide.step.next.apps")}</li>
              <li>{t("dify.guide.step.next.workflow")}</li>
              <li>{t("dify.guide.step.next.triggers")}</li>
            </ul>
          </Step>
        </ol>
      </section>
    </div>
  );
}
