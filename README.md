# Music Assistant — tableau de bord tactile

Interface Tauri 2 pour un écran de 800 × 480 pixels et un seul lecteur Music Assistant.

## Configuration

Copier `config.example.json` vers `config.json` si nécessaire, puis renseigner l'URL du serveur et le jeton obligatoire (`token`). Le nom ou l'identifiant du lecteur (`playerId`) est facultatif : s'il est absent, `null` ou vide, le premier lecteur disponible est sélectionné. `config.json` est exclu de Git : ne publiez jamais votre jeton.

## Lancement sous Linux

Installer Rust et les dépendances système de Tauri 2, notamment les paquets de développement GTK 3, WebKitGTK 4.1 et libsoup 3. Sur Debian ou Raspberry Pi OS :

```sh
sudo apt install libgtk-3-dev libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev patchelf
cargo run
```

Lancer la commande depuis le répertoire contenant `config.json`.

Les journaux de démarrage, de connexion et d'erreurs sont affichés dans le terminal qui lance `cargo run`. Ne partagez jamais le jeton lors d'un signalement.

## Image Docker de cross-compilation ARM64 pour Raspberry Pi

Le `Dockerfile` prépare un environnement natif x86-64 avec le compilateur croisé et un sysroot ARM64 de bibliothèques de développement pour Raspberry Pi OS **64 bits basé sur Debian Bookworm**. Les paquets ARM64 sont téléchargés puis extraits dans ce sysroot, sans installer ni exécuter leurs outils sur l'hôte x86-64. L'image ne contient pas le projet et sa construction ne compile pas l'application. Aucun QEMU/binfmt_misc n'est nécessaire.

Depuis la racine du projet, construis l'image d'outils, puis monte le projet uniquement au moment de la compilation :

```sh
docker build -t daron-simple-dashboard-cross-arm64 .
docker run --rm \
  -v "$PWD:/work" \
  -w /work \
  -e CARGO_TARGET_DIR=/work/target-raspberry-pi \
  daron-simple-dashboard-cross-arm64 \
  cargo build --locked --release --target aarch64-unknown-linux-gnu
```

Le binaire résultant sera créé dans `target-raspberry-pi/aarch64-unknown-linux-gnu/release/daron-simple-dashboard`. Le Raspberry Pi doit disposer de bibliothèques d'exécution compatibles avec Debian Bookworm. Cette configuration ne produit pas de paquet `.deb`.

Le conteneur a accès à tout le projet monté, y compris `config.json` et `jeton.txt` s'ils existent. La commande tourne en tant que `root` dans le conteneur : les fichiers générés dans le volume peuvent appartenir à `root` sur l'hôte.