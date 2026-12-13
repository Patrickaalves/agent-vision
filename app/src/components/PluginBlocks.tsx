import { useTranslation } from "react-i18next";
import { CheckIcon, EllipsisIcon } from "lucide-react";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Menu, MenuContent, MenuContextTrigger, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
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
  const { t } = useTranslation();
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
      case "list":
        return <ul key={key} className="divide-y divide-line">
          {block.items.map((row) => {
            const text = <span className="min-w-0 flex-1">
              <span className={row.checked ? "text-muted-fg line-through" : undefined}>{row.label}</span>
              {row.detail && <span className="block text-xs text-muted-fg">{row.detail}</span>}
            </span>;
            const content = typeof row.checked === "boolean" ? (
              <label className="flex min-w-0 flex-1 items-start gap-2">
                <Checkbox aria-label={row.label} checked={row.checked} disabled={busy}
                  onCheckedChange={(checked) => send({ id: block.id, values: { item: row.id, checked: String(checked) } })}>
                  <CheckboxIndicator><CheckIcon aria-hidden /></CheckboxIndicator>
                </Checkbox>{text}
              </label>
            ) : text;
            return <li key={row.id} className="py-2">
              {block.menu.length ? <Menu onAction={(value) => {
                if (!busy) send({ id: block.id, values: { item: row.id, action: String(value) } });
              }}>
                <MenuContextTrigger className="flex items-center gap-2">
                  {content}
                  <MenuTrigger disabled={busy} aria-label={t("plugins.rowMenu", { item: row.label })}>
                    <EllipsisIcon aria-hidden className="size-4" />
                  </MenuTrigger>
                </MenuContextTrigger>
                <MenuContent>{block.menu.map((choice) =>
                  <MenuItem key={choice.id} value={choice.id} disabled={busy}>{choice.label}</MenuItem>)}</MenuContent>
              </Menu> : content}
            </li>;
          })}
        </ul>;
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
            {field.label}
            {field.kind === "select" ?
              <Select name={field.id} required={field.required} disabled={busy} defaultValue={field.value || null}
                items={(field.options ?? []).map((o) => ({ value: o.id, label: o.label }))}>
                <SelectTrigger aria-label={field.label} className="justify-between"><SelectValue placeholder={t("plugins.choose")} /></SelectTrigger>
                <SelectContent>{field.options?.map((o) => <SelectItem key={o.id} value={o.id}>{o.label}</SelectItem>)}</SelectContent>
              </Select> :
              <Input type={field.kind === "date" ? "date" : "text"} defaultValue={field.value ?? ""}
                name={field.id} required={field.required} maxLength={1024} disabled={busy} />}
          </label>)}
          <Button type="submit" disabled={busy} className="justify-self-start bg-primary text-primary-fg">{block.label}</Button>
        </form>;
    }
  });
}
