import { expect, test } from "vitest";
import { wheelSideways } from "@/components/TabStrip";

test("a rodinha rola a faixa de abas para o lado só quando ela não cabe, e registrar de novo não dobra o passo", () => {
  const bar = document.createElement("div");
  wheelSideways(bar);
  wheelSideways(bar);
  const roll = (init: WheelEventInit) => {
    const event = new WheelEvent("wheel", { cancelable: true, ...init });
    bar.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(roll({ deltaY: 100 })).toBe(false);
  Object.defineProperty(bar, "scrollWidth", { value: 900 });
  expect(roll({ deltaY: 100 })).toBe(true);
  expect(bar.scrollLeft).toBe(100);
  // O touchpad que já anda para o lado e os atalhos com modificador seguem como estavam.
  expect(roll({ deltaX: 50, deltaY: 10 })).toBe(false);
  expect(roll({ deltaY: 100, ctrlKey: true })).toBe(false);
  expect(bar.scrollLeft).toBe(100);
});
