# GitHub

Liga a integração com o GitHub: issues, estado dos repositórios, pull requests das tarefas e do bot de documentação pela CLI `gh` com o login do usuário. O daemon roda a CLI; o plugin só liga.

Este é um plugin **ponte** (ADR 0062): o código da integração está no daemon do agent-vision, e instalar e aprovar
este pacote é o que a liga no Linux. Desligar o plugin desliga a integração. O pacote não recebe credenciais, não
roda comandos e não abre rede; o daemon só atende a cópia idêntica à do catálogo oficial. No Windows, sem sandbox
para plugins, a integração continua nativa.

Precisa da CLI `gh` com o login feito (`gh auth login`). Também liga o `gh` da esteira em Ambientes.

Veja docs/guias/integracoes/github.md no repositório do agent-vision.
