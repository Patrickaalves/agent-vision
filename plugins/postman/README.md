# Postman

Liga o conector Postman de Ambientes: roda as coleções do chamado pela CLI `postman`, sempre por clique do usuário. O token vem do cofre e nunca vai no argv.

Este é um plugin **ponte** (ADR 0065): o código da integração está no daemon do agent-vision, e instalar e aprovar
este pacote é o que a liga no Linux. Desligar o plugin desliga a integração. O pacote não recebe credenciais, não
roda comandos e não abre rede; o daemon só atende a cópia idêntica à do catálogo oficial. No Windows, sem sandbox
para plugins, a integração continua nativa.

Precisa da CLI `postman` instalada. O token fica no cofre do agent-vision.

Veja docs/guias/app/chamados.md no repositório do agent-vision.
