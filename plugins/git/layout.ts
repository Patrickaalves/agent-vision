/** As trilhas do grafo, pela regra do VS Code: cada pai ganha uma trilha, e as que esperam o mesmo commit se juntam nele. */

export interface Commit {
  id: string;
  parents: string[];
  summary: string;
  author: string;
  time: string;
  refs?: { name: string; kind: "branch" | "remote" | "tag" }[];
}
/** As pontas que têm cor própria. */
export interface Tips {
  head: string | null;
  branch: string | null;
  upstream: string | null;
  base: string | null;
}
/**
 * Um traço de uma linha: da coluna `from` à `to`, na cor `color`. `part`: `top` chega ao commit por cima, `bottom` sai dele por baixo e
 * `through` passa ao lado.
 */
export type Line = [from: number, to: number, part: "top" | "bottom" | "through", color: number];
export interface Row {
  column: number;
  color: number;
  kind: "head" | "merge" | "commit";
  lines: Line[];
  /** As cores das trilhas que seguem para a linha de baixo, da esquerda para a direita. */
  below: number[];
}

/** Cores 0 a 2: a branch atual, a remota dela e a principal. Da 3 em diante, as outras, em rodízio. */
export const FIRST_LANE_COLOR = 3;
export const LANE_COLORS = 5;

export function layout(commits: Commit[], tips: Tips): Row[] {
  let used = 0;
  const next = () => FIRST_LANE_COLOR + (used++ % LANE_COLORS);
  const byId = new Map(commits.map((commit) => [commit.id, commit]));
  const own = (id: string): number | undefined => {
    if (id === tips.head) return 0;
    const refs = byId.get(id)?.refs ?? [];
    const has = (kind: string, name: string | null) => name !== null && refs.some((ref) => ref.kind === kind && ref.name === name);
    return has("branch", tips.branch) ? 0 : has("remote", tips.upstream) ? 1 : has("remote", tips.base) ? 2 : undefined;
  };

  let lanes: { id: string; color: number }[] = [];
  return commits.map((commit) => {
    const at = lanes.findIndex((lane) => lane.id === commit.id);
    const column = at < 0 ? lanes.length : at;
    const color = own(commit.id) ?? (at < 0 ? next() : lanes[at]!.color);
    const lines: Line[] = [];
    const below: typeof lanes = [];
    const [first, ...others] = commit.parents;
    let placed = false;
    lanes.forEach((lane, i) => {
      if (lane.id !== commit.id) {
        lines.push([i, below.length, "through", lane.color]);
        below.push(lane);
        return;
      }
      lines.push([i, column, "top", lane.color]);
      if (first !== undefined && !placed) {
        placed = true;
        below.push({ id: first, color });
      }
    });
    if (first !== undefined) {
      if (!placed) below.push({ id: first, color });
      lines.push([column, column, "bottom", color]);
    }
    for (const parent of others) {
      const lane = { id: parent, color: own(parent) ?? next() };
      lines.push([column, below.length, "bottom", lane.color]);
      below.push(lane);
    }
    lanes = below;
    return { column, color, kind: commit.id === tips.head ? "head" : others.length ? "merge" : "commit", lines, below: below.map((lane) => lane.color) };
  });
}
