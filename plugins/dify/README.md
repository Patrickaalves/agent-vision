# Dify

Liga a integração com o Dify: apps como ferramentas dos agents, passos `dify` dos workflows e gatilhos de entrada. O daemon fala com o Dify com as chaves do cofre; o plugin só liga.

Este é um plugin **ponte** (ADR 0065): o código da integração está no daemon do agent-vision, e instalar e aprovar
este pacote é o que a liga no Linux. Desligar o plugin desliga a integração. O pacote não recebe credenciais, não
roda comandos e não abre rede; o daemon só atende a cópia idêntica à do catálogo oficial. No Windows, sem sandbox
para plugins, a integração continua nativa.

Precisa de um Dify alcançável e do endereço e das chaves na tela Dify (as chaves ficam no cofre).

Veja docs/guias/integracoes/dify.md no repositório do agent-vision.
