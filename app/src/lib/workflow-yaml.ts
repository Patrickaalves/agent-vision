// O YAML do workflow é a fonte da verdade do editor visual: o canvas e o inspector são lidos daqui e cada edição do
// inspector reescreve só as linhas do campo, preservando o resto do arquivo (comentários, ordem e recuo).
//
// Não é um leitor de YAML completo: lê o subconjunto que um workflow usa (mapa no topo, `steps` como lista de mapas,
// valores simples, listas `[a, b]` ou `- a`, blocos `|` e `>`). O que ele não entende vira estrutura que só se edita
// no texto. Quem decide se o arquivo vale é sempre a validação do daemon (`POST /api/workflows/validate`).

export type StepType = "agent" | "confirm" | "reduce" | "http" | "command" | "dify" | "unknown";

/** Um campo de um passo, com as linhas que ocupa (a partir de 1, como os diagnósticos). */
export type YamlField = {
  key: string;
  line: number;
  /** A última linha com conteúdo do campo. */
  end: number;
  /** O texto, quando o valor é simples (num bloco `|`, sem a quebra de linha final). */
  text?: string;
  /** Os itens, quando o valor é uma lista de textos. */
  list?: string[];
  /** O estilo do bloco, para regravar igual (`|`, `|-`...). */
  block?: string;
};

export type WorkflowStepDoc = {
  index: number;
  /** A linha do `-` do passo. */
  line: number;
  /** A última linha com conteúdo do passo. */
  end: number;
  /** A coluna (a partir de 0) das chaves do passo. */
  indent: number;
  /** A coluna do `-`. */
  dash: number;
  fields: Record<string, YamlField>;
  id: string;
  name?: string;
  type: StepType;
  /** `needs` escrito como lista; `undefined` quando o passo não tem `needs` (ou não é lista, que o daemon recusa). */
  needs?: string[];
};

export type WorkflowDoc = {
  name?: string;
  title?: string;
  steps: WorkflowStepDoc[];
};

export type StepEdge = { source: number; target: number; implicit: boolean };

const KEY = /^([A-Za-z_][\w-]*)[ \t]*:(?:[ \t]+(.*))?$/;
const STEP_TYPES: readonly StepType[] = ["agent", "confirm", "reduce", "http", "command", "dify"];

const indentOf = (line: string) => line.length - line.trimStart().length;
const isBlank = (line: string) => line.trim() === "";
const isComment = (line: string) => line.trimStart().startsWith("#");
const isContent = (line: string) => !isBlank(line) && !isComment(line);
const isDash = (text: string) => text === "-" || text.startsWith("- ");

/** Tira o comentário do fim de um valor simples (` # ...`). */
function stripComment(text: string): string {
  const match = /(^|[ \t])#/.exec(text);
  return (match ? text.slice(0, match.index) : text).trimEnd();
}

const ESCAPES: Record<string, string> = {
  n: "\n", t: "\t", r: "\r", "0": "\0", a: "\x07", b: "\b", e: "\x1b", f: "\f", v: "\v", '"': '"', "\\": "\\", "/": "/", " ": " ",
  N: "\x85", _: "\xa0", L: " ", P: " ",
};

/** Um texto entre aspas duplas, até a aspa que fecha; `undefined` se não fecha ou sobra algo depois. */
function doubleQuoted(text: string): string | undefined {
  let out = "";
  for (let i = 1; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') return stripComment(text.slice(i + 1)) === "" ? out : undefined;
    if (c !== "\\") {
      out += c;
      continue;
    }
    const next = text[++i];
    if (next === undefined) return undefined;
    const hex = { x: 2, u: 4, U: 8 }[next];
    if (hex) {
      const code = Number.parseInt(text.slice(i + 1, i + 1 + hex), 16);
      if (Number.isNaN(code)) return undefined;
      out += String.fromCodePoint(code);
      i += hex;
    } else if (next in ESCAPES) {
      out += ESCAPES[next];
    } else {
      return undefined;
    }
  }
  return undefined;
}

function singleQuoted(text: string): string | undefined {
  let out = "";
  for (let i = 1; i < text.length; i++) {
    const c = text[i]!;
    if (c !== "'") {
      out += c;
    } else if (text[i + 1] === "'") {
      out += "'";
      i++;
    } else {
      return stripComment(text.slice(i + 1)) === "" ? out : undefined;
    }
  }
  return undefined;
}

