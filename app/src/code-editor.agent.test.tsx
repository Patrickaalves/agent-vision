// O editor de verdade (`CodeEditor` e o wrapper do Monaco) sobre um Monaco de mentira: o jsdom não monta o real, e nos
// outros testes o editor é um campo de texto, que não guarda o modelo entre uma montagem e outra.
import { act, render, screen } from "@testing-library/react";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import { CodeEditor, disposeModel } from "@/components/CodeEditor";

const fake = vi.hoisted(() => {
  type Model = {
    text: string; uri: string; language: string; changed: Set<() => void>;
    getValue: () => string; setValue: (text: string) => void; getLineCount: () => number; [other: string]: unknown;
  };
  const models = new Map<string, Model>();
  const state = {
    type: (_text: string) => {}, shown: () => "", created: 0, lines: [] as number[],
    analysis: vi.fn(),
  };
  const monaco = {
    Uri: { parse: (path: string) => path },
    MarkerSeverity: {},
    languages: { getLanguages: () => [] },
    json: { jsonDefaults: { setDiagnosticsOptions() {} } },
    typescript: {
      typescriptDefaults: {
        modeConfiguration: { completionItems: true } as object, setDiagnosticsOptions() {},
        setModeConfiguration(next: object) { this.modeConfiguration = next; },
      },
      javascriptDefaults: { setDiagnosticsOptions() {}, setModeConfiguration() {} },
    },
    editor: {
      EditorOption: { readOnly: 1 }, ScrollType: { Immediate: 1 },
      defineTheme() {}, setTheme() {}, setModelLanguage: (model: Model, language: string) => { model.language = language; }, remeasureFonts() {}, getEditors: () => [], getDiffEditors: () => [],
      onDidChangeMarkers: () => ({ dispose() {} }),
      getModel: (uri: string) => models.get(uri) ?? null,
      createModel: (text: string, language: string, uri: string) => {
        const model: Model = {
          text, uri, language, changed: new Set<() => void>(),
          getValue: () => model.text, setValue: (next) => { model.text = next; model.changed.forEach((tell) => tell()); },
          getLineCount: () => model.text.split("\n").length, getLanguageId: () => model.language, getFullModelRange: () => null, updateOptions() {},
        };
        models.set(uri, model);
        return model;
      },
      create: () => {
        state.created += 1;
        let model: Model | null = null;
        state.type = (text) => model!.setValue(model!.text + text);
        state.shown = () => model?.text ?? "";
        return {
          getModel: () => model, setModel: (next: Model | null) => { model = next; }, getValue: () => model!.text,
          executeEdits: (_source: string, [edit]: { text: string }[]) => model!.setValue(edit!.text), pushUndoStop() {},
          saveViewState: () => null, restoreViewState() {}, updateOptions() {}, layout() {}, trigger() {}, dispose() {}, setPosition() {}, focus() {},
          revealLineInCenter: (line: number) => { state.lines.push(line); },
          onDidChangeModelContent: (tell: () => void) => {
            const on = model!;
            on.changed.add(tell);
            return { dispose: () => on.changed.delete(tell) };
          },
        };
      },
    },
  };
  // O tema do app olha a preferência do sistema já ao importar o editor.
  window.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList;
  return { monaco, state };
});

vi.unmock("@/components/CodeEditor");
vi.mock("monaco-editor", () => fake.monaco);
vi.mock("monaco-editor/languages/features/typescript/tsMode", () => ({ setupTypeScript: fake.state.analysis, setupJavaScript: fake.state.analysis }));
for (const worker of [
  "monaco-editor/editor/editor.worker?worker", "monaco-editor/language/json/json.worker?worker", "monaco-editor/language/css/css.worker?worker",
  "monaco-editor/language/html/html.worker?worker", "monaco-editor/language/typescript/ts.worker?worker",
]) vi.doMock(worker, () => ({ default: class {} }));

test("o editor remontado mostra o texto atual, sem avisar mudança, e digitar parte dele", async () => {
  const changed = vi.fn();
  let show!: (yaml: boolean) => void;
  let write!: (text: string) => void;
  function Editor() {
    const [source, setSource] = useState("passo 1\n");
    const [yaml, setYaml] = useState(true);
    [show, write] = [setYaml, setSource];
    return <>
      <output>{source}</output>
      {yaml && <CodeEditor uri="workflow://a.yaml" label="a" value={source} onChange={(next) => { changed(next); setSource(next); }} />}
    </>;
  }
  render(<Editor />);
  await vi.waitFor(() => expect(fake.state.shown()).toBe("passo 1\n"));
  act(() => show(false));
  act(() => write("passo 1\npasso 2\n"));
  act(() => show(true));
  await vi.waitFor(() => expect(fake.state.shown()).toBe("passo 1\npasso 2\n"));
  expect(changed).not.toHaveBeenCalled();
  act(() => fake.state.type("passo 3\n"));
  expect(changed).toHaveBeenCalledExactlyOnceWith("passo 1\npasso 2\npasso 3\n");
  expect(screen.getByRole("status").textContent).toBe("passo 1\npasso 2\npasso 3\n");
});

test("trocar de arquivo reaproveita o editor, e a linha pedida só vale uma vez", async () => {
  const goto = { line: 2, at: 1 };
  const first = render(<CodeEditor uri="file://um.ts" label="um" value={"a\nb\n"} goto={goto} />);
  await vi.waitFor(() => expect(fake.state.lines).toEqual([2]));
  const before = fake.state.created;
  first.unmount();
  const second = render(<CodeEditor uri="file://dois.ts" label="dois" value="c" />);
  expect(fake.state.shown()).toBe("c");
  second.unmount();
  render(<CodeEditor uri="file://um.ts" label="um" value={"a\nb\n"} goto={goto} />);
  expect(fake.state.shown()).toBe("a\nb\n");
  expect([fake.state.created, fake.state.lines]).toEqual([before, [2]]);
});

test("a análise de TypeScript só começa ao editar, uma vez", async () => {
  fake.monaco.languages.getLanguages = (() => [{ id: "typescript", extensions: [".ts"] }]) as never;
  const view = render(<CodeEditor uri="file://a.ts" label="a" value="let a" />);
  expect(fake.state.analysis).not.toHaveBeenCalled();
  view.rerender(<CodeEditor uri="file://a.ts" label="a" value="let a" onChange={() => {}} />);
  view.rerender(<CodeEditor uri="file://a.ts" label="a" value="let ab" onChange={() => {}} />);
  expect(fake.state.analysis).toHaveBeenCalledOnce();
  // O Monaco também se liga sozinho, com o padrão dele: vazio, para não registrar tudo em dobro.
  expect(fake.state.analysis.mock.calls[0]![0].modeConfiguration).toEqual({ completionItems: true });
  expect(fake.monaco.typescript.typescriptDefaults.modeConfiguration).toEqual({});
});

test("fechar um arquivo aberto em dois lugares não esvazia o outro", async () => {
  const model = fake.monaco.editor.createModel("texto", "plaintext", "file://dois-lugares.ts");
  let editors = 2, gone = false, tell = () => {};
  Object.assign(model, {
    isAttachedToEditor: () => editors > 0, isDisposed: () => gone, dispose: () => { gone = true; },
    onDidChangeAttached: (listener: () => void) => { tell = listener; return { dispose() {} }; },
  });
  editors = 1;
  disposeModel("file://dois-lugares.ts");
  await Promise.resolve();
  expect(gone).toBe(false);
  editors = 0;
  tell();
  await vi.waitFor(() => expect(gone).toBe(true));
});
