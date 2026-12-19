use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{collections::HashMap, sync::{Arc, Mutex}, time::Duration};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::{connect_async, tungstenite::Message};
use url::Url;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaConfig {
    pub url: String,
    #[serde(default)]
    pub token: String,
    #[serde(default)]
    pub player_id: Option<String>,
}

fn load_config(dir: &std::path::Path) -> Result<MaConfig, String> {
    let data = std::fs::read_to_string(dir.join("config.json")).map_err(|_| "Lecture de config.json impossible")?;
    let mut config: MaConfig = serde_json::from_str(&data).map_err(|_| "config.json invalide")?;
    config.token = config.token.trim().to_owned();
    Ok(config)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MaStatus {
    pub state: String,
    pub player_id: Option<String>,
}

type Notify = Arc<dyn Fn(&str, Value) + Send + Sync>;
type Reply = oneshot::Sender<Result<Value, String>>;
struct Request { command: String, args: Map<String, Value>, reply: Reply }
struct Session { sender: mpsc::Sender<Request>, task: tokio::task::JoinHandle<()> }

pub struct MaClient {
    session: Mutex<Option<Session>>,
    status: Arc<Mutex<MaStatus>>,
    notify: Notify,
}

fn websocket_url(input: &str) -> Result<String, String> {
    let mut url = Url::parse(input).map_err(|_| "URL invalide".to_string())?;
    if !url.username().is_empty() || url.password().is_some() || url.query().is_some() || url.fragment().is_some() {
        return Err("URL avec identifiants, paramètres ou fragment interdite".into());
    }
    let scheme = match url.scheme() { "http" | "ws" => "ws", "https" | "wss" => "wss", _ => return Err("Schéma URL invalide".into()) };
    url.set_scheme(scheme).map_err(|_| "Schéma URL invalide")?;
    let path = url.path().trim_end_matches('/');
    let path = if path.ends_with("/ws") { path.to_owned() } else { format!("{path}/ws") };
    url.set_path(&path);
    Ok(url.into())
}

impl MaClient {
    pub fn new(notify: impl Fn(&str, Value) + Send + Sync + 'static) -> Self {
        Self { session: Mutex::new(None), status: Arc::new(Mutex::new(MaStatus { state: "disconnected".into(), player_id: None })), notify: Arc::new(notify) }
    }

    pub fn connect(&self, config: MaConfig) -> Result<(), String> {
        let url = websocket_url(&config.url)?;
        if config.token.trim().is_empty() { return Err("Token requis".into()); }
        let mut session = self.session.lock().unwrap();
        if let Some(old) = session.take() { old.task.abort(); }
        let (sender, receiver) = mpsc::channel(64);
        set_status(&self.status, &self.notify, "connecting", config.player_id.as_deref());
        let task = tokio::spawn(run(url, config, receiver, self.status.clone(), self.notify.clone()));
        *session = Some(Session { sender, task });
        Ok(())
    }

    pub fn disconnect(&self) {
        let mut session = self.session.lock().unwrap();
        if let Some(old) = session.take() { old.task.abort(); }
        eprintln!("Music Assistant : déconnexion demandée");
        set_status(&self.status, &self.notify, "disconnected", None);
    }

    pub fn status(&self) -> MaStatus { self.status.lock().unwrap().clone() }

    pub async fn command(&self, command: String, args: Map<String, Value>) -> Result<Value, String> {
        if command.is_empty() || command == "auth" { eprintln!("Music Assistant : commande interdite ou vide"); return Err("Commande interdite ou vide".into()); }
        let sender = self.session.lock().unwrap().as_ref().map(|s| s.sender.clone()).ok_or("Non connecté")?;
        let (reply, result) = oneshot::channel();
        sender.try_send(Request { command, args, reply }).map_err(|_| "Connexion indisponible ou file pleine")?;
        tokio::time::timeout(Duration::from_secs(30), result).await.map_err(|_| { eprintln!("Music Assistant : délai de commande dépassé"); "Délai de commande dépassé" })?.map_err(|_| "Connexion interrompue")?
    }
}

fn set_status(status: &Mutex<MaStatus>, notify: &Notify, state: &str, player_id: Option<&str>) {
    let value = MaStatus { state: state.into(), player_id: player_id.map(str::to_owned) };
    *status.lock().unwrap() = value.clone();
    notify("ma://status", serde_json::to_value(value).unwrap());
}

async fn run(url: String, config: MaConfig, mut requests: mpsc::Receiver<Request>, status: Arc<Mutex<MaStatus>>, notify: Notify) {
    let mut delay = 1;
    loop {
        eprintln!("Music Assistant : connexion WebSocket en cours");
        let result = tokio::time::timeout(Duration::from_secs(15), connect_async(&url)).await;
        if let Ok(Ok((mut socket, _))) = result {
            eprintln!("Music Assistant : WebSocket connecté, authentification en cours");
            let auth = json!({"message_id":"auth", "command":"auth", "args":{"token":config.token}});
            if socket.send(Message::Text(auth.to_string().into())).await.is_ok() {
                let mut authenticated = false;
                let mut pending: HashMap<String, (Reply, Vec<Value>)> = HashMap::new();
                let mut next_id = 0u64;
                let mut heartbeat = tokio::time::interval(Duration::from_secs(20));
                let mut awaiting_pong = false;
                let deadline = tokio::time::sleep(Duration::from_secs(15));
                tokio::pin!(deadline);
                loop {
                    tokio::select! {
                        _ = &mut deadline, if !authenticated => { eprintln!("Music Assistant : délai d'authentification dépassé"); break; },
                        _ = heartbeat.tick() => {
                            if awaiting_pong { eprintln!("Music Assistant : réponse au ping absente"); break; }
                            awaiting_pong = true;
                            pending.retain(|_, (reply, _)| !reply.is_closed());
                            if socket.send(Message::Ping(Vec::new().into())).await.is_err() { eprintln!("Music Assistant : échec d'envoi du ping"); break; }
                        }
                        request = requests.recv() => {
                            let Some(request) = request else { return };
                            if !authenticated { eprintln!("Music Assistant : commande refusée avant authentification"); let _ = request.reply.send(Err("Connexion non authentifiée".into())); continue; }
                            next_id += 1;
                            let id = next_id.to_string();
                            let message = json!({"message_id":id,"command":request.command,"args":request.args});
                            if socket.send(Message::Text(message.to_string().into())).await.is_err() { eprintln!("Music Assistant : échec d'envoi d'une commande"); let _ = request.reply.send(Err("Connexion interrompue".into())); break; }
                            eprintln!("Music Assistant : commande envoyée (id {next_id})");
                            pending.insert(id, (request.reply, Vec::new()));
                        }
                        incoming = socket.next() => {
                            let Some(Ok(message)) = incoming else { eprintln!("Music Assistant : lecture WebSocket interrompue"); break };
                            if message.is_close() { eprintln!("Music Assistant : WebSocket fermé par le serveur"); break; }
                            if message.is_pong() { awaiting_pong = false; continue; }
                            let Message::Text(text) = message else { continue };
                            let Ok(value) = serde_json::from_str::<Value>(&text) else { eprintln!("Music Assistant : message JSON invalide"); continue };
                            if value.get("event").is_some() { notify("ma://event", value); continue; }
                            let Some(id) = value.get("message_id").and_then(Value::as_str) else { continue };
                            if id == "auth" {
                                if value.get("error_code").is_some() || value.pointer("/result/authenticated").and_then(Value::as_bool) != Some(true) {
                                    eprintln!("Music Assistant : authentification refusée ou réponse invalide");
                                    break;
                                }
                                authenticated = true;
                                delay = 1;
                                eprintln!("Music Assistant : authentification réussie");
                                set_status(&status, &notify, "connected", config.player_id.as_deref());
                            } else if let Some((_, chunks)) = pending.get_mut(id) {
                                if value.get("error_code").is_none() && value.get("result").is_none() {
                                    eprintln!("Music Assistant : réponse de commande invalide");
                                    let (reply, _) = pending.remove(id).unwrap();
                                    let _ = reply.send(Err("Réponse Music Assistant invalide".into()));
                                    continue;
                                }
                                if let Some(result) = value.get("result") { chunks.push(result.clone()); }
                                if value.get("error_code").is_some() || value.get("partial").and_then(Value::as_bool) != Some(true) {
                                    let (reply, chunks) = pending.remove(id).unwrap();
                                    let result = if let Some(code) = value.get("error_code") {
                                        eprintln!("Music Assistant : commande refusée par le serveur");
                                        match code.as_i64() { Some(code) => Err(format!("Erreur Music Assistant : {code}")), None => Err("Erreur Music Assistant".into()) }
                                    } else { merge_chunks(chunks) };
                                    if result.is_ok() { eprintln!("Music Assistant : commande terminée"); }
                                    let _ = reply.send(result);
                                }
                            }
                        }
                    }
                }
            } else { eprintln!("Music Assistant : échec d'envoi de l'authentification"); }
        } else {
            eprintln!("Music Assistant : connexion WebSocket impossible ou expirée");
        }
        eprintln!("Music Assistant : reconnexion dans {delay} s");
        set_status(&status, &notify, "reconnecting", config.player_id.as_deref());
        let sleep = tokio::time::sleep(Duration::from_secs(delay));
        tokio::pin!(sleep);
        loop {
            tokio::select! {
                _ = &mut sleep => break,
                request = requests.recv() => match request { Some(request) => { let _ = request.reply.send(Err("Reconnexion en cours".into())); }, None => return },
            }
        }
        delay = (delay * 2).min(30);
    }
}

fn merge_chunks(mut chunks: Vec<Value>) -> Result<Value, String> {
    if chunks.len() == 1 { return Ok(chunks.remove(0)); }
    let mut result = Vec::new();
    for chunk in chunks { match chunk { Value::Array(items) => result.extend(items), _ => return Err("Réponse fragmentée invalide".into()) } }
    Ok(Value::Array(result))
}

#[cfg(feature = "tauri-integration")]
pub mod tauri_api {
    use super::*;
    use tauri::{Emitter, Manager, Runtime, State};

    pub fn setup<R: Runtime>(app: &tauri::AppHandle<R>) {
        let handle = app.clone();
        app.manage(MaClient::new(move |name, payload| { let _ = handle.emit(name, payload); }));
    }

    #[tauri::command]
    pub async fn ma_connect(client: State<'_, MaClient>, config: MaConfig) -> Result<(), String> { client.connect(config) }
    #[tauri::command]
    pub async fn ma_start(client: State<'_, MaClient>) -> Result<Value, String> {
        let config = load_config(&std::env::current_dir().map_err(|e| e.to_string())?)?;
        let result = json!({"playerId": config.player_id, "url": config.url});
        client.connect(config)?;
        Ok(result)
    }
    #[tauri::command]
    pub fn ma_disconnect(client: State<'_, MaClient>) { client.disconnect(); }
    #[tauri::command]
    pub fn ma_status(client: State<'_, MaClient>) -> MaStatus { client.status() }
    #[tauri::command]
    pub async fn ma_command(client: State<'_, MaClient>, command: String, args: Map<String, Value>) -> Result<Value, String> { client.command(command, args).await }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_player_id_can_be_omitted_or_empty() {
        for (data, expected) in [
            (r#"{"url":"http://localhost","token":"test-token"}"#, None),
            (r#"{"url":"http://localhost","token":"test-token","playerId":null}"#, None),
            (r#"{"url":"http://localhost","token":"test-token","playerId":""}"#, Some("")),
            (r#"{"url":"http://localhost","token":"test-token","playerId":"   "}"#, Some("   ")),
            (r#"{"url":"http://localhost","token":"test-token","playerId":"player-1"}"#, Some("player-1")),
        ] {
            let config: MaConfig = serde_json::from_str(data).unwrap();
            assert_eq!(config.player_id.as_deref(), expected);
        }
    }

    #[test]
    fn config_uses_json_token_and_does_not_fall_back_to_legacy_file() {
        let dir = std::env::temp_dir().join(format!("daron-config-test-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join("jeton.txt"), "legacy-token").unwrap();

        std::fs::write(dir.join("config.json"), r#"{"url":"http://localhost","token":"  config-token  "}"#).unwrap();
        assert_eq!(load_config(&dir).unwrap().token, "config-token");

        for token in [None, Some("")] {
            let token_field = token.map(|value| format!(",\"token\":\"{value}\"")).unwrap_or_default();
            std::fs::write(dir.join("config.json"), format!(r#"{{"url":"http://localhost"{token_field}}}"#)).unwrap();
            let config = load_config(&dir).unwrap();
            assert!(config.token.is_empty());
            assert_eq!(MaClient::new(|_, _| {}).connect(config).unwrap_err(), "Token requis");
        }

        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn accepts_automatic_player_selection() {
        let client = MaClient::new(|_, _| {});
        client.connect(MaConfig { url: "ws://127.0.0.1:1".into(), token: "test-token".into(), player_id: None }).unwrap();
        assert_eq!(client.status().player_id, None);
        client.disconnect();
    }

    #[test]
    fn urls_and_chunks() {
        assert_eq!(websocket_url("http://localhost:8095/").unwrap(), "ws://localhost:8095/ws");
        assert_eq!(websocket_url("https://example.com/base/ws").unwrap(), "wss://example.com/base/ws");
        assert_eq!(websocket_url("http://localhost:8095/ws/").unwrap(), "ws://localhost:8095/ws");
        assert!(websocket_url("http://user:secret@example.com").is_err());
        assert_eq!(merge_chunks(vec![json!([1]), json!([2, 3])]).unwrap(), json!([1, 2, 3]));
        assert!(merge_chunks(vec![json!(1), json!(2)]).is_err());
    }

    #[tokio::test]
    async fn websocket_auth_commands_events_and_reconnect() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            for attempt in 0..2 {
                let (stream, _) = listener.accept().await.unwrap();
                let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
                ws.send(Message::Text(json!({"server_id":"server","server_version":"2.10.0","schema_version":32,"min_supported_schema_version":28}).to_string().into())).await.unwrap();
                let auth = loop {
                    let message = ws.next().await.unwrap().unwrap();
                    if let Message::Text(text) = message { break serde_json::from_str::<Value>(&text).unwrap(); }
                };
                assert_eq!(auth["command"], "auth");
                assert_eq!(auth["args"]["token"], "test-token");
                ws.send(Message::Text(json!({"message_id":"auth","result":{"authenticated":true}}).to_string().into())).await.unwrap();
                if attempt == 0 {
                    ws.send(Message::Text(json!({"event":"player_updated","object_id":"player","data":{}}).to_string().into())).await.unwrap();
                    let request = loop {
                        let message = ws.next().await.unwrap().unwrap();
                        if let Message::Text(text) = message { break serde_json::from_str::<Value>(&text).unwrap(); }
                    };
                    assert_eq!(request["command"], "players/all");
                    for (data, partial) in [(json!([1]), true), (json!([2]), false)] {
                        ws.send(Message::Text(json!({"message_id":request["message_id"],"result":data,"partial":partial}).to_string().into())).await.unwrap();
                    }
                    ws.close(None).await.unwrap();
                }
            }
        });
        let (events, mut rx) = mpsc::unbounded_channel();
        let client = MaClient::new(move |name, value| { let _ = events.send((name.to_owned(), value)); });
        client.connect(MaConfig { url: format!("http://{address}"), token: "test-token".into(), player_id: Some("player".into()) }).unwrap();
        async fn wait_connected(rx: &mut mpsc::UnboundedReceiver<(String, Value)>) {
            loop {
                let (name, value) = rx.recv().await.unwrap();
                if name == "ma://status" && value["state"] == "connected" { break; }
            }
        }
        tokio::time::timeout(Duration::from_secs(5), wait_connected(&mut rx)).await.unwrap();
        assert_eq!(client.command("players/all".into(), Map::new()).await.unwrap(), json!([1, 2]));
        let event = tokio::time::timeout(Duration::from_secs(5), rx.recv()).await.unwrap().unwrap();
        assert_eq!(event.0, "ma://event");
        assert_eq!(event.1["event"], "player_updated");
        tokio::time::timeout(Duration::from_secs(5), wait_connected(&mut rx)).await.unwrap();
        client.disconnect();
        assert_eq!(client.status().state, "disconnected");
        server.await.unwrap();
    }

    #[tokio::test]
    async fn rejects_failed_authentication_result() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
            ws.next().await.unwrap().unwrap();
            ws.send(Message::Text(json!({"message_id":"auth","result":{"authenticated":false}}).to_string().into())).await.unwrap();
            tokio::time::sleep(Duration::from_millis(200)).await;
        });
        let (events, mut rx) = mpsc::unbounded_channel();
        let client = MaClient::new(move |name, value| { let _ = events.send((name.to_owned(), value)); });
        client.connect(MaConfig { url: format!("http://{address}"), token: "test-token".into(), player_id: Some("player".into()) }).unwrap();
        let state = tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                let (_, value) = rx.recv().await.unwrap();
                if value["state"] != "connecting" { break value["state"].as_str().unwrap().to_owned(); }
            }
        }).await.unwrap();
        assert_eq!(state, "reconnecting");
        client.disconnect();
        server.await.unwrap();
    }

    #[tokio::test]
    async fn rejects_command_response_without_result() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
            ws.next().await.unwrap().unwrap();
            ws.send(Message::Text(json!({"message_id":"auth","result":{"authenticated":true}}).to_string().into())).await.unwrap();
            let request = loop {
                if let Message::Text(text) = ws.next().await.unwrap().unwrap() { break serde_json::from_str::<Value>(&text).unwrap(); }
            };
            ws.send(Message::Text(json!({"message_id":request["message_id"]}).to_string().into())).await.unwrap();
            tokio::time::sleep(Duration::from_millis(200)).await;
        });
        let (events, mut rx) = mpsc::unbounded_channel();
        let client = MaClient::new(move |name, value| { let _ = events.send((name.to_owned(), value)); });
        client.connect(MaConfig { url: format!("http://{address}"), token: "test-token".into(), player_id: Some("player".into()) }).unwrap();
        while rx.recv().await.unwrap().1["state"] != "connected" {}
        assert!(client.command("players/all".into(), Map::new()).await.is_err());
        client.disconnect();
        server.await.unwrap();
    }

    #[tokio::test]
    async fn command_errors_and_null_results() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
            ws.next().await.unwrap().unwrap();
            ws.send(Message::Text(json!({"message_id":"auth","result":{"authenticated":true}}).to_string().into())).await.unwrap();
            for response in [json!({"error_code":42,"details":"sensitive","partial":true}), json!({"result":null})] {
                let request = loop {
                    if let Message::Text(text) = ws.next().await.unwrap().unwrap() { break serde_json::from_str::<Value>(&text).unwrap(); }
                };
                let mut response = response;
                response["message_id"] = request["message_id"].clone();
                ws.send(Message::Text(response.to_string().into())).await.unwrap();
            }
        });
        let (events, mut rx) = mpsc::unbounded_channel();
        let client = MaClient::new(move |name, value| { let _ = events.send((name.to_owned(), value)); });
        client.connect(MaConfig { url: format!("http://{address}"), token: "test-token".into(), player_id: Some("player".into()) }).unwrap();
        tokio::time::timeout(Duration::from_secs(2), async {
            while rx.recv().await.unwrap().1["state"] != "connected" {}
        }).await.unwrap();
        assert_eq!(tokio::time::timeout(Duration::from_secs(2), client.command("test".into(), Map::new())).await.unwrap().unwrap_err(), "Erreur Music Assistant : 42");
        assert_eq!(client.command("test".into(), Map::new()).await.unwrap(), Value::Null);
        client.disconnect();
        server.await.unwrap();
    }
}