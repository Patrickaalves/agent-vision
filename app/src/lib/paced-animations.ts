/**
 * Animações em ritmo próprio, e não no do monitor.
 *
 * Enquanto uma animação do CSS está ligada, o Chromium acorda a página a cada quadro, mesmo com `steps()` e mesmo que nada mude na
 * tela: num monitor de 180 Hz são 180 vezes por segundo, e **basta uma**. Aqui elas ficam em pausa, que não custa nada, e um relógio só
 * as leva de um degrau ao outro. Medições em `docs/contribuir/consumo-de-recursos.md`.
 *
 * - **As infinitas**, também as das bibliotecas: quem escreve o CSS não precisa fazer nada. As de degraus mudam nos mesmos intervalos de
 *   antes, todas juntas; as contínuas andam a 20 quadros por segundo.
 * - **As palavras da resposta ao vivo** (`sd-*`, do Streamdown), que com o agent escrevendo começam uma atrás da outra. Elas já nascem em
 *   pausa (`data-av-paced`, em `index.css`): sem este módulo, o navegador as anima como sempre.
 *
 * As outras com fim (abrir um menu, trocar de tela) são curtas e seguem por conta do navegador.
 */

/** O passo do relógio, e o das animações contínuas. */
export const TICK_MS = 50;
/** Por quanto tempo procurar palavras depois da última: a seguinte pode nascer com atraso, e só avisa quando ele passa. */
const WORDS_GRACE_MS = 1000;

/** As que atravessam a tela: a 20 quadros por segundo o salto aparece, e elas só existem enquanto algo anda. */
const SMOOTH = new Set(["av-world-flight"]);
const STEPS = /^steps\((\d+)/;

const nameOf = (animation: Animation) => (animation as CSSAnimation).animationName ?? "";
const isWord = (animation: Animation) => animation.playState === "paused" && nameOf(animation).startsWith("sd-");
/** Encurtada pelo "menos movimento" (`index.css`): o nome pode voltar a ser infinito quando a opção sair. */
const isReduced = (animation: Animation) => Number(animation.effect?.getTiming().duration) < 1;

/** De quanto em quanto tempo esta animação infinita muda na tela; `null` se ela deve seguir por conta do navegador. */
export function paceOf(animation: Animation): number | null {
  const effect = animation.effect as KeyframeEffect | null;
  if (!effect || SMOOTH.has(nameOf(animation))) return null;
  const { iterations, duration } = effect.getTiming();
  if (iterations !== Number.POSITIVE_INFINITY || typeof duration !== "number" || duration <= 0) return null;
  // No CSS, a curva vale de um quadro-chave ao outro: cada trecho tem os próprios degraus.
  let pace = Number.POSITIVE_INFINITY;
  const frames = effect.getKeyframes();
  for (let i = 0; i + 1 < frames.length; i++) {
    const steps = STEPS.exec(frames[i]!.easing);
    if (!steps) return TICK_MS;
    pace = Math.min(pace, ((frames[i + 1]!.computedOffset - frames[i]!.computedOffset) * duration) / Number(steps[1]));
  }
  return Number.isFinite(pace) ? Math.max(TICK_MS, pace) : TICK_MS;
}

/** Liga o ritmo próprio no documento. Devolve como desligar. */
export function paceAnimations(root: Document = document): () => void {
  const endless = new Map<Animation, { pace: number; step: number }>();
  const words = new Map<Animation, { start: number; end: number }>();
  // As que o navegador conduz: procurar a cada uma que começa custaria mais do que se poupa aqui.
  const finite = new Set<string>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let fresh = false;
  let wordsUntil = 0;

  /** Uma busca só por passo, para todas as que começaram desde o anterior. */
  const collect = (now: number) => {
    fresh = false;
    for (const animation of root.getAnimations()) {
      if (endless.has(animation) || words.has(animation)) continue;
      if (isWord(animation)) {
        words.set(animation, { start: now, end: Number(animation.effect?.getComputedTiming().endTime ?? 0) });
        continue;
      }
      const pace = paceOf(animation);
      if (pace !== null) {
        animation.pause();
        endless.set(animation, { pace, step: -1 });
      } else if (nameOf(animation) && !isReduced(animation)) finite.add(nameOf(animation));
    }
    if (words.size) wordsUntil = now + WORDS_GRACE_MS;
  };

  const tick = () => {
    if (root.hidden) return;
    const now = performance.now();
    if (fresh || now < wordsUntil) collect(now);
    // Ler o estado de uma animação faz o navegador acertar os estilos pendentes: primeiro todas as leituras, depois as mudanças.
    const changes: (() => void)[] = [];
    for (const [animation, state] of endless) {
      const step = Math.floor(now / state.pace);
      if (step === state.step) continue;
      state.step = step;
      // `idle`: o elemento saiu da página ou perdeu a animação.
      if (animation.playState !== "paused") endless.delete(animation);
      // Passou a ter fim (menos movimento, ligado com ela na tela): volta a ser do navegador.
      else if (animation.effect?.getTiming().iterations !== Number.POSITIVE_INFINITY) {
        endless.delete(animation);
        changes.push(() => animation.play());
      }
      // O meio do degrau: na borda, um arredondamento mostraria o anterior.
      else changes.push(() => { animation.currentTime = (step + 0.5) * state.pace; });
    }
    for (const [animation, { start, end }] of words) {
      if (animation.playState === "paused" && now - start < end) {
        changes.push(() => { animation.currentTime = now - start; });
        continue;
      }
      // Já apareceu: sem a animação, a palavra é texto comum.
      words.delete(animation);
      changes.push(() => animation.cancel());
    }
    for (const change of changes) change();
    if (!endless.size && !words.size && now >= wordsUntil) {
      clearInterval(timer);
      timer = undefined;
    }
  };

  const started = ({ animationName }: AnimationEvent) => {
    if (finite.has(animationName)) return;
    fresh = true;
    timer ??= setInterval(tick, TICK_MS);
  };

  root.addEventListener("animationstart", started, true);
  root.documentElement.dataset.avPaced = "";
  return () => {
    root.removeEventListener("animationstart", started, true);
    delete root.documentElement.dataset.avPaced;
    clearInterval(timer);
    for (const animation of endless.keys()) if (animation.playState === "paused") animation.play();
    for (const animation of words.keys()) animation.cancel();
  };
}
