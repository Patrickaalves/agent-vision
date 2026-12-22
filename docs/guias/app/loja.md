---
id: loja
title_en: App store
category: automation
order: 65
icon: Store
routes: ["/apps", "/app-screens", "/app-screens/$source/$app/$screen"]
keywords: [apps, loja, catálogo, telas, store, catalog, screens]
---

# Loja de apps e telas de apps

A tela **Apps** (`#/apps`) instala apps declarativos: pacotes que trazem skills, presets, modelos de tarefa,
conexões, workflows, guias de ferramenta e telas. Um app não executa código: cada item vira algo que o
agent-vision já tem, e nada liga sozinho. As regras estão na [ADR 0055](../../contribuir/decisoes/0055-loja-de-apps.md)
e as rotas em [API REST](../../referencia/api-rest.md).

## Descobrir

O catálogo junta todas as fontes. Dá para buscar (id, resumo e etiquetas), filtrar por tipo de item, fonte e
confiança (só fontes confiáveis e a oficial), ordenar por relevância, nome ou fonte e trocar entre cartões e lista
(a escolha fica guardada). A linha de cima diz quantos apps vieram de quantas fontes, quantas fontes vieram do cache
e quando foram lidas. Pacotes (apps com o item `bundle`) aparecem à parte.

Cada cartão mostra a fonte, o nível de confiança, se veio do cache, a versão instalada e o selo de versão nova. Uma
fonte que não respondeu aparece em vermelho, sem derrubar as outras. O botão de recarregar pergunta às fontes de
novo, mesmo dentro do prazo do cache.

## Detalhe e plano

O detalhe traz as abas **Sobre**, **O que vem** (cada item e o que ele vira), **O que pede**, **Dependências**,
**Versões** e **Origem** (fonte e SHA-256 de cada arquivo). Em **O que pede**, o que o agent-vision garante (teto
de autonomia, conexão desligada, workflow com aprovação) fica separado do que o app só declara (pastas, comandos,
rede, escritas fora daqui), e os segredos aparecem só pelo nome, com quem usa cada um.

Instalar abre o plano: o que vem, o que pede, os valores de `config` e o aviso dos workflows que vão pedir
aprovação. O botão só libera com o id do app digitado, e o daemon confere o plano de novo antes de gravar.

## Instalados

A lista diz o estado de cada app diante do catálogo: em dia, com versão nova, fora do catálogo ou sem conferir
(fonte que não respondeu). **Atualizar…** abre o plano da versão nova: a versão instalada sai (o que você editou
fica) e a nova entra, com o mesmo id digitado. Se você editou um objeto que a versão nova traz de novo com o mesmo
nome, o plano avisa e pede para resolver antes. **Remover** pede confirmação e lista o que o app criou; o resumo
diz o que ficou porque você editou. O que cada app criou abre numa lista recolhida.

## Fontes

Cada fonte mostra quantos apps trouxe, quando foi lida, se veio do cache e se não respondeu. **Ler agora** relê só
aquela fonte. Confiar numa fonte pede o nome digitado e explica que só muda o selo e o filtro: não aprova nada.

## Publicar

A aba **Publicar** faz o empacotar local:

- **Empacotar um app**: escolha skills da biblioteca, presets, modelos de tarefa e workflows globais, dê id, versão,
  nome e resumo. O app vai para a loja local, em `<dados>/apps/local`, com o `index.yaml` refeito. Versão
  empacotada não é reescrita. Conexões não entram (a credencial é deste computador). Depois, **Adicionar a loja local
  como fonte** faz o app aparecer em Descobrir, para instalar em outra máquina ou testar o plano.
- **Conferir um app.yaml**: cole um manifesto e veja os problemas, com linha e como consertar.
- **Prévia de tela**: cole uma tela e veja como ela fica, com os hosts que o app declararia.

## Telas de apps

O botão **Telas de apps**, no alto da Loja (`#/app-screens`), lista as telas que os apps instalados trazem, agrupadas por app.
Uma tela que não passa na leitura aparece com o motivo e não abre. A moldura mostra o app, a versão, a confiança,
as outras telas do mesmo app e o que a tela pode fazer.

Uma tela é um arquivo `agent-vision/screen@1` do item `screen` do app:

```yaml
schema: agent-vision/screen@1
id: inicio
title: Início
summary: O que o app instalou e como usar
order: 10
data:
  repos: [{ nome: api }, { nome: web }]
body:
  - notice: { tone: info, text: "Versão {{app.version}} instalada." }
  - section:
      title: Primeiros passos
      body:
        - steps: { items: [{ text: Entre no GitHub, copy: gh auth login }] }
  - table: { rows: data.repos, columns: [{ title: Repositório, value: "{{row.nome}}" }] }
  - kv: { rows: [{ label: Organização, value: "{{config.org}}", when: config.org }] }
  - link: { label: Abrir o GitHub, url: https://github.com/acme }
  - open: { label: Abrir o revisor, item: preset/revisor }
  - items: { title: O que veio }
```

Os componentes são `section`, `tabs`, `notice`, `text`, `steps`, `kv`, `table`, `copy`, `link`, `open`, `items` e
`config`. Regras:

- **A tela só mostra.** Nada roda comando, lê arquivo ou chama a rede. Os dados são os do próprio arquivo (`data`),
  o registro do app (`app`), os valores de `config` informados na instalação e, numa tabela, a linha (`row`).
- **Sem HTML, script ou estilo.** Todo texto aparece como texto. `{{caminho}}` só interpola um valor; condição
  (`when`) só aceita `caminho`, `!caminho`, `caminho == 'x'` e `caminho != 'x'`.
- **Link só `https://` para um host de `permissions.network` do app**, com o endereço escrito por inteiro.
- **`open` só abre um objeto que o próprio app criou** (preset, modelo, skill, conexão ou workflow).
- Componente ou campo desconhecido recusa a tela inteira, no plano e em cada abertura.
