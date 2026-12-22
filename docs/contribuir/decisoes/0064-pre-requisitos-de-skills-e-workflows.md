# 0064. Pré-requisitos de skills e workflows

- **Estado:** aceita
- **Data:** 2026-12-18

## Contexto

Skills e workflows usam programas da máquina: `postman` para as coleções, `gh` e `az` para os itens, `argocd` para os
ambientes. Quando um falta, a tarefa só descobre no meio, gasta tempo e às vezes termina pela metade. A pessoa precisa saber
antes, e saber como instalar.

A loja já tinha o item `tool` (programa, sonda de versão e guia), mas ele só vale para apps da loja, e nada conferia se o
programa estava instalado.

## Decisão

- A skill declara os programas no arquivo `requires.yaml` da pasta dela; o workflow, no campo `requires` do topo. O formato
  é o mesmo: `program`, `why`, `docs` e `install` por sistema.
- `POST /api/requirements/check` recebe skills e workflows e devolve cada programa, se está no `PATH`, quem pede e a
  instrução para o sistema do daemon. O workflow traz também as skills dos passos.
- A tela mostra o quadro **Pré-requisitos** no formulário de rodar um workflow e na conversa nova de uma etapa do chamado.

## Regras

- **Conferir é só procurar no `PATH`.** Nada é executado: nem o programa, nem o comando de instalação. Por isso o programa
  é só um nome, nunca caminho.
- **A instrução é texto do autor.** A tela diz isso e oferece copiar; não há botão de instalar.
- **Faltar avisa, não bloqueia.** O agent pode conseguir de outro jeito, como já acontece hoje.
- A rota é só do token mestre: ela diz o que está instalado na máquina.

## Alternativas descartadas

- **Campo no cabeçalho do `SKILL.md`:** o formato é das CLIs, e um campo a mais pode ser recusado por elas ou pelos
  validadores de skill. Um arquivo à parte é ignorado.
- **Instalar com um clique:** o daemon rodaria um comando escrito por terceiros, às vezes vindo de um repositório. Copiar e
  rodar fica com a pessoa.
- **Sonda de versão:** exigiria executar o programa. Fica para quando a loja e este recurso dividirem a mesma lista de sondas.
- **Reaproveitar o item `tool` da loja:** ele vive dentro de um app; skill e workflow avulsos não têm onde guardá-lo.
