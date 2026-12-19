(() => {
  function report(level, message) {
    const invoke = window.__TAURI__?.core?.invoke;
    if (invoke) invoke('frontend_log', { level, message: String(message) }).catch(() => {});
  }

  window.addEventListener('error', event => {
    report('erreur', `${event.message} (${event.filename}:${event.lineno})`);
  });
  window.addEventListener('unhandledrejection', event => {
    report('erreur', `Promesse rejetée : ${event.reason}`);
  });
  window.dashboardLog = report;
  report('info', 'Initialisation de l’interface');
})();