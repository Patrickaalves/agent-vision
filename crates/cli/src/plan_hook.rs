//! O gancho `PreInvocation` das tarefas do Antigravity, que o daemon grava na pasta do MCP: antes de cada chamada ao modelo,
//! pergunta ao daemon se é hora do lembrete do plano (`av_core::plan_reminder`) e, se for, o entrega como uma mensagem de
//! sistema do histórico. O endereço e o token vêm do ambiente da tarefa. Uma falha não altera o turno: sai `{}`, e o modelo
//! nunca espera mais que [`PATIENCE`].

use std::io::Read;
use std::time::Duration;

use serde_json::{Value, json};

/// Quanto a chamada ao modelo pode esperar o daemon, que responde em milissegundos. O lembrete perdido volta mais tarde.
const PATIENCE: Duration = Duration::from_millis(500);

pub async fn run() {
    let mut input = String::new();
    let _ = std::io::stdin().lock().take(1024 * 1024).read_to_string(&mut input);
    println!("{}", output(if from_main(&input) { reminder().await } else { None }));
}

/// O pedido é do agent da conversa: a CLI chama os ganchos também nos subagents, e o plano não é deles.
fn from_main(input: &str) -> bool {
    let Ok(input) = serde_json::from_str::<Value>(input) else { return false };
    input["conversationId"].as_str().is_some_and(|id| input["rootConversationId"].as_str().is_none_or(|root| root.is_empty() || root == id))
}

async fn reminder() -> Option<String> {
    let url = crate::mcp::task_url(&std::env::var(av_core::orchestration::OMP_URL_ENV).ok()?).ok()?;
    let token = std::env::var(av_core::adapters::MCP_TOKEN_ENV).ok()?;
    ask(url, &token).await
}

async fn ask(url: reqwest::Url, token: &str) -> Option<String> {
    // `task_url` só aceita endereço desta máquina.
    let http = crate::client::http_builder("localhost").timeout(PATIENCE).build().ok()?;
    let reply = http.post(format!("{url}/plan")).bearer_auth(token).json(&json!({})).send().await.ok()?;
    let reply: Value = reply.error_for_status().ok()?.json().await.ok()?;
    reply["hookSpecificOutput"]["additionalContext"].as_str().map(str::to_owned)
}

fn output(reminder: Option<String>) -> Value {
    match reminder {
        Some(text) => json!({ "injectSteps": [{ "systemMessage": { "systemMessage": text } }] }),
        None => json!({}),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn so_o_agent_da_conversa_pergunta() {
        // Campos do `agy` 1.6.7.
        let input = |id: &str| format!(r#"{{"conversationId":"{id}","rootConversationId":"c1","invocationNum":2,"hookEventName":"PreInvocation"}}"#);
        assert!(from_main(&input("c1")));
        assert!(!from_main(&input("c2")), "subagent");
        assert!(from_main(r#"{"conversationId":"c1"}"#));
        assert!(!from_main("") && !from_main("{}"));
    }

    /// Um daemon de mentira: atende uma conexão e manda `reply` (nada: aceita e se cala).
    async fn ask_daemon(reply: Option<&'static str>) -> (Option<String>, Duration) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = crate::mcp::task_url(&format!("http://{}/mcp/t", listener.local_addr().unwrap())).unwrap();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let _ = socket.read(&mut [0; 4096]).await;
            let Some(reply) = reply else { return std::future::pending().await };
            let _ = socket.write_all(reply.as_bytes()).await;
        });
        let started = std::time::Instant::now();
        let said = ask(url, "token").await;
        server.abort();
        (said, started.elapsed())
    }

    #[tokio::test]
    async fn o_daemon_fora_do_ar_lento_ou_recusando_nao_segura_o_turno() {
        let ok = "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\nconnection: close\r\n\r\n{\"hookSpecificOutput\":{\"additionalContext\":\"plano\"}}";
        assert_eq!(ask_daemon(Some(ok)).await.0.as_deref(), Some("plano"));
        for reply in ["HTTP/1.1 401 Unauthorized\r\nconnection: close\r\n\r\n{}", "HTTP/1.1 200 OK\r\nconnection: close\r\n\r\n", "HTTP/1.1 200 OK\r\nconnection: close\r\n\r\nnada"] {
            assert_eq!(ask_daemon(Some(reply)).await.0, None, "{reply}");
        }
        let (said, waited) = ask_daemon(None).await;
        assert!(said.is_none() && waited < PATIENCE * 3, "{waited:?}");

        let free = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
        let started = std::time::Instant::now();
        assert_eq!(ask(crate::mcp::task_url(&format!("http://{free}/mcp/t")).unwrap(), "token").await, None);
        assert!(started.elapsed() < PATIENCE * 3, "{:?}", started.elapsed());
    }

    #[test]
    fn o_lembrete_vai_como_mensagem_de_sistema() {
        assert_eq!(output(None).to_string(), "{}");
        assert_eq!(output(Some("plano".into())), json!({ "injectSteps": [{ "systemMessage": { "systemMessage": "plano" } }] }));
    }
}
