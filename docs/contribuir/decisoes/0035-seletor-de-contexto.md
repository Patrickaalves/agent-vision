# 0035. Fontes do seletor de contexto da conversa

- **Data:** 2026-12-12
- **Estado:** proposta

## Contexto

O mesmo menu de `@` atende à conversa e a campos como as instruções de uma delegação. Escolher
um arquivo insere uma referência na posição do cursor. Escolher um bot muda quem recebe a mensagem
e só faz sentido nos campos que aceitam pedidos a bots. Ao acrescentar pastas, queremos reaproveitar
a inserção de caminhos sem repetir em cada tela as regras de busca de cada fonte.

## Decisão

Registrar as fontes no app. Cada fonte define quais opções oferece para a consulta e o que a escolha
significa. O seletor cuida da apresentação e da navegação. Os campos informam os recursos disponíveis
e tratam a escolha conforme o efeito dela. Uma fonte que insere um caminho reutiliza o mesmo tratamento
de arquivos, inclusive a posição do cursor.

Arquivos e pastas compartilham o índice do projeto. O app deriva as pastas dos caminhos já disponíveis
e só insere texto. A escolha de um bot continua passando pelo fluxo de pedidos da conversa.

## Consequências

Uma nova fonte com efeito já conhecido pode ser testada isoladamente e registrada sem mudar cada campo.
Um novo efeito, como anexar uma parte do histórico de outra tarefa, exige decidir quais campos o aceitam
e como o daemon autoriza e limita a leitura. Exibir uma sugestão no menu não concede acesso aos dados.
