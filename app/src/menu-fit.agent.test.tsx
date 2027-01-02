import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import { MenuItem } from "@ui-sdk/react/menu";
import type { Task } from "@/api";
import "@/lib/app-actions";
import { ActionMenu, RowMenu } from "@/components/menus/ActionMenu";
import { taskDefaults } from "@/test/fixtures";

const at = "2027-01-02T12:00:00Z";
const task: Task = {
  ...taskDefaults, id: "t1", agent: "claude_code", prompt: "Conversa", cwd: "/tmp/app", autonomy: "full",
  status: "completed", created_at: at, started_at: at, finished_at: at, exit_code: 0, session_id: null,
  cost_usd: null, summary: null, retry_of: null, turns: 1,
};

// O ui-sdk já limita o conteúdo do menu à altura disponível (`max-height: var(--available-height)`, em
// `@ui-sdk/core/web.css`) e rola por dentro. Uma classe `max-h-*` com valor próprio sobrescreve essa
// regra e passa da borda da janela quando o menu abre perto dela.
afterEach(cleanup);

describe("menus que usam ActionMenu e RowMenu", () => {
  test("ActionMenu não troca a altura disponível do ui-sdk por um teto próprio", async () => {
    render(<ActionMenu target={{ kind: "task", task }}><button>linha</button></ActionMenu>);
    fireEvent.contextMenu(screen.getByRole("button", { name: "linha" }), { clientX: 10, clientY: 10 });
    const menu = await screen.findByRole("menu");
    expect(screen.getAllByRole("menuitem").length).toBeGreaterThan(0);
    expect([...menu.classList].filter((name) => name.startsWith("max-h-") && !name.includes("--available-height"))).toEqual([]);
  });

  test("RowMenu não troca a altura disponível do ui-sdk por um teto próprio", async () => {
    render(<RowMenu items={<MenuItem onSelect={() => {}}>Renomear</MenuItem>}><button>arquivo</button></RowMenu>);
    fireEvent.contextMenu(screen.getByRole("button", { name: "arquivo" }), { clientX: 10, clientY: 10 });
    const menu = await screen.findByRole("menu");
    expect([...menu.classList].filter((name) => name.startsWith("max-h-") && !name.includes("--available-height"))).toEqual([]);
  });
});