/** Um valor simples numa linha: entre aspas ou sem elas. `undefined` quando não é texto simples. */
function scalar(raw: string): string | undefined {
  const text = raw.trim();
  if (text.startsWith('"')) return doubleQuoted(text);
  if (text.startsWith("'")) return singleQuoted(text);
  if (/^[[{|>&*!]/.test(text)) return undefined;
  return stripComment(text);
}

/** Os itens de uma lista `[a, "b", c]`; `undefined` se tiver algo aninhado. */
function flowList(raw: string): string[] | undefined {
  const text = stripComment(raw.trim());
  if (!text.startsWith("[") || !text.endsWith("]")) return undefined;
  const body = text.slice(1, -1);
  const items: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (quote) {
      current += c;
      if (c === "\\" && quote === '"') current += body[++i] ?? "";
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
      current += c;
    } else if (c === "[" || c === "{") {
      return undefined;
    } else if (c === ",") {
      items.push(current);
      current = "";
    } else {
      current += c;
    }
  }
  if (quote) return undefined;
  if (current.trim()) items.push(current);
  const values = items.map((item) => scalar(item));
  return values.every((v): v is string => v !== undefined) ? values : undefined;
}

/** O conteúdo de um bloco `|` ou `>` (sem a quebra final). */
function blockText(header: string, body: string[], parentIndent: number): string {
  const digit = /\d/.exec(header)?.[0];
  const indent = digit
    ? parentIndent + Number(digit)
    : Math.min(...body.filter((l) => !isBlank(l)).map(indentOf), Number.POSITIVE_INFINITY);
  const lines = body.map((l) => (isBlank(l) ? "" : l.slice(Number.isFinite(indent) ? indent : 0)));
  if (header.startsWith("|")) return lines.join("\n");
  // Dobrado: linhas seguidas viram uma só; linha vazia vira quebra.
  let out = "";
  for (const [i, line] of lines.entries()) {
    if (i === 0) out = line;
    else if (line === "") out += "\n";
    else out += out.endsWith("\n") || out === "" ? line : ` ${line}`;
  }
  return out;
}

/** Lê o valor de um campo a partir do resto da linha da chave e das linhas seguintes do campo. */
function readValue(field: YamlField, rest: string, body: string[], keyIndent: number) {
  const head = rest.trim();
  const block = /^([|>])([+-]?)(\d?)([+-]?)\s*(#.*)?$/.exec(head);
  if (block) {
    field.block = `${block[1]}${block[2] || block[4]}`;
    field.text = blockText(head, body, keyIndent);
    return;
  }
  const joined = [head, ...body.map((l) => l.trim())].filter(Boolean).join(" ");
  if (head.startsWith("[")) {
    field.list = flowList(joined);
    return;
  }
  if (head.startsWith('"') || head.startsWith("'")) {
    field.text = scalar(joined);
    return;
  }
  if (stripComment(head) === "") {
    const lines = body.filter(isContent);
    if (lines.length === 0) {
      field.text = "";
    } else if (lines.every((l) => isDash(l.trim()))) {
      const items = lines.map((l) => scalar(l.trim().slice(1)));
      if (items.every((v): v is string => v !== undefined && !/^[\w-]+\s*:(\s|$)/.test(v))) field.list = items;
    }
    return;
  }
  if (/^[{&*!]/.test(head)) return;
  // Texto simples que continua nas linhas de baixo (dobrado com espaço).
  field.text = [stripComment(head), ...body.filter(isContent).map((l) => stripComment(l.trim()))].join(" ");
}

function stepType(fields: Record<string, YamlField>): StepType {
  const declared = fields.type?.text;
  if (declared !== undefined) return STEP_TYPES.find((t) => t === declared) ?? "unknown";
  if (fields.agent || fields.preset || fields.prompt) return "agent";
  if (fields.message) return "confirm";
  if (fields.op) return "reduce";
  if (fields.url) return "http";
  if (fields.run) return "command";
  if (fields.app) return "dify";
  return "unknown";
}

/** Um item de `steps`, das linhas `start` a `stop` (exclusivo), índices a partir de 0. */
function readStep(lines: string[], start: number, stop: number, dash: number, index: number): WorkflowStepDoc {
  const first = lines[start]!;
  const afterDash = first.slice(dash + 1);
  let keyIndent: number;
  let firstKeyLine = start;
  if (afterDash.trim() === "" || isComment(afterDash)) {
    const next = lines.slice(start + 1, stop).findIndex(isContent);
    keyIndent = next >= 0 ? indentOf(lines[start + 1 + next]!) : dash + 2;
    firstKeyLine = start + 1;
  } else {
    keyIndent = dash + 1 + indentOf(afterDash);
  }
  const textAt = (i: number) => (i === start ? " ".repeat(keyIndent) + afterDash.trimStart() : lines[i]!);
  let last = start;
  for (let i = start; i < stop; i++) if (isContent(textAt(i)) || (!isBlank(lines[i]!) && indentOf(lines[i]!) > keyIndent)) last = i;

  const fields: Record<string, YamlField> = {};
  const starts: { key: string; line: number; rest: string }[] = [];
  for (let i = firstKeyLine; i < stop; i++) {
    const text = textAt(i);
    if (!isContent(text) || indentOf(text) !== keyIndent) continue;
    const match = KEY.exec(text.trimStart());
    if (match && !isDash(text.trimStart())) starts.push({ key: match[1]!, line: i, rest: match[2] ?? "" });
  }
  for (const [n, s] of starts.entries()) {
    const limit = n + 1 < starts.length ? starts[n + 1]!.line : stop;
    // O fim: a última linha com conteúdo; comentário no recuo da chave (ou antes) fica entre os campos.
    let end = s.line;
    for (let i = s.line + 1; i < limit; i++) {
      const line = lines[i]!;
      if (isBlank(line)) continue;
      if (isComment(line) && indentOf(line) <= keyIndent) continue;
      end = i;
    }
    const field: YamlField = { key: s.key, line: s.line + 1, end: end + 1 };
    readValue(field, s.rest, lines.slice(s.line + 1, end + 1), keyIndent);
    if (!(s.key in fields)) fields[s.key] = field;
  }
  return {
    index,
    line: start + 1,
    end: last + 1,
    indent: keyIndent,
    dash,
    fields,
    id: fields.id?.text ?? "",
    name: fields.name?.text || undefined,
    type: stepType(fields),
    needs: fields.needs?.list,
  };
}

/** Lê o que o editor precisa do YAML: o nome, o título e os passos com as linhas de cada campo. */
export function readWorkflowDoc(source: string): WorkflowDoc {
  const lines = source.split(/\r?\n/);
  const doc: WorkflowDoc = { steps: [] };
  let stepsAt = -1;
  for (const [i, line] of lines.entries()) {
    if (!isContent(line) || indentOf(line) !== 0) continue;
    const match = KEY.exec(line);
    if (!match) continue;
    const [, key, rest = ""] = match;
    if (key === "name") doc.name = scalar(rest);
    else if (key === "title") doc.title = scalar(rest);
    else if (key === "steps" && stepsAt < 0 && stripComment(rest) === "") stepsAt = i;
  }
  if (stepsAt < 0) return doc;
  const firstItem = lines.findIndex((line, i) => i > stepsAt && isContent(line));
  if (firstItem < 0 || !isDash(lines[firstItem]!.trimStart())) return doc;
  const dash = indentOf(lines[firstItem]!);
  let stop = lines.length;
  for (let i = firstItem + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (!isContent(line)) continue;
    const indent = indentOf(line);
    if (indent < dash || (indent === 0 && !isDash(line.trimStart()))) {
      stop = i;
      break;
    }
  }
  const items: number[] = [];
  for (let i = firstItem; i < stop; i++) {
    const line = lines[i]!;
    if (isContent(line) && indentOf(line) === dash && isDash(line.trimStart())) items.push(i);
  }
  doc.steps = items.map((start, n) => readStep(lines, start, items[n + 1] ?? stop, dash, n));
  return doc;
}

/**
 * As arestas, como o executor faz: com `needs` em algum passo, o workflow é um grafo e cada passo depende só do que
 * cita; sem `needs` em nenhum, cada passo depende do anterior (`implicit`).
 */
export function stepEdges(steps: readonly WorkflowStepDoc[]): StepEdge[] {
  if (!steps.some((s) => s.needs !== undefined)) {
    return steps.slice(1).map((_, i) => ({ source: i, target: i + 1, implicit: true }));
  }
  const byId = new Map<string, number>();
  for (const s of steps) if (!byId.has(s.id)) byId.set(s.id, s.index);
  return steps.flatMap((s) => [...new Set(s.needs ?? [])].flatMap((need) => {
    const source = byId.get(need);
    return source === undefined || source === s.index ? [] : [{ source, target: s.index, implicit: false }];
  }));
}

/** O nível de cada passo no desenho: 0 sem dependência, senão um a mais que a dependência mais funda. */
export function stepLevels(count: number, edges: readonly StepEdge[]): number[] {
  const deps = Array.from({ length: count }, () => [] as number[]);
  for (const e of edges) deps[e.target]!.push(e.source);
  const levels: (number | undefined)[] = Array.from({ length: count });
  const visiting = new Set<number>();
  const level = (i: number): number => {
    const known = levels[i];
    if (known !== undefined) return known;
    if (visiting.has(i)) return 0; // ciclo: a validação aponta; o desenho só não pode travar.
    visiting.add(i);
    const value = deps[i]!.length === 0 ? 0 : 1 + Math.max(...deps[i]!.map(level));
    visiting.delete(i);
    levels[i] = value;
    return value;
  };
  return Array.from({ length: count }, (_, i) => level(i));
}

/** O índice do passo de um diagnóstico, pelo caminho (`steps[2].prompt`). */
export function stepOfPath(path: string): number | undefined {
  const match = /^steps\[(\d+)\]/.exec(path);
  return match ? Number(match[1]) : undefined;
}

// --- Escrita ------------------------------------------------------------------------------------------------------

const RESERVED = /^(true|false|yes|no|on|off|y|n|null|~)$/i;
const NUMBER = /^[-+]?(\d[\d_]*(\.\d*)?|\.\d+)([eE][-+]?\d+)?$|^0x[\da-fA-F]+$|^0o[0-7]+$|^[-+]?\.(inf|nan)$/i;

/** O valor numa linha: sem aspas quando o YAML lê igual; senão entre aspas duplas (o JSON é YAML válido). */
export function inlineScalar(value: string, inList = false): string {
  const plain = value !== ""
    && value === value.trim()
    && !/^[-?:,[\]{}#&*!|>'"%@`]/.test(value)
    && !/[\x00-\x1f\x7f]/.test(value)
    && !value.includes(": ")
    && !value.includes(" #")
    && !value.endsWith(":")
    && !(inList && /[,[\]{}]/.test(value))
    && !RESERVED.test(value)
    && !NUMBER.test(value);
  return plain ? value : JSON.stringify(value);
}

/** As linhas do campo, já com o recuo `indent`. */
function renderField(key: string, value: string | readonly string[], indent: number, block?: string): string[] {
  const pad = " ".repeat(indent);
  if (typeof value !== "string") return [`${pad}${key}: [${value.map((v) => inlineScalar(v, true)).join(", ")}]`];
  if (!value.includes("\n")) return [`${pad}${key}: ${inlineScalar(value)}`];
  const chomp = block?.endsWith("-") ? "-" : "";
  const lines = value.split("\n");
  // A primeira linha começando com espaço precisa dizer o recuo do bloco.
  const indicator = lines.find((l) => l !== "")?.startsWith(" ") ? "2" : "";
  return [`${pad}${key}: |${indicator}${chomp}`, ...lines.map((l) => (l === "" ? "" : `${pad}  ${l}`))];
}

/** Tira as quebras e as linhas em branco do fim, como o YAML relido devolve. */
export const normalizeText = (value: string) => value.replace(/(\n[ \t]*)+$/, "");

/**
 * Grava `value` no campo `key` do passo `index` e devolve o YAML novo. `null` (ou texto vazio) tira o campo; uma lista
 * vira `[a, b]`. Só as linhas do campo mudam.
 */
export function setStepField(source: string, index: number, key: string, value: string | readonly string[] | null): string {
  const step = readWorkflowDoc(source).steps[index];
  if (!step) return source;
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const lines = source.split(/\r?\n/);
  const field = step.fields[key];
  const text = typeof value === "string" ? normalizeText(value) : value;
  const remove = text === null || text === "";
  if (!field) {
    if (remove) return source;
    lines.splice(step.end, 0, ...renderField(key, text, step.indent));
    return lines.join(eol);
  }
  const onDash = field.line === step.line;
  let replacement: string[];
  if (remove) {
    // O campo na linha do `-`: o passo continua, com as chaves nas linhas de baixo.
    replacement = onDash ? [`${lines[field.line - 1]!.slice(0, step.dash)}-`] : [];
  } else {
    replacement = renderField(key, text, step.indent, field.block);
    if (onDash) replacement[0] = lines[field.line - 1]!.slice(0, step.indent) + replacement[0]!.trimStart();
  }
  lines.splice(field.line - 1, field.end - field.line + 1, ...replacement);
  return lines.join(eol);
}

/**
 * Troca o `needs` de um passo. Num workflow sem `needs`, a ordem implícita (cada passo depende do anterior) é escrita
 * antes em todos os outros, senão escrever o primeiro `needs` mudaria a ordem dos demais. Lista vazia fica `[]`: no
 * grafo, tirar o campo é o mesmo que não depender de ninguém, mas sem `needs` em nenhum passo a ordem voltaria a valer.
 */
export function setStepNeeds(source: string, index: number, needs: readonly string[]): string {
  const steps = readWorkflowDoc(source).steps;
  let out = source;
  if (!steps.some((s) => s.needs !== undefined)) {
    for (let i = steps.length - 1; i >= 1; i--) {
      if (i !== index) out = setStepField(out, i, "needs", [steps[i - 1]!.id]);
    }
  }
  return setStepField(out, index, "needs", needs);
}

/** Renomeia o passo e acerta os `needs` que citavam o nome antigo. */
export function renameStep(source: string, index: number, id: string): string {
  const steps = readWorkflowDoc(source).steps;
  const old = steps[index]?.id;
  let out = setStepField(source, index, "id", id);
  if (!old || !id || old === id) return out;
  for (const s of steps) {
    if (s.index !== index && s.needs?.includes(old)) out = setStepField(out, s.index, "needs", s.needs.map((n) => (n === old ? id : n)));
  }
  return out;
}

/** Um valor que vai para o YAML como está (um mapa `{ ... }` numa linha, por exemplo). */
export type RawValue = { raw: string };
export type NewStepField = readonly [key: string, value: string | readonly string[] | RawValue];

/** Um id de passo que ainda não existe: `base`, ou com um número. */
export function freeStepId(steps: readonly WorkflowStepDoc[], base: string): string {
  const taken = new Set(steps.map((s) => s.id));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}_${n}`)) return `${base}_${n}`;
}

/**
 * Acrescenta um passo no fim de `steps`, com os campos na ordem dada (o primeiro vai na linha do `-`). Segue o recuo dos
 * passos que já existem; sem `steps:`, cria a lista no fim do arquivo. Num workflow com `needs`, o passo novo depende do
 * último (sem `needs` em nenhum, a ordem já faz isso).
 */
export function appendStep(source: string, fields: readonly NewStepField[]): string {
  const doc = readWorkflowDoc(source);
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const lines = source.split(/\r?\n/);
  const last = doc.steps.at(-1);
  const dash = last?.dash ?? 2;
  const indent = last?.indent ?? dash + 2;
  const all: NewStepField[] = [...fields];
  if (last && doc.steps.some((s) => s.needs !== undefined) && last.id) all.push(["needs", [last.id]]);
  const block = all.flatMap(([key, value], i) => {
    const rendered = typeof value === "object" && "raw" in value
      ? [`${" ".repeat(indent)}${key}: ${value.raw}`]
      : renderField(key, value as string | readonly string[], indent);
    if (i === 0) rendered[0] = `${" ".repeat(dash)}- ${rendered[0]!.trimStart()}`;
    return rendered;
  });
  if (last) {
    lines.splice(last.end, 0, ...block);
    return lines.join(eol);
  }
  const stepsAt = lines.findIndex((line) => /^steps[ \t]*:/.test(line));
  if (stepsAt >= 0) {
    // `steps:` vazio (ou `steps: []`): a lista passa a ser a dos blocos.
    lines.splice(stepsAt, 1, "steps:", ...block);
    return lines.join(eol);
  }
  while (lines.length > 0 && lines.at(-1)!.trim() === "") lines.pop();
  return [...lines, "steps:", ...block, ""].join(eol);
}

/** Tira o passo `index` e o nome dele dos `needs` dos outros. */
export function removeStep(source: string, index: number): string {
  const steps = readWorkflowDoc(source).steps;
  const step = steps[index];
  if (!step) return source;
  let out = source;
  // De baixo para cima: as linhas dos passos de cima não mudam de lugar.
  for (const other of [...steps].reverse()) {
    if (other.index === index || !step.id || !other.needs?.includes(step.id)) continue;
    out = setStepField(out, other.index, "needs", other.needs.filter((n) => n !== step.id));
  }
  const eol = out.includes("\r\n") ? "\r\n" : "\n";
  const lines = out.split(/\r?\n/);
  lines.splice(step.line - 1, step.end - step.line + 1);
  if (steps.length === 1) {
    const stepsAt = lines.findIndex((line) => /^steps[ \t]*:[ \t]*$/.test(line));
    if (stepsAt >= 0) lines[stepsAt] = "steps: []";
  }
  return lines.join(eol);
}
