---
id: niveis-de-modelo
title_en: Model levels
category: automation
order: 45
icon: SlidersHorizontal
keywords: [níveis, modelos, leve, médio, forte, levels, models, light, standard, strong]
---

# Níveis de modelo

Um modelo forte decide, e modelos baratos executam. Para isso, o trabalho pede um **nível**, e você diz num lugar só quem
atende cada um.

| Nível | No YAML | Para que serve | Padrão |
| --- | --- | --- | --- |
| Leve | `light` | Escrever Markdown, resumir, extrair dados, mudança pequena já descrita em detalhe | Claude Code, `haiku` |
| Médio | `standard` | Implementar um plano pronto, escrever testes, revisão comum | Claude Code, `sonnet` |
| Forte | `strong` | Achar a causa, planejar, dividir o trabalho, revisar o que é arriscado | Claude Code, `opus` |

## Configurar

Em **Configurações → Agents e modelos → Níveis de modelo**, escolha a CLI, o modelo e o esforço de cada um. Para usar modelos do
OpenCode no nível leve, por exemplo, escolha **Oh My Pi** e um modelo dele. A mudança vale para o que ainda não começou.

## Onde o nível vale

- **Nos workflows:** `level: light` no passo, no lugar de `agent` e `model`. Os modelos prontos já usam níveis. Campo na
  [referência](../referencia/workflows.md#passo-agent).
- **Na delegação:** um agent que divide o trabalho vê os níveis em `list_agents` e passa `level` ao `delegate`
  ([orquestração](orquestracao.md)).

## Coordenar e distribuir

O modelo pronto **Coordenar e distribuir** é o caminho mais comum: o forte lê o projeto e divide o pedido em tarefas, cada
uma com o menor nível que dá conta; você confere a divisão; cada tarefa roda no nível dela; o forte revisa no fim.

```yaml
- id: executar
  level: "{{ item.level }}"
  for_each: "{{ steps.dividir.json.tarefas }}"
  max_items: 12
  permission: edit
  prompt: |
    {{ item.pedido }}
```

Há também **Escrever um documento com modelo leve** e **Analisar no nível que você escolher**. Para outro formato, use
[Pedir para a IA](workflows.md#pedir-para-a-ia).

## O que ajuda a economizar

- Um pedido claro deixa a execução barata: peça ao passo forte que decida tudo e descreva o que fazer em cada arquivo.
- Só rodar um comando (testes, build) é um passo `run`, que não gasta modelo.
- Se o leve erra com frequência num tipo de tarefa, suba só aquele passo.

O custo de cada passo aparece na tarefa dele e em [Uso](app/uso.md).
