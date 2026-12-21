---
id: pre-requisitos
title_en: Requirements
category: automation
order: 55
icon: PackageCheck
keywords: [pré-requisitos, programas, instalar, requirements, install, programs]
---

# Pré-requisitos

Uma skill ou um workflow pode dizer de quais programas precisa na máquina, como o `postman` ou o `gh`. Antes de rodar,
o app confere e mostra o que falta, com o comando para instalar e o link do guia. O porquê do desenho está na
[ADR 0060](../contribuir/decisoes/0060-pre-requisitos-de-skills-e-workflows.md).

## Onde aparece

- **No formulário de rodar um workflow:** os programas do workflow e das skills dos passos dele.
- **Na conversa nova de uma etapa do chamado:** os das skills obrigatórias da etapa.

Os instalados viram uma linha só ("Instalados: gh, az"). Cada um que falta mostra quem pede, para que serve, o comando para
copiar e o guia. **Conferir de novo** procura outra vez, depois de você instalar.

Faltar um programa **avisa, mas não bloqueia**: o agent pode conseguir de outro jeito, e você decide.

## Declarar numa skill

Crie o arquivo `requires.yaml` na pasta da skill, ao lado do `SKILL.md`. As CLIs ignoram esse arquivo.

```yaml
- program: postman
  why: Roda as coleções da pasta do chamado.
  docs: https://learning.postman.com/docs/postman-cli/postman-cli-installation/
  install:
    linux: curl -o- "https://dl-cli.pstmn.io/install/linux64.sh" | sh
    windows: powershell.exe -NoProfile -InputFormat None -ExecutionPolicy AllSigned -Command "[System.Net.ServicePointManager]::SecurityProtocol = 3072; iex ((New-Object System.Net.WebClient).DownloadString('https://dl-cli.pstmn.io/install/win64.ps1'))"
```

## Declarar num workflow

O mesmo formato, no campo `requires` do topo do YAML ([referência](../referencia/workflows.md)):

```yaml
version: 3
name: validar-api
requires:
  - program: postman
    why: Roda a coleção.
    install: { all: npm install -g postman-cli }
steps:
  - ...
```

## Os campos

| Campo | Obrigatório | O que é |
| --- | --- | --- |
| `program` | sim | O nome no `PATH`, sem caminho nem argumentos (letras, dígitos, `.`, `_`, `+`, `-`; até 64) |
| `why` | não | Para que serve, numa frase |
| `docs` | não | O guia de instalação, com `https://` |
| `install` | não | O comando por sistema: `linux`, `windows`, `macos` ou `all` (qualquer um) |

Até 16 programas por skill ou workflow.

## O que o app faz e não faz

- **Só procura o nome no `PATH`** da máquina do daemon. Não roda o programa nem confere a versão.
- **Nunca roda o comando de instalação.** Ele é texto do autor, para você ler e copiar. Num workflow do projeto, o texto veio
  do repositório: confira antes de rodar.
- Um programa instalado fora do `PATH` do daemon (por exemplo, numa pasta que só o seu terminal conhece) aparece como
  faltando. Ponha a pasta no `PATH` da sessão ou reinicie o app depois de instalar.
