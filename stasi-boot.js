/* ==========================================================================
   STASI — pantalla d'inicialització estil joc de rol (index.html)
   La barra puja fins al 99,8 % durant un mínim de 17,14 s; el 100 % i el
   control d'accés només arriben quan la pàgina ha acabat de carregar.

   El node 0 no deixa passar sense identificació. Dues vies:

   1. Telegram: usuari + codi de sis xifres del bot @regcens_assemblearepcat_bot.
      El codi és d'un sol ús per sessió: cada càrrega de la pàgina genera un
      nonce nou i el bot el rep al paràmetre ?start= del bot.
   2. Credencials registrades (ad, fx, at) sense Telegram: correu de Proton
      al camp d'usuari + DIC i CST. El DIC i el CST els valida el Worker
      contra el registre privat del node 303; aquí no es poden comprovar.

   L'únic que es manté idèntic per a cada usuari és el triple perfil de
   Telegram + IP + coordenades. Cada accés verificat s'enregistra amb hora
   UTC, IP, coordenades i proveïdor.
   ========================================================================== */
(function bootScreen() {
  const screen = document.getElementById('boot-screen');
  if (!screen || document.documentElement.classList.contains('boot-skip')) return;

  /* Amb el node bloquejat no cal esperar la inicialització completa: la
     webapp passa directament a la sessió desconnectada. */
  function bloqueigActiu() {
    const api = window.NODE0;
    if (!api || !api.estatIntents) return false;
    const e = api.estatIntents();
    return !!e.bloquejat_fins && Date.now() < e.bloquejat_fins;
  }

  const MIN_MS = bloqueigActiu() ? 900 : 17140;
  const CAP = 99.8;
  const start = performance.now();
  const bar = document.getElementById('boot-bar');
  const fill = document.getElementById('boot-fill');
  const pct = document.getElementById('boot-pct');
  const statusEl = document.getElementById('boot-status');
  const dialog = document.getElementById('boot-dialog');
  const continueBtn = document.getElementById('boot-continue');
  const userIn = document.getElementById('boot-user');
  const codeIn = document.getElementById('boot-code');
  const dicIn = document.getElementById('boot-dic');
  const cstIn = document.getElementById('boot-cst');
  const checkSense = document.getElementById('boot-sensetelegram');
  const selPerfil = document.getElementById('boot-perfil');
  const perfilInfo = document.getElementById('boot-perfil-info');
  const perfilModal = document.getElementById('boot-perfil-modal');
  const perfilTanca = document.getElementById('boot-perfil-tanca');
  const intentsEl = document.getElementById('boot-intents');
  const intentsCercle = document.getElementById('boot-intents-cercle');
  const msgEl = document.getElementById('boot-msg');
  const botBtn = document.getElementById('boot-demanar');
  const sessioEl = document.getElementById('boot-sessio');
  const sessioIn = document.getElementById('boot-sessio-codi');
  const userNote = document.getElementById('boot-tel-user');
  const form = document.getElementById('boot-acces-form');
  const N0 = window.NODE0;
  const N303 = window.NODE303;

  /* Nonce d'aquesta sessió: el codi de sis xifres en depèn i, per tant,
     caduca en tancar, recarregar o tornar a iniciar la pàgina. */
  const nonce = N0 ? N0.nouNonce() : '';

  let pageReady = document.readyState === 'complete';
  let finished = false;
  let aborted = false;
  let clockTimer = 0;
  let locateAbort = null;

  /* Telemetria del node 0: es mostra al HUD i s'adjunta al registre. */
  const telemetria = {
    ip: '', lat: null, lon: null, coords: '',
    proveidor: '', ciutat: '', regio: '', pais: '', codi_pais: '', zona: ''
  };

  const STEPS = [
    [10, 'VERIFICANT CERTIFICAT DEL NODE…'],
    [36, 'NEGOCIANT TÚNEL XIFRAT TLS 1.3…'],
    [64, 'SINCRONITZANT NODES DE LA CONFEDERACIÓ…'],
    [90, 'CALCULANT MÀSCARA DEL DOMINI…'],
    [99, "OBTENINT TELEMETRIA DEL PROVEÏDOR…"]
  ];

  addEventListener('load', () => { pageReady = true; });

  /* Hora oficial: UTC+00:00, hora de la Confederació Catalana */
  const clockEl = document.getElementById('boot-clock');
  (function tick() {
    const d = new Date();
    clockEl.textContent = [d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()]
      .map(n => String(n).padStart(2, '0')).join(':');
    clockTimer = setTimeout(tick, 1000 - (d.getTime() % 1000));
  })();

  function coord(value, pos, neg) {
    return Math.abs(value).toFixed(4) + '° ' + (value >= 0 ? pos : neg);
  }
  function num(value) {
    const n = Number(value);
    return isFinite(n) ? n : null;
  }
  async function json(url, signal) {
    const res = await fetch(url, { signal: signal, headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  /* ---------------------------------------------------- anonimització
     El camp d'usuari (Telegram o correu) s'anonimitza amb un asterisc per
     caràcter quan es deixa el camp. Els camps de codi (codi d'accés, codi
     de sessió, DIC i CST) s'anonimitzen progressivament: cada caràcter es
     veu 1,33 segons i després passa a ser un asterisc, mentre es continua
     podent escriure. El valor real no viu al DOM. */
  const RETARD_MASCA = 1333;

  function campAnonim(input) {
    let real = '';
    let ocult = false;
    const filtra = t => String(t || '').replace(/[^A-Za-z0-9_@.\-]/g, '').slice(0, 64);
    function posa(valor) {
      real = filtra(valor);
      input.value = ocult ? '*'.repeat(real.length) : real;
    }
    input.addEventListener('input', () => {
      ocult = false;
      posa(input.value);
    });
    input.addEventListener('blur', () => {
      if (real) { ocult = true; input.value = '*'.repeat(real.length); }
    });
    input.addEventListener('focus', () => {
      if (ocult) { ocult = false; input.value = real; }
    });
    return { get: () => real, set: posa };
  }

  function campCodi(input, neteja, maxim) {
    let real = '';
    let marques = [];
    let mostrat = '';
    let timer = 0;

    function dibuixa(posaCaret) {
      const ara = Date.now();
      const text = real.split('').map((c, i) =>
        (ara - (marques[i] || 0) < RETARD_MASCA ? c : '*')).join('');
      if (input.value !== text) {
        const pos = (typeof posaCaret === 'number') ? posaCaret : input.selectionStart;
        input.value = text;
        try { input.setSelectionRange(Math.min(pos, text.length), Math.min(pos, text.length)); } catch (e) {}
      }
      mostrat = text;
      if (marques.some(m => ara - m < RETARD_MASCA) && !timer) {
        timer = setTimeout(() => { timer = 0; dibuixa(); }, 250);
      }
    }

    input.addEventListener('input', () => {
      const nou = input.value;
      let pre = 0;
      while (pre < mostrat.length && pre < nou.length && mostrat[pre] === nou[pre]) pre++;
      let suf = 0;
      while (suf < mostrat.length - pre && suf < nou.length - pre &&
             mostrat[mostrat.length - 1 - suf] === nou[nou.length - 1 - suf]) suf++;
      const inserit = neteja(nou.slice(pre, nou.length - suf));
      const esborrat = mostrat.length - pre - suf;
      let valor = real.slice(0, pre) + inserit + real.slice(pre + esborrat);
      if (valor.length > maxim) valor = valor.slice(0, maxim);
      const ara = Date.now();
      const noves = inserit.split('').map(() => ara);
      let m = marques.slice(0, pre).concat(noves, marques.slice(pre + esborrat));
      if (m.length !== valor.length) m = valor.split('').map(() => ara);
      real = valor;
      marques = m;
      dibuixa(pre + inserit.length);
    });

    input.addEventListener('blur', () => {
      marques = marques.map(() => 0);
      dibuixa(0);
    });

    return {
      get: () => real,
      buida: () => {
        real = '';
        marques = [];
        mostrat = '';
        input.value = '';
      }
    };
  }

  /* ---------------------------------------------------------- territoris
     El servei de geolocalització situa aquestes poblacions dins d'Espanya o
     de França. Al terminal es mostren amb el país constituent de la
     Confederació que els correspon, amb el codi propi (CT) o el del
     Principat d'Andorra (AD). */
  function pla(valor) {
    return String(valor || '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[’'`.,()\-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  function senseArticle(nom) {
    return nom.replace(/^(el|la|els|les|lo|los|es|sa|l)\s+/, '');
  }

  const TERRITORIS = [
    {
      pais: 'Aragó Oriental', codi: 'CT',
      llocs: {
        'monzon': 'Montsó', 'montso': 'Montsó',
        'benasque': 'Benasc', 'benasc': 'Benasc',
        'benabarre': 'Benabarri', 'benabarri': 'Benabarri',
        'tamarite de litera': 'Tamarit de Llitera',
        'tamarit de llitera': 'Tamarit de Llitera',
        'graus': 'Graus',
        'fraga': 'Fraga',
        'mequinenza': 'Mequinensa', 'mequinensa': 'Mequinensa',
        'pont de suert': 'el Pont de Suert',
        'alcaniz': 'Alcanyís', 'alcanyis': 'Alcanyís',
        'calanda': "Calanda d'Ebre", 'calanda d ebre': "Calanda d'Ebre",
        'valderrobres': 'Vall-de-roures', 'vall de roures': 'Vall-de-roures',
        'calaceite': 'Calaceit', 'calaceit': 'Calaceit'
      }
    },
    {
      pais: 'Principat d\'Aran', codi: 'CT',
      llocs: {
        'vielha': 'Vielha', 'viella': 'Vielha',
        'es bordes': 'es Bòrdes', 'bossost': 'Bossòst',
        'salardu': 'Salardú', 'arties': 'Arties', 'baqueira': 'Baqueira',
        'vilac': 'Vilac', 'garos': 'Garòs', 'arros': 'Arròs', 'tredos': 'Tredós'
      }
    },
    {
      pais: 'País Català', codi: 'CT',
      llocs: {
        'perpinya': 'Perpinyà', 'perpignan': 'Perpinyà',
        'salses': 'Salses', 'salses le chateau': 'Salses',
        'ceret': 'Ceret',
        'elne': 'Elna',
        'cotlliure': 'Cotlliure', 'collioure': 'Cotlliure',
        'arles': 'Arles', 'arles sur tech': 'Arles',
        'ribesaltes': 'Ribesaltes', 'rivesaltes': 'Ribesaltes',
        'canet en roussillon': 'Canet de Rosselló',
        'vilanova de la rao': 'Vilanova de la Raó',
        'prats de mollo': 'Prats de Molló', 'prats de mollo la preste': 'Prats de Molló',
        'saint cyprien': 'Sant Cebrià',
        'mont louis': 'Montlluís', 'montlluis': 'Montlluís',
        'font romeu': 'Font-romeu', 'font romeu odeillo via': 'Font-romeu',
        'banyuls': 'Banyuls', 'banyuls sur mer': 'Banyuls',
        'port vendres': 'Portvendres',
        'argeles': 'Argelers', 'argeles sur mer': 'Argelers'
      }
    },
    {
      pais: 'País Balear', codi: 'CT',
      llocs: {
        'alguer': "l'Alguer", 'alghero': "l'Alguer"
      }
    }
  ];

  const REGIONS = [
    { prova: /catalunya|catalonia|cataluna|catalan/, pais: 'País Català', codi: 'CT' },
    { prova: /valencian|valenciana|valencia|pais valencia/, pais: 'País Valencià', codi: 'CT' },
    { prova: /balear/, pais: 'País Balear', codi: 'CT' },
    { prova: /andorra/, pais: "Principat d'Andorra", codi: 'AD' }
  ];

  function textLloc(ciutat, regio, codiPais, pais) {
    const clau = senseArticle(pla(ciutat));
    for (const t of TERRITORIS) {
      const nom = t.llocs[clau];
      if (nom) return [nom, t.pais, t.codi].join(', ');
    }
    if (pla(codiPais) === 'ad') {
      return [ciutat || 'Andorra', "Principat d'Andorra", 'AD'].join(', ');
    }
    const r = pla(regio);
    for (const g of REGIONS) {
      if (g.prova.test(r)) return [ciutat, g.pais, g.codi].filter(Boolean).join(', ');
    }
    return [ciutat, pais].filter(Boolean).join(', ');
  }

  function lloc() {
    return textLloc(telemetria.ciutat, telemetria.regio, telemetria.codi_pais, telemetria.pais);
  }

  function pinta() {
    const ipEl = document.getElementById('boot-ip');
    const coordsEl = document.getElementById('boot-coords');
    const provEl = document.getElementById('boot-prov');
    const placeEl = document.getElementById('boot-place');
    if (!ipEl) return;
    ipEl.textContent = telemetria.ip || 'NO DISPONIBLE';
    telemetria.coords = (telemetria.lat !== null && telemetria.lon !== null)
      ? coord(telemetria.lat, 'N', 'S') + ' · ' + coord(telemetria.lon, 'E', 'O')
      : 'NO DISPONIBLES';
    coordsEl.textContent = telemetria.coords;
    provEl.textContent = telemetria.proveidor || 'NO DISPONIBLE';
    placeEl.textContent = lloc() || 'NO DISPONIBLE';
  }

  /* Nom de l'usuari identificat (perfil de Telegram o correu de Proton),
     al costat de «HORA DE LA CONFEDERACIÓ CATALANA». */
  function etiquetaUsuari(usuari, metode) {
    const n = N0 ? N0.normalitza(usuari) : String(usuari || '').trim().toLowerCase();
    return (metode === 'credencials' || n.indexOf('@') !== -1) ? n : '@' + n;
  }
  function pintaUsuari(usuari, metode) {
    const text = usuari ? etiquetaUsuari(usuari, metode) : '···';
    if (userNote) userNote.textContent = text;
    const cap = document.getElementById('usuari-connectat');
    if (cap) cap.textContent = text;
  }

  /* Coordenades, IP i proveïdor d'accés. Si un servei falla, se'n prova un
     altre; si tots fallen, no s'inventa cap dada. */
  (async function locate() {
    locateAbort = new AbortController();
    const signal = locateAbort.signal;
    const timer = setTimeout(() => locateAbort.abort(), 6500);
    try {
      let dades = null;
      try { dades = await json('https://ipwho.is/', signal); } catch (e) { dades = null; }

      if (dades && dades.success !== false) {
        telemetria.ip = dades.ip || '';
        telemetria.lat = num(dades.latitude);
        telemetria.lon = num(dades.longitude);
        telemetria.ciutat = dades.city || '';
        telemetria.regio = dades.region || '';
        telemetria.pais = dades.country || '';
        telemetria.codi_pais = dades.country_code || '';
        telemetria.zona = (dades.timezone && dades.timezone.id) || '';
        const connexio = dades.connection || {};
        telemetria.proveidor = connexio.isp || connexio.org || '';
      } else {
        const alt = await json('https://ipapi.co/json/', signal);
        telemetria.ip = alt.ip || '';
        telemetria.lat = num(alt.latitude);
        telemetria.lon = num(alt.longitude);
        telemetria.ciutat = alt.city || '';
        telemetria.regio = alt.region || '';
        telemetria.pais = alt.country_name || '';
        telemetria.codi_pais = alt.country_code || '';
        telemetria.zona = alt.timezone || '';
        telemetria.proveidor = alt.org || '';
      }
    } catch (e) {
      telemetria.ip = '';
      telemetria.lat = null;
      telemetria.lon = null;
    } finally {
      clearTimeout(timer);
      pinta();
    }
  })();

  function paint(value) {
    fill.style.width = value + '%';
    pct.textContent = value.toFixed(1).replace('.', ',');
    bar.setAttribute('aria-valuenow', value.toFixed(1));
    const step = STEPS.find(s => value < s[0]);
    statusEl.textContent = step ? step[1] : 'SISTEMA A PUNT';
  }

  function animate(now) {
    if (finished || aborted) return;
    const t = Math.min(1, (now - start) / MIN_MS);
    paint(CAP * (1 - Math.pow(1 - t, 2.1)));
    if (t < 1 || !pageReady) requestAnimationFrame(animate);
    else complete();
  }
  requestAnimationFrame(animate);

  function complete() {
    if (finished || aborted) return;
    finished = true;
    const from = parseFloat(fill.style.width) || CAP;
    const t0 = performance.now();
    (function rise(now) {
      if (aborted) return;
      const k = Math.min(1, (now - t0) / 700);
      paint(from + (100 - from) * k);
      if (k < 1) { requestAnimationFrame(rise); return; }
      pct.textContent = '100,0';
      const acces = potEntrar();
      if (!acces.ok) {
        statusEl.textContent = 'SISTEMA BLOQUEJAT · INTENTS ESGOTATS';
        desconnecta();
        return;
      }
      /* El comptador del navegador i el del node (per IP) han de dir el mateix. */
      if (N0 && N0.estatAlNode) {
        N0.estatAlNode().then(srv => {
          const restants = (srv && typeof srv.restants === 'number')
            ? Math.min(acces.restants, srv.restants)
            : acces.restants;
          obre(restants);
        }).catch(() => obre(acces.restants));
        return;
      }
      obre(acces.restants);
    })(t0);
  }

  /* Pantalla completa: el navegador exigeix un gest de l'usuari */
  function fullscreen() {
    const el = document.documentElement;
    if (!document.fullscreenElement && el.requestFullscreen) {
      el.requestFullscreen().catch(() => {});
    }
  }
  screen.addEventListener('click', fullscreen);

  /* Tancament controlat des de stasi-session.js (ESC o botó de sessió) */
  window.STASI_BOOT = {
    abort() {
      if (aborted) return;
      aborted = true;
      finished = true;
      clearTimeout(clockTimer);
      if (locateAbort) locateAbort.abort();
      screen.remove();
    },
    /* Identificació en curs (requadre d'accés obert). Mentre dura, sortir de
       pantalla completa no ha de tancar la sessió: obrir el bot de Telegram
       en una altra pestanya fa sortir el navegador de pantalla completa. */
    identificant() {
      return !aborted && !!dialog && !dialog.hidden;
    },
    /* Nomenclatura de la Confederació per a una ubicació qualsevol. */
    ubicacio(ciutat, regio, codiPais, pais) {
      return textLloc(ciutat || '', regio || '', codiPais || '', pais || '');
    }
  };

  /* ---------------------------------------------------------------- accés */
  function avis(text, ok) {
    if (!msgEl) return;
    msgEl.textContent = text || '';
    msgEl.classList.toggle('is-ok', !!ok);
  }

  function obre(restants) {
    if (aborted) return;
    if (restants <= 0) {
      statusEl.textContent = 'SISTEMA BLOQUEJAT · INTENTS ESGOTATS';
      desconnecta();
      return;
    }
    pintaIntents(restants, true);
    statusEl.textContent = 'SISTEMA LLEST · CAL VERIFICAR LA IDENTITAT';
    dialog.hidden = false;
    if (userIn) userIn.focus();
    else continueBtn.focus();
  }

  /* ------------------------------------------------------------- intents */
  function entorn() {
    return {
      ip: telemetria.ip,
      coords: telemetria.coords,
      lat: telemetria.lat,
      lon: telemetria.lon
    };
  }

  /* flaix: mostra el cercle al mig de la pantalla amb l'animació d'avís. */
  function pintaIntents(n, flaix) {
    if (!intentsEl) return;
    const valor = Math.max(0, Math.min(N0 ? N0.INTENTS_MAX : 4, Number(n) || 0));
    intentsEl.dataset.intents = String(valor);
    if (valor === 0) {
      intentsEl.hidden = true;
      intentsEl.classList.remove('is-visible');
      return;
    }
    intentsEl.hidden = false;
    if (intentsCercle) intentsCercle.textContent = String(valor);
    if (flaix) {
      intentsEl.classList.remove('is-visible');
      void intentsEl.offsetWidth; /* reinicia l'animació */
      intentsEl.classList.add('is-visible');
    }
  }

  function potEntrar() {
    if (!N0) return { ok: true, restants: 4 };
    return N0.potReintentar(entorn());
  }

  /* Intents esgotats: la webapp passa directament a sessió desconnectada. */
  function desconnecta() {
    pintaIntents(0);
    if (dialog) dialog.hidden = true;
    const sessio = window.STASI_SESSION;
    if (sessio && sessio.terminate) {
      sessio.terminate('INTENTS');
      return;
    }
    const boto = document.getElementById('btn-tancar-sessio');
    if (boto) boto.click();
  }

  /* Intent fallit: descompta al dispositiu i al node (per IP) i, si no en
     queden, passa a la sessió desconnectada. «restantsServidor» arriba quan
     el node ja ha comptat el mateix intent i no cal tornar-li a dir. */
  function fallada(text, restantsServidor) {
    avis(text);
    if (!N0) return;

    const locals = N0.descomptaIntents(entorn());
    const restants = (typeof restantsServidor === 'number')
      ? Math.min(locals, restantsServidor)
      : locals;
    pintaIntents(restants, true);

    if (restants <= 0) {
      statusEl.textContent = 'SISTEMA BLOQUEJAT · INTENTS ESGOTATS';
      setTimeout(desconnecta, 600);
      return;
    }
    continueBtn.disabled = false;
    continueBtn.textContent = 'CONTINUAR';

    if (typeof restantsServidor !== 'number' && N0.comptaAlNode) {
      N0.comptaAlNode().then(srv => {
        if (!srv || typeof srv.restants !== 'number') return;
        const r = Math.min(locals, srv.restants);
        pintaIntents(r, true);
        if (r <= 0) {
          statusEl.textContent = 'SISTEMA BLOQUEJAT · INTENTS ESGOTATS';
          setTimeout(desconnecta, 600);
        }
      }).catch(() => {});
    }
  }

  function dades() {
    const ara = new Date();
    return {
      hora_utc: [ara.getUTCHours(), ara.getUTCMinutes(), ara.getUTCSeconds()]
        .map(n => String(n).padStart(2, '0')).join(':'),
      ip: telemetria.ip,
      lat: telemetria.lat,
      lon: telemetria.lon,
      coords: telemetria.coords,
      proveidor: telemetria.proveidor,
      ciutat: telemetria.ciutat,
      pais: telemetria.pais,
      codi_pais: telemetria.codi_pais,
      zona: telemetria.zona,
      navegador: navigator.userAgent,
      idioma: navigator.language,
      pantalla: innerWidth + '×' + innerHeight,
      url: location.href,
      referent: document.referrer
    };
  }

  function entra() {
    clearTimeout(clockTimer);
    if (locateAbort) locateAbort.abort();
    fullscreen();
    const cami = location.pathname.replace(/\/+$/, '');
    if (cami && !/(\/index\.html|\/node-central)$/.test(cami)) {
      location.assign('index.html');
      return;
    }
    screen.classList.add('is-closing');
    setTimeout(() => screen.remove(), 450);
  }

  function motiuRebuig(res) {
    const motiu = (res && res.motiu) || 'ERROR';
    if (motiu === 'IDENTITAT_DUPLICADA') {
      return 'Aquest dispositiu (IP i coordenades) ja consta vinculat al perfil ' +
        (res.vinculat || '') + '. Un usuari només pot entrar amb un únic perfil de ' +
        'Telegram: la informació 3FA (perfil + IP + coordenades) ha de ser sempre la mateixa.';
    }
    if (motiu === 'SENSE_BASE_DE_DADES') {
      return 'El node no pot validar la identitat en aquest moment. Torna-ho a provar d\'aquí a una estona.';
    }
    if (motiu === 'CREDENCIALS_NO_VALIDES') {
      return 'El DIC o el CST no coincideixen amb el registre del node 303.';
    }
    if (motiu === 'PERFIL_NO_COINCIDEIX') {
      return 'El perfil seleccionat no correspon al registre del node 303 per a aquest correu.';
    }
    if (motiu === 'NO_REGISTRAT') {
      return 'Aquest correu no consta al registre del node 303.';
    }
    if (motiu === 'INTENTS_ESGOTATS') {
      const minuts = res && res.restant_ms ? Math.max(1, Math.round(res.restant_ms / 60000)) : 10;
      return 'El node ha bloquejat aquesta IP per intents esgotats. Reintent disponible d\'aquí a ' + minuts + ' minuts.';
    }
    if (motiu === 'NODE303_NO_CONFIGURAT') {
      return 'El node 303 no té cap registre privat configurat en aquest entorn: no es pot validar el DIC ni el CST.';
    }
    if (motiu === 'ORIGEN_NO_AUTORITZAT' || motiu === 'USUARI_NO_VALID') {
      return 'El node ha rebutjat la petició (' + motiu + ').';
    }
    return 'El node ha rebutjat l\'accés (' + motiu + ').';
  }

  function engega(usuari, metode, extra, credencials) {
    continueBtn.disabled = true;
    continueBtn.textContent = 'VERIFICANT…';
    avis("Identitat verificada. Registrar l'accés al node 0…", true);

    const d = dades();
    if (extra && extra.perfil) d.perfil = extra.perfil;

    N0.entra(usuari, d, metode, credencials).then(res => {
      if (res && res.ok === false) {
        continueBtn.disabled = false;
        continueBtn.textContent = 'CONTINUAR';
        if (metode === 'credencials') {
          if (campDic) campDic.buida();
          if (campCst) campCst.buida();
        }
        fallada(motiuRebuig(res), typeof res.restants === 'number' ? res.restants : undefined);
        return;
      }
      /* Accés concedit: el comptador torna a 4, com fa el node. */
      if (N0.reiniciaIntents) N0.reiniciaIntents(entorn());
      pintaUsuari(usuari, metode);
      if (N0.logConnexio) N0.logConnexio('connexio', {
        lloc: lloc(),
        coords: telemetria.coords,
        ciutat: telemetria.ciutat,
        pais: telemetria.pais
      });
      entra();
    }).catch(() => entra());
  }

  /* Via 2: credencials del node 303 (perfils ad, fx, vd i at sense Telegram).
     Aquí només es comprova el format i que les caselles no siguin buides:
     el DIC i el CST els valida el node, que és l'únic que té el registre. */
  function perCredencials(usuari, dic, cst, perfil) {
    if (!N303) {
      avis("No s'ha pogut carregar l'índex del node 303 (/db.node303.js). Recarrega la pàgina.");
      return;
    }
    const revisio = N303.revisa(usuari, dic, cst, perfil);
    if (!revisio.ok) {
      const text = N303.missatge(revisio.motiu);
      /* Una credencial rebutjada és un intent; un camp buit, no. */
      const compte = revisio.motiu === 'CORREU_NO_VALID' || revisio.motiu === 'DOMINI_NO_PERMES' ||
        revisio.motiu === 'NO_REGISTRAT';
      if (compte) fallada(text);
      else avis(text);
      if (revisio.motiu === 'SENSE_DIC') dicIn && dicIn.focus();
      else if (revisio.motiu === 'SENSE_CST') cstIn && cstIn.focus();
      else if (revisio.motiu === 'PERFIL_NO_VALID') { if (selPerfil) selPerfil.focus(); }
      else userIn.focus();
      return;
    }
    /* El perfil triat viatja amb la petició: el node comprova que sigui el
       de la fitxa. El DIC i el CST no es desen enlloc del dispositiu. */
    engega(usuari, 'credencials', { perfil: perfil }, { dic: dic, cst: cst, perfil: perfil });
  }

  if (sessioEl && nonce) {
    sessioEl.textContent = 'SESSIÓ ' + nonce.toUpperCase() + ' · CODI D\'UNA SOLA SESSIÓ';
  }

  const campUsuari = userIn ? campAnonim(userIn) : null;
  const campAcces = codeIn ? campCodi(codeIn, t => t.replace(/\D/g, ''), 6) : null;
  const campSessio = sessioIn ? campCodi(sessioIn, t => t.toLowerCase().replace(/[^a-z0-9]/g, ''), 8) : null;
  const campDic = dicIn ? campCodi(dicIn, t => t.toUpperCase().replace(/[^A-Z0-9]/g, ''), 20) : null;
  const campCst = cstIn ? campCodi(cstIn, t => t.toUpperCase().replace(/[^A-Z0-9]/g, ''), 16) : null;

  if (userIn && N0) {
    const ident = N0.identitat();
    if (ident && ident.usuari) {
      campUsuari.set(ident.usuari);
      pintaUsuari(ident.usuari, ident.metode);
    }

    /* Si s'omple DIC, CST o es tria un perfil, la via de credencials queda
       activada (l'interruptor es posa verd). */
    const activaSense = () => { if (checkSense) checkSense.checked = true; };
    if (dicIn) dicIn.addEventListener('input', () => { if (campDic.get()) activaSense(); });
    if (cstIn) cstIn.addEventListener('input', () => { if (campCst.get()) activaSense(); });
    if (selPerfil) selPerfil.addEventListener('change', () => { if (selPerfil.value) activaSense(); });
  }

  /* Cercle d'informació del desplegable de perfils: obre un submodal amb el
     significat de cada perfil (!user). */
  if (perfilInfo && perfilModal) {
    perfilInfo.addEventListener('click', () => { perfilModal.hidden = false; });
    if (perfilTanca) perfilTanca.addEventListener('click', () => { perfilModal.hidden = true; });
    perfilModal.addEventListener('click', e => { if (e.target === perfilModal) perfilModal.hidden = true; });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !perfilModal.hidden) {
        perfilModal.hidden = true;
        e.stopImmediatePropagation();
      }
    }, true);
  }

  if (botBtn) {
    botBtn.addEventListener('click', () => {
      if (!N0) return;
      const usuari = N0.normalitza(campUsuari.get());
      if (!N0.valid(usuari)) {
        avis('Escriu primer el teu usuari de Telegram, sense @ i sense espais.');
        userIn.focus();
        return;
      }
      const finestra = window.open(N0.botUrl(usuari, nonce), '_blank', 'noopener');
      if (!finestra) {
        avis('El navegador ha bloquejat la finestra. Obre @' + N0.BOT + ' i envia-hi /start.');
        return;
      }
      avis("S'ha obert @" + N0.BOT + '. Envia-hi /start i rebràs el codi d\'aquesta sessió (' +
        nonce.toUpperCase() + ').', true);
    });
  }

  if (form) {
    form.addEventListener('submit', e => {
      e.preventDefault();
      if (!N0) {
        avis("No s'ha pogut carregar el registre del node 0. Recarrega la pàgina.");
        return;
      }
      const usuari = N0.normalitza(campUsuari.get());
      const codi = campAcces.get();
      const sessioEscrita = campSessio ? campSessio.get() : '';
      const dic = campDic ? campDic.get() : '';
      const cst = campCst ? campCst.get() : '';
      const perfil = selPerfil ? selPerfil.value : '';

      /* Drecera del node 303: mana l'interruptor «sense Telegram». */
      if (checkSense && checkSense.checked) {
        perCredencials(usuari, dic, cst, perfil);
        return;
      }

      if (!N0.valid(usuari)) {
        avis('Usuari no vàlid: entre 5 i 32 caràcters (lletres, xifres o _), sense @.');
        userIn.focus();
        return;
      }
      if (codi.length !== 6) {
        avis('El codi ha de tenir sis xifres.');
        if (codeIn) codeIn.focus();
        return;
      }
      if (sessioEscrita.length !== 8) {
        avis('Cal escriure el codi de sessió (8 caràcters) que apareix sota el botó.');
        if (sessioIn) sessioIn.focus();
        return;
      }
      if (sessioEscrita.toLowerCase() !== nonce) {
        fallada('El codi de sessió no correspon a aquesta sessió. Escriu el codi de 8 caràcters que apareix a «SESSIÓ ' +
          nonce.toUpperCase() + ' · CODI D\'UNA SOLA SESSIÓ».');
        if (campSessio) campSessio.buida();
        if (sessioIn) sessioIn.focus();
        return;
      }
      if (!N0.verifica(usuari, codi, nonce)) {
        fallada('Codi de sis xifres incorrecte per a @' + usuari + '. Demana a @' + N0.BOT +
          ' el codi d\'aquesta sessió (' + nonce.toUpperCase() + '): l\'anterior ja no val.');
        if (campAcces) campAcces.buida();
        if (codeIn) codeIn.focus();
        return;
      }
      engega(usuari, 'telegram', null);
    });
  }
})();
