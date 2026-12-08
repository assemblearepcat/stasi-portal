/* ==========================================================================
   STASI — pantalla completa persistent entre pàgines
   Els navegadors només permeten entrar-hi amb un gest de l'usuari, així que
   s'intenta en carregar i, si el navegador el refusa, al primer clic o tecla.
   Si l'usuari en surt amb ESC, la pàgina no el torna a forçar.
   ========================================================================== */
(function persistentFullscreen() {
  const root = document.documentElement;
  let blocked = false;
  let pending = false;

  function enter() {
    if (blocked || pending || document.fullscreenElement) return;
    if (!root.requestFullscreen) return;
    pending = true;
    root.requestFullscreen({ navigationUI: 'hide' })
      .catch(() => {})
      .then(() => { pending = false; }, () => { pending = false; });
  }

  /* En carregar pot funcionar si venim d'un gest (CONTINUAR, enllaç); si no,
     el refús és silenciós i s'espera la primera interacció. */
  enter();

  function onGesture(e) {
    if (document.fullscreenElement) return;
    /* ESC sempre surt (o tanca la sessió), no hi entra. */
    if (e && e.type === 'keydown' && (e.key === 'Escape' || e.key === 'Esc')) return;
    /* Amb el terminal de sessió obert no es força la pantalla completa. */
    if (document.documentElement.classList.contains('session-halted')) return;
    enter();
  }
  document.addEventListener('pointerdown', onGesture, true);
  document.addEventListener('keydown', onGesture, true);

  document.addEventListener('fullscreenchange', () => {
    if (document.fullscreenElement) return;
    /* Sortida voluntària (ESC) o del navegador: no hi tornem en aquesta pàgina. */
    blocked = true;
    document.removeEventListener('pointerdown', onGesture, true);
    document.removeEventListener('keydown', onGesture, true);
  });
})();
