/* ==========================================================================
   STASI — comportament compartit per index.html i adjustment-letter.html
   ========================================================================== */

/* Mode incrustat (?embed=1) dins cens.consellestat.cat */
if (new URLSearchParams(location.search).get('embed') === '1') {
  document.body.classList.add('embedded');
}

/* ==========================================================================
   Protecció de contingut: clic dret, arrossegament i mode anti-captures
   ========================================================================== */
document.addEventListener('contextmenu', e => e.preventDefault());
document.addEventListener('dragstart', e => {
  if (e.target instanceof HTMLImageElement) e.preventDefault();
});

(function captureShield() {
  const shield = document.createElement('div');
  shield.className = 'capture-shield';
  shield.hidden = true;
  shield.setAttribute('role', 'alertdialog');
  shield.setAttribute('aria-label', 'Contingut protegit');
  shield.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<rect x="5" y="10.4" width="14" height="9.8" rx="1.8"/>' +
      '<path d="M8.2 10.4V7.7a3.8 3.8 0 017.6 0v2.7"/>' +
      '<circle cx="12" cy="15" r="1.2"/>' +
      '<path d="M12 16.2v1.7"/>' +
    '</svg>' +
    '<p>PLANA XIFRADA | PROHIBIT CAPTURAR-NE EL CONTINGUT</p>' +
    '<small>CLICA PER CONTINUAR</small>';
  document.body.appendChild(shield);

  let hideTimer = 0;
  let armed = document.readyState === 'complete';
  if (!armed) addEventListener('load', () => { armed = true; });

  function arm() {
    if (!armed) return;
    shield.hidden = false;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(disarm, 8000);
  }
  function disarm() {
    shield.hidden = true;
    clearTimeout(hideTimer);
  }

  shield.addEventListener('click', disarm);
  addEventListener('keydown', e => {
    if (e.key === 'PrintScreen' || e.code === 'PrintScreen' || e.keyCode === 44 ||
        (e.metaKey && e.shiftKey && /^Digit[345]$/.test(e.code))) arm();
    else if (!shield.hidden && e.key === 'Escape') disarm();
  }, true);
  addEventListener('keyup', e => {
    if (e.key === 'PrintScreen' || e.code === 'PrintScreen' || e.keyCode === 44) arm();
  }, true);
  /* Al mòbil no hi ha cap esdeveniment de captura: si l'usuari surt de la
     pàgina i hi torna, es mostra l'avís. A l'ordinador només s'activa amb
     ImpPt o amb les dreceres de captura, per no molestar en canviar de pestanya. */
  if (matchMedia('(pointer: coarse)').matches) {
    let hiddenSeen = false;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) hiddenSeen = true;
      else if (hiddenSeen) { hiddenSeen = false; arm(); }
    });
  }
})();

/* Cascada matriu. Blava per defecte; amb data-matrix="tricolor" fa servir
   el degradat vertical groc → blanc → vermell de la carta d'ajustament. */
(function matrixRain() {
  const canvas = document.getElementById('matrix-canvas');
  if (!canvas) return;

  const ctx = canvas.getContext('2d');
  const chars = '0123456789ABCDEF{}[]<>/\\|=+*#STASI0101';
  const fontSize = 15;
  let drops = [];

  const gradient = document.body.dataset.matrix === 'tricolor' ? buildTricolor() : null;

  function buildTricolor() {
    const stops = [[254, 213, 0], [255, 255, 255], [190, 0, 33]];
    return Array.from({ length: 256 }, (_, i) => {
      const t = (i / 255) * 2;
      const seg = Math.min(1, Math.floor(t));
      const f = t - seg;
      const a = stops[seg];
      const b = stops[seg + 1];
      return 'rgb(' + Math.round(a[0] + (b[0] - a[0]) * f) + ',' +
                        Math.round(a[1] + (b[1] - a[1]) * f) + ',' +
                        Math.round(a[2] + (b[2] - a[2]) * f) + ')';
    });
  }

  function colorAt(y) {
    if (gradient) {
      const i = Math.max(0, Math.min(255, Math.floor((y / canvas.height) * 255)));
      return gradient[i];
    }
    const r = Math.random();
    return r > 0.92 ? '#ffffff' : (r > 0.45 ? '#00e5ff' : '#0066cc');
  }

  function resize() {
    canvas.width = innerWidth;
    canvas.height = innerHeight;
    drops = Array(Math.floor(canvas.width / fontSize)).fill(1).map(() => Math.random() * -50);
    ctx.font = fontSize + 'px monospace'; // el canvi de mida reinicia l'estat del context
  }
  let timer = 0;

  function frame() {
    ctx.fillStyle = 'rgba(2, 9, 23, 0.14)';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < drops.length; i++) {
      const y = drops[i] * fontSize;
      ctx.fillStyle = colorAt(y);
      ctx.fillText(chars.charAt(Math.floor(Math.random() * chars.length)), i * fontSize, y);
      if (y > canvas.height && Math.random() > 0.975) drops[i] = 0;
      drops[i]++;
    }
  }

  addEventListener('resize', resize);
  resize();
  timer = setInterval(frame, 60);

  /* El tancament de sessió atura la cascada i allibera el canvas. */
  window.STASI_MATRIX = {
    stop() {
      clearInterval(timer);
      timer = 0;
      removeEventListener('resize', resize);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      canvas.width = 0;
      canvas.height = 0;
      canvas.style.display = 'none';
    }
  };
})();
