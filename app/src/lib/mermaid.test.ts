import { afterEach, expect, test, vi } from "vitest";
import { scrollPage } from "./mermaid";

afterEach(() => { document.removeEventListener("wheel", scrollPage, { capture: true }); document.body.innerHTML = ""; });

test("a rodinha sozinha sobre um diagrama rola a página; com Ctrl ou na tela cheia chega ao zoom dele", () => {
  document.body.innerHTML = '<div data-streamdown="mermaid-block"><p id="a"></p></div><div data-streamdown="mermaid-fullscreen"><p id="b"></p></div>';
  document.addEventListener("wheel", scrollPage, { capture: true });
  const zoom = vi.fn();
  const roll = (id: string, init: WheelEventInit = {}) => {
    zoom.mockClear();
    const el = document.getElementById(id)!;
    el.onwheel = zoom;
    const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 100, ...init });
    el.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    return zoom.mock.calls.length;
  };
  expect(roll("a")).toBe(0);
  expect(roll("a", { ctrlKey: true })).toBe(1);
  expect(roll("b")).toBe(1);
});

test("quem está em volta do diagrama recebe a rodinha, para a conversa soltar o fim", () => {
  document.body.innerHTML = '<main><div><div data-streamdown="mermaid-block"><p id="a"></p></div></div></main>';
  document.addEventListener("wheel", scrollPage, { capture: true });
  const around = vi.fn();
  document.querySelector("main")!.addEventListener("wheel", around);
  document.getElementById("a")!.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -40 }));
  expect(around).toHaveBeenCalledOnce();
  expect(around.mock.calls[0]![0].deltaY).toBe(-40);
});
