/* ==========================================================================
   STASI — sessió i tancament controlat (index.html)
   ESC durant la inicialització tanca la sessió i mostra el terminal de
   sistema aturat. El tancament és reversible: no redirigeix a about:blank
   ni intenta tancar la finestra. Si hi ha un node backend, se li notifica
   la revocació a POST /api/terminate-session; si no n'hi ha, la revocació
   és local i el terminal ho diu així.
   ========================================================================== */
(function sessionControl() {
  const terminal = document.getElementById('session-terminal');
  if (!terminal) return;

  const log = terminal.querySelector('.terminal-log');
  const restart = terminal.querySelector('.terminal-restart');
  const clock = terminal.querySelector('.terminal-clock');
  const exitBtn = document.getElementById('btn-tancar-sessio');
  const boot = window.STASI_BOOT;

  let state = 'active';

  const pad = n => String(n).padStart(2, '0');

  function utcStamp() {
    const d = new Date();
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) +
      ' ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds()) +
      ' UTC';
  }

  function line(text, tone) {
    const p = document.createElement('p');
    p.className = 'terminal-line' + (tone ? ' is-' + tone : '');
    p.textContent = text;
    log.append(p);
  }

  /* La pantalla d'inicialització només compta si no s'ha saltat amb ?boot=0
     i no s'està ja tancant després de [CONTINUAR]. */
  function bootActive() {
    const screen = document.getElementById('boot-screen');
    if (!screen || screen.classList.contains('is-closing')) return false;
    return !document.documentElement.classList.contains('boot-skip');
  }

  /* Contracte amb el node backend. Sense backend, 404 i revocació local. */
  async function revoke(reason) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2200);
    try {
      const res = await fetch('/api/terminate-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: reason, at: new Date().toISOString() }),
        keepalive: true,
        signal: controller.signal
      });
      return res.ok;
    } catch (err) {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  /* Desconnexió: el node anota l'esdeveniment a nom de l'usuari identificat,
     sigui quina sigui la IP. Només compta si la sessió es va obrir en
     aquesta mateixa càrrega de pàgina. */
  function anotaDesconnexio() {
    const n0 = window.NODE0;
    if (n0 && n0.logConnexio) n0.logConnexio('desconnexio');
  }

  function terminate(reason) {
    if (state !== 'active') return;
    state = 'halted';
    anotaDesconnexio();

    const wasFullscreen = !!document.fullscreenElement;
    if (window.NODE0 && window.NODE0.esborraAdminToken) window.NODE0.esborraAdminToken();
    if (boot) boot.abort();
    if (window.STASI_MATRIX) window.STASI_MATRIX.stop();
    document.documentElement.classList.add('session-halted');

    line('[ OK ] INICIALITZACIÓ I RELLOTGE ATURATS.', 'ok');
    if (window.STASI_MATRIX) line('[ OK ] CASCADA MATRIU ALLIBERADA · CANVAS 0×0.', 'ok');
    line('[ OK ] CONTINGUT DEL NODE TAPAT.', 'ok');
    if (wasFullscreen) line('[ OK ] PANTALLA COMPLETA ALLIBERADA.', 'ok');
    if (reason === 'INTENTS') {
      line('[ -- ] INTENTS D\'ACCÉS ESGOTATS · NODE BLOQUEJAT.', 'warn');
      line('[ -- ] REINTENT DISPONIBLE EN 10 MINUTS DES DE LA MATEIXA IP I COORDENADES.', 'warn');
    }

    terminal.hidden = false;
    clock.textContent = utcStamp();
    restart.focus();
    document.title = 'SYSTEM HALTED | STASI';

    if (wasFullscreen && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }

    revoke(reason || 'UNKNOWN').then(ok => {
      line(
        ok ? '[ OK ] SESSIÓ REVOCADA AL NODE CENTRAL.'
           : '[ -- ] NODE CENTRAL ABSENT · REVOCACIÓ LOCAL.',
        ok ? 'ok' : 'warn'
      );
    });
  }

  restart.addEventListener('click', () => {
    location.replace(location.pathname);
  });

  /* El control d'accés del boot-0 pot tancar la sessió directament (per
     exemple en esgotar els intents). */
  window.STASI_SESSION = {
    terminate: terminate,
    estat: function () { return state; }
  };

  if (exitBtn) exitBtn.addEventListener('click', () => terminate('BUTTON'));

  /* Tancar o recarregar la pàgina també és una desconnexió. */
  addEventListener('pagehide', anotaDesconnexio);

  /* Fase de captura i abans de stasi.js: si l'avís anti-captures és visible,
     aquest ESC és seu i no tanca la sessió. */
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' && e.key !== 'Esc') return;
    if (state !== 'active') return;
    if (document.querySelector('.capture-shield:not([hidden])')) return;
    if (bootActive()) { terminate('ESC'); return; }
    const open = Array.from(document.querySelectorAll('.modal-window.open')).pop();
    if (open) open.classList.remove('open');
  }, true);

  /* Dins de pantalla completa el navegador no sempre entrega la tecla ESC:
     sortir de pantalla completa durant la inicialització és el senyal fiable. */
  /* Identificació en curs: el boot encara té el requadre d'accés obert. */
  function identificacioOberta() {
    return !!(boot && boot.identificant && boot.identificant());
  }

  document.addEventListener('fullscreenchange', () => {
    if (state !== 'active' || document.fullscreenElement) return;
    if (!bootActive()) return;
    /* Obriu el bot de Telegram en una altra pestanya fa sortir de pantalla
       completa: això no és un tancament de sessió, la identificació segueix
       oberta. El terminal de sistema aturat es reactiva quan s'acaba. */
    if (identificacioOberta()) return;
    terminate('FULLSCREEN_EXIT');
  });
})();
