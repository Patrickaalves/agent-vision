import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { paceAnimations, paceOf, TICK_MS } from "@/lib/paced-animations";

// O jsdom não anima: estas têm só o que o módulo usa.
function fake(animationName: string, { iterations = Number.POSITIVE_INFINITY, duration = 2000, easings = ["linear"], playState = "running" } = {}) {
  const frames = [...easings, "linear"].map((easing, i) => ({ easing, computedOffset: i / easings.length }));
  const timing = { iterations, duration };
  const animation = {
    animationName, playState, currentTime: 0 as number, timing,
    effect: { getTiming: () => timing, getComputedTiming: () => ({ endTime: duration * iterations }), getKeyframes: () => frames },
    pause: vi.fn(() => { animation.playState = "paused"; }),
    play: vi.fn(() => { animation.playState = "running"; }),
    cancel: vi.fn(() => { animation.playState = "idle"; }),
  };
  return animation;
}
type Fake = ReturnType<typeof fake>;
const asAnimation = (animation: Fake) => animation as unknown as Animation;

let page: Fake[] = [];
let search: ReturnType<typeof vi.fn>;
let stop: () => void;

function start(...animations: Fake[]) {
  page.push(...animations);
  for (const { animationName } of animations) {
    document.dispatchEvent(Object.assign(new Event("animationstart"), { animationName }));
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
  page = [];
  search = vi.fn(() => page.filter((a) => a.playState !== "idle"));
  Object.defineProperty(document, "getAnimations", { configurable: true, value: search });
  stop = paceAnimations();
});
afterEach(() => {
  stop();
  Reflect.deleteProperty(document, "getAnimations");
  vi.useRealTimers();
});

it("tira o ritmo dos degraus de cada trecho, e anda a 20 por segundo nas contínuas", () => {
  expect(paceOf(asAnimation(fake("av-pulse", { easings: ["steps(4)", "steps(4)"] })))).toBe(250);
  expect(paceOf(asAnimation(fake("spin")))).toBe(TICK_MS);
  // Mais degraus que o relógio não o aceleram.
  expect(paceOf(asAnimation(fake("av-sheet", { duration: 100, easings: ["steps(10)"] })))).toBe(TICK_MS);
});

it("deixa com o navegador as que têm fim e a que atravessa a tela", () => {
  expect(paceOf(asAnimation(fake("av-enter", { iterations: 1 })))).toBeNull();
  expect(paceOf(asAnimation(fake("av-world-flight")))).toBeNull();
});

it("para a infinita e só mexe nela quando o degrau muda", () => {
  const pulse = fake("av-pulse", { easings: ["steps(4)", "steps(4)"] });
  const set = vi.fn();
  let time = 0;
  Object.defineProperty(pulse, "currentTime", { get: () => time, set: (value: number) => { time = value; set(value); } });
  start(pulse);
  vi.advanceTimersByTime(1000);
  expect(pulse.pause).toHaveBeenCalledOnce();
  // 20 passos do relógio, mas quatro degraus por segundo (e o primeiro acerto).
  expect(set.mock.calls.length).toBeLessThanOrEqual(5);
  expect(set.mock.calls.length).toBeGreaterThanOrEqual(4);
});

it("devolve ao navegador a que passou a ter fim", () => {
  const pulse = fake("av-pulse");
  start(pulse);
  vi.advanceTimersByTime(100);
  pulse.timing.iterations = 1;
  vi.advanceTimersByTime(100);
  expect(pulse.play).toHaveBeenCalledOnce();
});

it("leva a palavra até o fim e a solta, para o texto nunca ficar invisível", () => {
  const word = fake("sd-fadeIn", { iterations: 1, duration: 200, playState: "paused" });
  start(word);
  vi.advanceTimersByTime(150);
  expect(word.currentTime).toBeGreaterThan(0);
  expect(word.cancel).not.toHaveBeenCalled();
  vi.advanceTimersByTime(200);
  expect(word.cancel).toHaveBeenCalledOnce();
});

it("acha a palavra que nasceu com atraso, que não avisa", () => {
  const first = fake("sd-fadeIn", { iterations: 1, duration: 200, playState: "paused" });
  start(first);
  vi.advanceTimersByTime(400);
  const late = fake("sd-fadeIn", { iterations: 1, duration: 300, playState: "paused" });
  page.push(late);
  vi.advanceTimersByTime(600);
  expect(late.cancel).toHaveBeenCalledOnce();
});

it("não procura de novo por um nome que tem fim, e o relógio para quando não há o que conduzir", () => {
  start(fake("av-enter", { iterations: 1 }));
  vi.advanceTimersByTime(200);
  expect(search).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  start(fake("av-enter", { iterations: 1 }));
  expect(vi.getTimerCount()).toBe(0);
});

it("o pulso de \"rodando\" não anima a opacidade: cada bolinha ganharia uma camada na placa de vídeo", () => {
  const css = readFileSync("src/index.css", "utf8");
  const frames = /@keyframes av-pulse \{([\s\S]*?)\n\}/.exec(css)![1]!;
  expect(frames).toContain("--av-pulse-level: 0.5");
  expect(frames).not.toMatch(/(^|[\s{;])opacity:/);
  expect(css).toContain("@utility animate-pulse { opacity: var(--av-pulse-level); }");
});
