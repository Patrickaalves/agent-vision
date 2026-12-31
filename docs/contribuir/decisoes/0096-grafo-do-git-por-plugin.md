# 0096. Grafo do git por plugin, só de leitura

- **Estado:** aceita e implementada
- **Data:** 2026-12-30
- Segue a [0095](0095-explorador-de-arquivos-por-plugin.md) e mantém a [0004](0004-libgit2-em-vez-do-binario-git.md).

## Contexto

Faltava ver o histórico como no Source Control do VS Code: as branches, os merges e o que mudou. A rota de commits dava só uma lista reta.
O plugin roda isolado e não alcança a pasta do projeto, então alguém tem de ler o repositório por ele.

## Decisão

1. **A tela e as trilhas ficam num plugin oficial.** O daemon ganha duas leituras que servem a qualquer cliente: o histórico com os pais e
   as branches, e os arquivos de um commit.
2. **O histórico tem um resumo das pontas** (`tips`). O cliente devolve o último que viu, e o daemon só percorre os commits se uma branch,
   uma tag ou o HEAD mudou.
3. **Sem escopo novo.** O histórico é de `projects:read`, como os commits. Os nomes dos arquivos de um commit são de `files:read`.
4. **Só leitura.** A 0004 impede o daemon de rodar o binário `git`, porque ele executa o que está na configuração do repositório, e os
   agents a editam. Um commit pela libgit2 não rodaria os hooks (commitlint, husky) nem assinaria, sem que a pessoa notasse.

## Alternativas descartadas

- **Calcular as trilhas no daemon.** É escolha de desenho, e cada tela pode querer outra.
- **Rodar o `git` dentro do sandbox do plugin.** Exigiria montar a pasta do projeto nele, com o conteúdo inteiro.

## Consequências

- Commit, push e pull seguem no terminal ou com o agent.
- Percorrer o histórico em ordem de grafo lê todos os commits das pontas pedidas, mesmo para mostrar 100. O resumo evita repetir isso.
