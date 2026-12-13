import { Streamdown } from "streamdown";
import { Button } from "@ui-sdk/react/button";
import { Input } from "@ui-sdk/react/input";
import type { PluginBlock, PluginInteraction } from "@/api";
import { count } from "@/lib/format";

// A origem não é confiável. Só formatação local, sem HTML, mídia, links ou embeds.
const elements = ["p", "strong", "em", "del", "blockquote", "ul", "ol", "li", "br", "hr",
  "h1", "h2", "h3", "h4", "h5", "h6", "pre", "code"];

export default function PluginBlocks({ blocks, busy, send }: {
  blocks: PluginBlock[]; busy: boolean; send: (input: PluginInteraction) => void;
}) {
  return blocks.map((block, index) => {
    const key = block.type + index;
    switch (block.type) {
      case "markdown":
        return <Streamdown key={key} mode="static" skipHtml allowedElements={elements} rehypePlugins={[]}
          controls={false} components={{ strong: ({ children }) => <strong>{children}</strong>, code: ({ children }) => <code>{children}</code> }}>{block.text}</Streamdown>;
      case "table":
        return <div key={key} className="overflow-x-auto rounded-md border border-line">
          <table className="w-full text-left text-sm">
            <thead className="bg-muted"><tr>{block.columns.map((title, i) =>
              <th key={i} scope="col" className="px-3 py-2 font-medium">{title}</th>)}</tr></thead>
            <tbody>{block.rows.map((row, i) => <tr className="border-t border-line" key={i}>
              {row.map((cell, j) => <td key={j} className="px-3 py-2">{cell}</td>)}
            </tr>)}</tbody>
          </table>
        </div>;
      case "chart": {
        const max = Math.max(...block.points.map((p) => p.value)) || 1;
        return <figure key={key} className="space-y-2 rounded-md border border-line p-3">
          <figcaption className="font-medium">{block.label}</figcaption>
          {block.points.map((p, i) => <div key={i} className="grid grid-cols-[30%_1fr_auto] items-center gap-3">
            <span>{p.label}</span>
            <div aria-hidden className="h-2 overflow-hidden rounded-pill bg-muted">
              <div className="h-full rounded-pill bg-primary" style={{ width: (p.value / max) * 100 + "%" }} />
            </div>
            <span className="tabular-nums">{count(p.value)}</span>
          </div>)}
        </figure>;
      }
      case "button":
        return <Button key={key} disabled={busy} onClick={() => send({ id: block.id, values: {} })}>{block.label}</Button>;
      case "form":
        return <form key={key + block.id} autoComplete="off" className="grid gap-3 rounded-md border border-line p-3"
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            send({ id: block.id, values: Object.fromEntries(block.inputs.map((f) => [f.id, String(data.get(f.id) ?? "")])) });
          }}>
          {block.inputs.map((field) => <label className="grid gap-1" key={field.id}>
            {field.label}<Input name={field.id} required={field.required} maxLength={1024} disabled={busy} />
          </label>)}
          <Button type="submit" disabled={busy} className="justify-self-start bg-primary text-primary-fg">{block.label}</Button>
        </form>;
    }
  });
}
