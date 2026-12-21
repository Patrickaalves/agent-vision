# 0055. Chamados por etapas

- **Estado:** aceita
- **Data:** 2026-12-17

## Contexto

Um chamado passa por análise, preparação do ambiente, desenvolvimento, revisão e deploy. O quadro mostra o estado do
trabalho dos agents, não em que ponto desse caminho o chamado está. Quem já trabalha assim guarda uma pasta por
chamado, com o resumo, as evidências e a resposta, fora do app.

## Decisão

O **chamado** é um cadastro próprio, com uma pasta, itens da fonte ligados e uma etapa. As etapas, os passos e a pasta
raiz são configuração do usuário; o que vem no código é um processo genérico, sem nome de time ou ferramenta.

- Só o usuário muda a etapa. Avançar com passo em aberto é recusado com a lista do que falta, e ele pode confirmar.
- Um passo pode ter um arquivo: se ele existe na pasta, o passo está cumprido. Os outros são marcados à mão.
- A pasta é só leitura. O daemon só cria a pasta de um chamado novo; importar e apagar não mexem em arquivos.
- As rotas são só do token mestre.

Nem todo trabalho nasce de um item da fonte. O **tipo** (chamado, análise, PoC, ADR; também configuração) diz por quais
etapas o trabalho passa e quais passos valem. Os itens são opcionais.

**O contexto passa de uma etapa para a outra por código**, sem chamar modelo: cada conversa nova recebe os dados do
chamado, os passos em aberto, os arquivos da pasta, a última resposta de cada execução anterior e o que a memória achou
de parecido. O que veio de execuções e da memória vai marcado como histórico, não como instrução.

- **Conversa:** uma tarefa comum de chat (`chat_kind` `case`), na pasta do chamado ou na de um projeto cadastrado.
- **Workflow:** recebe o mesmo contexto numa entrada. Os modelos por etapa são ponto de partida: usar um cria a cópia do
  usuário na biblioteca global. O passo que recebe a pasta de um chamado numa entrada lê e grava nela.
- **App do Dify:** a saída fica guardada no chamado, porque o daemon não a guarda em outro lugar.
- **ai-memory:** uma página por chamado, reescrita a cada etapa e a cada resposta, sempre num projeto dito por nome. A
  pasta dos chamados não costuma ser um repositório, e sem o nome o servidor gravaria no último projeto ativo.
- **Skills obrigatórias** (da etapa e do passo de workflow): além de entregues, o agent é mandado carregá-las antes de
  começar. Se falta uma na biblioteca, nada começa.

## Consequências

- A pasta segue legível fora do app, e o que um agent grava nela aparece no quadro sem integração.
- O quadro relê as pastas a cada consulta, com teto de profundidade e de entradas.
- Uma etapa com chamado dentro não pode ser tirada do processo.
- O contexto tem teto: de um trabalho com muitas execuções, só as mais novas seguem para a próxima conversa.
- Com o ai-memory fora do ar, o trabalho segue, e a tela diz que a página não foi gravada.

## Alternativas descartadas

- **Item planejado com etapas:** ele pertence a um projeto só, e um chamado costuma tocar mais de um repositório, ou
  nenhum. O estado dele também sai das execuções, não de uma escolha.
- **Etapa deduzida dos arquivos:** serve de sugestão na importação, mas erra quando o trabalho volta uma etapa.
- **Um modelo resumindo cada etapa:** custa a cada mudança e pode perder o que importa. A última resposta de cada
  conversa já é pedida no formato "o que foi concluído e o que falta".
- **Uma conversa só para o chamado inteiro:** cresce até a CLI compactar, e prende todas as etapas ao mesmo agent.
- **Agent que move o cartão:** a etapa deixaria de dizer o que o usuário conferiu.
