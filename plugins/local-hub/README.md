# Local Hub

Liga as sugestões do Local Hub na janela Serviços: sobe vários fronts juntos pelo proxy do usuário. Só sugere; nada é salvo nem executado sem o usuário.

Este é um plugin **ponte** (ADR 0065): o código da integração está no daemon do agent-vision, e instalar e aprovar
este pacote é o que a liga no Linux. Desligar o plugin desliga a integração. O pacote não recebe credenciais, não
roda comandos e não abre rede; o daemon só atende a cópia idêntica à do catálogo oficial. No Windows, sem sandbox
para plugins, a integração continua nativa.

Precisa de uma pasta do Local Hub (`src/index.js` e `local-hub.config.json`), escolhida em Configurações → Serviços.

Veja docs/guias/servicos.md no repositório do agent-vision.
