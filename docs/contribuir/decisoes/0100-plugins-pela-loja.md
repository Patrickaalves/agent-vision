# 0100. A loja entrega plugins, e o registro de sempre os instala e aprova

- **Status:** aceita
- **Data:** 2026-12-31

## Contexto

Os plugins oficiais em pasta ([My TODO](../../../plugins/todo/README.md) e [Excalidraw](../../../plugins/excalidraw/README.md)) vão dentro do
binário do daemon. Corrigir um deles pede uma versão do app, e o Excalidraw sozinho tem 8 MB. A [loja](0099-loja-com-catalogo-assinado.md)
já tem um catálogo assinado, mas só entregava aparência, que não executa nada.

## Decisão

- **A loja só entrega os arquivos.** O plugin vai para a mesma pasta de antes, e quem o instala, aprova e roda continua sendo o registro e o
  hospedeiro ([0011](0011-plugins-fora-do-processo-e-identidades.md)). Não há um segundo lugar para plugins nem uma segunda aprovação.
- **Instalar nunca liga.** O app abre a aprovação logo depois de instalar, e fechá-la deixa o plugin desligado.
- **O que ele pede aparece antes de baixar.** O índice assinado leva rede, permissões na API, autonomia e comando, tirados do `plugin.toml`. Ao
  receber o pacote, o daemon confere que o manifesto pede o mesmo e recusa se não pedir. Um pedido que esta versão do app não conhece tira o
  pacote da lista.
- **Um plugin vem sozinho no pacote e não tem prévia.** Experimentar rodaria o código antes da aprovação.
- **Atualizar é sempre um clique**, mesmo com **Atualizar sozinho** ligado, que vale só para aparência. A troca é com o processo parado e leva a
  `data/` e a configuração. A aprovação passa adiante só se a versão nova pede o mesmo.
- **No Windows, onde não há sandbox** ([0027](0027-linux-e-windows-nativos.md)), cada versão baixada pede a confiança de novo.
- **A loja só troca o que ela, ou o app, instalou.** O registro da loja guarda o resumo da pasta. Mudou um byte, a pasta é de quem mexeu.
- **Retirado do ar, o plugin desliga** na consulta seguinte à loja, e ligar de novo é recusado com o motivo. Nada é apagado.
- **Quem já tem um deles não percebe a troca.** O daemon reconhece pelo resumo o pacote que veio com o app, e a loja o atualiza no lugar.

## Consequências

- Por enquanto há dois caminhos: o que a loja oferece some da lista dos que vêm com o app. Quando o catálogo estiver publicado, a pasta `plugins/` sai do
  binário e só a loja os entrega. O código, os testes e a tela do Excalidraw já ficam no
  [agent-vision-store](https://github.com/pedroluizmossi/agent-vision-store).
- Na subida, o daemon não troca mais pelo do binário o plugin que a loja instalou.
- O comando começa por um interpretador do sistema. Plugin com binário próprio pediria um pacote por sistema, que a loja ainda não tem.
- Os oficiais compilados (GitHub, Azure DevOps e os outros) continuam no app: eles rodam no processo do daemon, e a loja não os troca.
