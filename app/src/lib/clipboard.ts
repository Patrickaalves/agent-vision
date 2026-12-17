import { tauriCore } from "@/lib/sessions";

/**
 * Se o `paste` veio sem arquivos mas pode haver uma imagem ou um arquivo na área de transferência. É o caso do app no
 * Linux: o WebKitGTK entrega o evento vazio para uma imagem e só com o `file://` para um arquivo (o motivo está em
 * `app/src-tauri/src/clipboard.rs`). Com texto na cópia, vale o texto, como no VS Code: planilhas e editores copiam
 * também uma imagem do que foi selecionado.
 */
export function mayHaveNativeFiles(data: DataTransfer | null | undefined): boolean {
  if (!tauriCore() || !data) return false;
  return hasUris(data) || !data.getData("text/plain");
}

/** Há endereços na cópia: arquivos do gerenciador de arquivos ou um link. */
export function hasUris(data: DataTransfer): boolean {
  return [...(data.types ?? [])].includes("text/uri-list");
}

/** A imagem ou os arquivos da área de transferência, lidos pelo app. `imageName` nomeia a imagem solta. */
export async function readNativeClipboard(imageName: string): Promise<File[]> {
  const body = await tauriCore()?.invoke<ArrayBuffer>("clipboard_files");
  return body ? unpack(body, imageName) : [];
}

/** O corpo de `clipboard_files`: tamanho do índice (u32), índice em JSON e os bytes de cada item em seguida. */
export function unpack(body: ArrayBuffer, imageName: string): File[] {
  const bytes = new Uint8Array(body);
  const size = new DataView(bytes.buffer).getUint32(0, true);
  const index = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + size))) as { name: string | null; size: number }[];
  let at = 4 + size;
  return index.map((item) => {
    const part = bytes.slice(at, (at += item.size));
    const name = item.name ?? imageName;
    return new File([part], name, { type: imageType(name) });
  });
}

/** Só para a miniatura: o tipo que vale é o que o daemon confere. */
function imageType(name: string): string {
  const ext = /\.(png|jpe?g|gif|webp)$/i.exec(name)?.[1].toLowerCase();
  return ext ? `image/${ext === "jpg" ? "jpeg" : ext}` : "";
}

/** Põe o texto onde está o cursor, como o colar faria, avisando o React e mantendo o desfazer. */
export function insertText(field: HTMLTextAreaElement, text: string) {
  if (!text) return;
  field.focus();
  if (document.execCommand?.("insertText", false, text)) return;
  field.setRangeText(text, field.selectionStart, field.selectionEnd, "end");
  field.dispatchEvent(new Event("input", { bubbles: true }));
}
