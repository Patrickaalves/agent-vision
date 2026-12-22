# 0061. Níveis de modelo e workflow escrito pela IA

- **Estado:** aceita
- **Data:** 2026-12-17

## Contexto

Um dos principais usos dos workflows é gastar menos: um modelo forte analisa e decide, e modelos baratos executam. Dava
para fazer, escrevendo CLI e modelo em cada passo. Só que cada workflow ficava preso aos modelos de quem o escreveu, e
trocar o modelo barato pedia mexer em todos. O coordenador que divide o trabalho também não tinha como saber qual era
o barato.

Escrever o YAML é outra barreira. Pedir a um agent já existia, mas o pedido citava três CLIs e não contava o que havia
na máquina: skills, presets, apps, segredos.

## Decisão

**Nível** é o que o trabalho pede: `light`, `standard` ou `strong`. O usuário diz num lugar só que CLI, modelo e esforço
atendem cada um. O nível vale no passo do workflow (fixo, ou vindo de um valor da execução, como `{{ item.level }}`) e no
`delegate`; `list_agents` mostra os três com a explicação de quando usar.

- São três, e não uma lista livre: quem escolhe é muitas vezes um modelo, e nomes fixos com significado são mais fáceis
  de acertar que os de cada usuário. O caso fora disso continua com `agent` e `model`.
- `level` e `agent`/`model` no mesmo passo são erro. Aceitar os dois esconderia qual vale.
- O nível vira CLI e modelo na abertura da tarefa. Mudar a configuração vale para os passos que ainda não abriram, e o
  resumo da aprovação mostra o nível com quem o atende naquele momento.
- O padrão são os três tamanhos do Claude Code, para funcionar sem configurar nada.

**Pedir para a IA** é um job que monta o pedido com o formato inteiro (a própria referência de `docs/`, embutida no
binário), exemplos e o catálogo da máquina. O YAML volta validado; com erro, o modelo recebe a lista e tenta de novo, até
três vezes. O resultado é um rascunho na tela: salvar, aprovar e rodar continuam com o usuário.

**Nível e desfecho se completam.** O nível escolhe quem atende antes da execução; o desfecho das entregas
([0044](0044-verificacao-por-execucao-e-desfechos.md)) mede depois, por CLI e modelo, o que foi aceito, devolvido ou
reaberto. A tabela de entregas é o que o usuário olha para decidir se o modelo de um nível dá conta, e mudar quem atende o
nível é dele. Como na 0044, nada troca o modelo de um nível sozinho pelos números.

## Alternativas

- **Um preset por nível:** recusada. O preset já diz o papel (instruções, autonomia, skills); juntar o modelo a ele
  multiplicaria presets. Um passo pode ter os dois: o nível dá o modelo e o preset, o papel.
- **Escolher o modelo sozinho pelo preço:** recusada. Preço não diz se o modelo dá conta, e o usuário tem planos e
  cotas que o preço por token não mostra.
- **A IA salvar e rodar direto:** recusada. Um workflow pode editar arquivos e rodar comandos.

## Consequências

- Um workflow compartilhado roda com os modelos de quem o recebe.
- O pedido à IA é grande (o formato inteiro). Em troca, há uma só descrição do formato para manter.
- Skills e descrições de terceiros entram no pedido como dados, uma linha cada.
