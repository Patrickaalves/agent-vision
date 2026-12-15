// O Monaco precisa de layout, canvas e workers que o jsdom não tem. Nos testes, o editor vira
// um campo de texto com a mesma interface; o diff mostra o original e o modificado.
import { useEffect, useImperativeHandle, useRef, type Ref } from "react";
import type { CodeEditorHandle } from "@/components/CodeEditor";

interface Common {
  uri: string;
  label: string;
  readOnly: boolean;
  onChange: (text: string) => void;
  onSave: () => void;
  ask?: { label: string; run: () => void };
  ref?: Ref<CodeEditorHandle>;
}

type Goto = { line: number; at: number };

function Field({ label, value, readOnly, onChange, onSave, ask, goto, ref }: Omit<Common, "uri"> & { value: string; goto?: Goto }) {
  const area = useRef<HTMLTextAreaElement>(null);
  // Ir para a linha: o cursor vai para o começo dela, como no Monaco.
  useEffect(() => {
    const el = area.current;
    if (!el || !goto) return;
    const start = el.value.split("\n").slice(0, goto.line - 1).reduce((n, line) => n + line.length + 1, 0);
    el.focus();
    el.setSelectionRange(start, start);
  }, [goto?.line, goto?.at]);
  useImperativeHandle(ref, () => ({
    selectedLines() {
      const el = area.current;
      if (!el || el.selectionStart === el.selectionEnd) return null;
      const line = (index: number) => el.value.slice(0, index).split("\n").length;
      return [line(el.selectionStart), line(el.selectionEnd - 1)];
    },
    snippet() {
      const el = area.current;
      if (!el) return null;
      const line = (index: number) => el.value.slice(0, index).split("\n").length;
      const start = line(el.selectionStart);
      const end = el.selectionStart === el.selectionEnd ? start : line(el.selectionEnd - 1);
      return { start, end, text: el.value.split("\n").slice(start - 1, end).join("\n") };
    },
  }), []);
  return (
    <textarea
      ref={area}
      aria-label={label}
      value={value}
      readOnly={readOnly}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "s") {
          event.preventDefault();
          onSave();
        }
        // Mesmo atalho da ação do Monaco.
        if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "a" && ask) {
          event.preventDefault();
          ask.run();
        }
      }}
    />
  );
}

export function CodeEditor({ uri: _uri, ...props }: Common & { value: string; goto?: Goto }) {
  return <Field {...props} />;
}

export function CodeDiff({ uri: _uri, original, modified, ...props }: Common & { original: string; modified: string }) {
  return (
    <div>
      <pre data-testid="diff-original">{original}</pre>
      <Field {...props} value={modified} />
    </div>
  );
}

export function disposeModel(_uri: string) {}
