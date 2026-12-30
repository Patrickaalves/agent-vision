/**
 * As fontes que o app traz, prontas para um iframe isolado (`mcp-app-frame.html`): ali não há rede, e o nome da família sozinho cairia na
 * fonte do sistema. Cada `@font-face` da família vira o mesmo bloco com o arquivo embutido (`data:`, que a CSP da casca aceita).
 */
const ready = new Map<string, Promise<string>>();

const unquoted = (name: string) => name.trim().replace(/^["']|["']$/g, "");

function facesOf(rules: CSSRuleList, family: string, base: string): { rule: CSSFontFaceRule; base: string }[] {
  return [...rules].flatMap((rule) => {
    if (rule instanceof CSSFontFaceRule) {
      const style = rule.style.getPropertyValue("font-style");
      return unquoted(rule.style.getPropertyValue("font-family")) === family && style !== "italic" ? [{ rule, base }] : [];
    }
    if (rule instanceof CSSImportRule) return rule.styleSheet ? sheetFaces(rule.styleSheet, family) : [];
    return "cssRules" in rule ? facesOf(rule.cssRules as CSSRuleList, family, base) : [];
  });
}

function sheetFaces(sheet: CSSStyleSheet, family: string) {
  try {
    return facesOf(sheet.cssRules, family, sheet.href ?? document.baseURI);
  } catch {
    // Folha de outra origem (uma extensão do navegador): o app não a lê.
    return [];
  }
}

async function dataUrl(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`fonte ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:font/woff2;base64,${btoa(binary)}`;
}

async function embed({ rule, base }: { rule: CSSFontFaceRule; base: string }): Promise<string> {
  const src = rule.style.getPropertyValue("src");
  const url = /url\((?:"([^"]+)"|'([^']+)'|([^)]+))\)/.exec(src);
  const path = url && (url[1] ?? url[2] ?? url[3]);
  // Só `local()`, ou já embutida: o bloco vale como está.
  if (!path || path.startsWith("data:")) return rule.cssText;
  const data = await dataUrl(new URL(path, base).href);
  return rule.cssText.replace(src, () => `url("${data}")`);
}

/** O CSS da primeira família da lista que o app traz; vazio quando são todas do sistema ou o arquivo não veio. */
export function frameFontCss(fontFamily: string): Promise<string> {
  const known = ready.get(fontFamily);
  if (known) return known;
  const load = (async () => {
    if (typeof CSSFontFaceRule === "undefined") return "";
    for (const family of fontFamily.split(",").map(unquoted)) {
      const faces = [...document.styleSheets].flatMap((sheet) => sheetFaces(sheet, family));
      if (faces.length) return (await Promise.all(faces.map(embed))).join("\n");
    }
    return "";
  })().catch(() => {
    // Tenta de novo no próximo painel; até lá, vale a fonte do sistema.
    ready.delete(fontFamily);
    return "";
  });
  ready.set(fontFamily, load);
  return load;
}
