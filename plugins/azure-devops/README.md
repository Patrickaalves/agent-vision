# Azure DevOps

Liga a integração com o Azure DevOps: work items do quadro, comentários e estados pela CLI `az` com o login do usuário. O daemon roda a CLI; o plugin só liga.

Este é um plugin **ponte** (ADR 0062): o código da integração está no daemon do agent-vision, e instalar e aprovar
este pacote é o que a liga no Linux. Desligar o plugin desliga a integração. O pacote não recebe credenciais, não
roda comandos e não abre rede; o daemon só atende a cópia idêntica à do catálogo oficial. No Windows, sem sandbox
para plugins, a integração continua nativa.

Precisa da CLI `az` com a extensão `azure-devops` e o login feito (`az login`). O board e o time ficam em Configurações → Integrações.

Veja docs/guias/integracoes/azure-devops.md no repositório do agent-vision.
