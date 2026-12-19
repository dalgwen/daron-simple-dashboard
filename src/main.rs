use daron_simple_dashboard::tauri_api;

#[tauri::command]
fn frontend_log(level: &str, message: &str) {
    eprintln!("[interface {level}] {message}");
}

fn main() {
    eprintln!("[application] Démarrage du tableau de bord");
    if rustls::crypto::aws_lc_rs::default_provider().install_default().is_err() {
        eprintln!("[application] Un moteur cryptographique Rustls est déjà configuré");
    }
    tauri::Builder::default()
        .setup(|app| {
            tauri_api::setup(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            frontend_log,
            tauri_api::ma_start,
            tauri_api::ma_status,
            tauri_api::ma_command,
        ])
        .run(tauri::generate_context!())
        .expect("Erreur au lancement de l'application");
}
