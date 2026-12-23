/* ==========================================================================
   STASI — NODE 0 · registre d'accés i telemetria (db.node0.js)

   Aquest fitxer és el registre del node 0: identificació, codi d'accés de
   sis xifres d'una sola sessió i cua de registres del dispositiu.

   - El codi caduca. Cada càrrega de la pàgina genera un nonce nou i el codi
     de sis xifres es deriva de "regcens|node0|<usuari>|<nonce>" (FNV-1a,
     mòdul 900000 + 100000). El bot @regcens_assemblearepcat_bot rep el
     nonce al paràmetre ?start= del bot i calcula exactament el mateix codi,
     de manera que tancar, recarregar o tornar a iniciar la sessió sempre
     demana un codi diferent.
   - L'únic que es manté idèntic per a cada usuari és el triple d'identitat:
     perfil de Telegram + IP + coordenades. El node rebutja un segon perfil
     de Telegram que arribi des de la mateixa IP i les mateixes coordenades.
   - Cada accés verificat genera un registre amb hora UTC, IP, coordenades
     i dades del proveïdor d'accés. Els registres s'envien a
     POST /api/node0/registre (base de dades del node) i es conserven
     també en aquest dispositiu com a còpia de seguretat.
   - L'accés sense Telegram (perfils ad, fx i at) es valida amb el registre
     del node 303 (db.node303.js) i queda registrat amb el mètode
     «credencials».
   ========================================================================== */
(function (root) {
  'use strict';

  var VERSIO = 4;
  var BOT = 'regcens_assemblearepcat_bot';
  var CLAU_IDENTITAT = 'stasi.node0.identitat';
  var CLAU_REGISTRES = 'stasi.node0.registres';
  var MAX_REGISTRES = 200;
  var ALFABET_NONCE = 'abcdefghijklmnopqrstuvwxyz0123456789';

  function magatzem() {
    try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch (e) { return null; }
  }
  function llegeix(clau) {
    var m = magatzem();
    if (!m) return null;
    try { return JSON.parse(m.getItem(clau) || 'null'); } catch (e) { return null; }
  }
  function desa(clau, valor) {
    var m = magatzem();
    if (!m) return;
    try { m.setItem(clau, JSON.stringify(valor)); } catch (e) {}
  }

  /* ------------------------------------------------------- administració
     Només aquests perfils identificats poden consultar el registre de
     connexions del node 0. El node comprova la mateixa llista quan lliura
     el token de sessió. */
  var CLAU_ADMIN_TOKEN = 'stasi.node0.adminToken';
  var ADMINS_TELEGRAM = ['arc_ct'];
  var ADMINS_CORREU = ['assemblearepcat@proton.me'];

  function magatzemAdmin() {
    try {
      if (typeof localStorage !== 'undefined') return localStorage;
      if (typeof sessionStorage !== 'undefined') return sessionStorage;
    } catch (e) {}
    return null;
  }
  function esAdmin(usuari, metode) {
    var n = normalitza(usuari);
    var ident = identitat();
    if (ident && ident.admin === true && normalitza(ident.usuari) === n) return true;
    if (metode === 'credencials' || n.indexOf('@') !== -1) {
      return ADMINS_CORREU.indexOf(n) !== -1;
    }
    return ADMINS_TELEGRAM.indexOf(n) !== -1;
  }
  function desaAdminToken(token) {
    var m = magatzemAdmin();
    if (!m) return;
    try {
      if (token) m.setItem(CLAU_ADMIN_TOKEN, String(token));
      else m.removeItem(CLAU_ADMIN_TOKEN);
    } catch (e) {}
  }
  function adminToken() {
    var m = magatzemAdmin();
    if (!m) return '';
    try { return m.getItem(CLAU_ADMIN_TOKEN) || ''; } catch (e) { return ''; }
  }
  /* El token val fins que expira (el node el signa amb 8 hores de marge). */
  function adminTokenActiu() {
    var t = adminToken();
    if (!t) return false;
    try {
      var p = String(t).split('.')[0].replace(/-/g, '+').replace(/_/g, '/');
      while (p.length % 4) p += '=';
      var d = JSON.parse(atob(p));
      return !!(d && typeof d.exp === 'number' && d.exp > Date.now());
    } catch (e) { return false; }
  }
  function esborraAdminToken() { desaAdminToken(''); }

  /* Codi d'accés admin (2 lletres + 4 xifres) enviat per correu. */
  function demanaCodiAdmin(cos) {
    var peticio;
    try {
      peticio = fetch('/api/node0/codi-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(cos)
      });
    } catch (e) { return Promise.resolve({ ok: false, motiu: 'XARXA' }); }
    return peticio.then(function (res) {
      return res.json().catch(function () { return { ok: false, motiu: 'ERROR' }; });
    }).catch(function () { return { ok: false, motiu: 'XARXA' }; });
  }
  function validaCodiAdmin(usuari, codi) {
    return demanaCodiAdmin({ accio: 'valida', usuari: usuari, codi: codi }).then(function (res) {
      if (res && res.ok && res.adminToken) desaAdminToken(res.adminToken);
      return res;
    });
  }
  function reenviaCodiAdmin(usuari) {
    return demanaCodiAdmin({ accio: 'reenvia', usuari: usuari });
  }
  /* El codi només s'envia quan l'admin prem el botó del menú d'ajustament. */
  function enviaCodiAdmin(usuari) {
    return demanaCodiAdmin({ accio: 'envia', usuari: usuari });
  }

  function normalitza(usuari) {
    return String(usuari || '').trim().replace(/^@+/, '').replace(/\s+/g, '').toLowerCase();
  }
  function valid(usuari) {
    return /^[a-z0-9_]{5,32}$/.test(String(usuari || ''));
  }

  /* Nonce de sessió: es genera a cada càrrega de la pàgina. */
  function nouNonce() {
    var bytes = new Uint8Array(8);
    try {
      if (root.crypto && root.crypto.getRandomValues) root.crypto.getRandomValues(bytes);
      else throw new Error('sense crypto');
    } catch (e) {
      for (var k = 0; k < bytes.length; k++) bytes[k] = Math.floor(Math.random() * 256);
    }
    var text = '';
    for (var i = 0; i < bytes.length; i++) text += ALFABET_NONCE.charAt(bytes[i] % ALFABET_NONCE.length);
    return text;
  }

  function hash(text) {
    var h = 0x811c9dc5;
    for (var i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = (h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)) >>> 0;
    }
    return h;
  }

  /* Codi de sis xifres d'aquesta sessió: canvia amb el nonce. */
  function codi(usuari, nonce) {
    var text = 'regcens|node0|' + normalitza(usuari) + '|' + String(nonce || '');
    return String(100000 + (hash(text) % 900000));
  }
  function verifica(usuari, codiAcces, nonce) {
    var n = normalitza(usuari);
    var xifres = String(codiAcces || '').replace(/\D/g, '');
    if (!valid(n) || xifres.length !== 6 || !nonce) return false;
    return xifres === codi(n, nonce);
  }
  /* El bot rep «node0-<usuari>-<nonce>». El guió no pot aparèixer en cap
     nom d'usuari de Telegram, així que el bot pot separar sense ambigüitat. */
  function botUrl(usuari, nonce) {
    return 'https://t.me/' + BOT + '?start=' +
      encodeURIComponent('node0-' + normalitza(usuari) + '-' + String(nonce || ''));
  }

  function uid() {
    try {
      if (root.crypto && root.crypto.randomUUID) return root.crypto.randomUUID();
    } catch (e) {}
    return 'n0-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }
  function dosDigits(n) { return String(n).padStart(2, '0'); }
  function horaUtc(data) {
    return dosDigits(data.getUTCHours()) + ':' + dosDigits(data.getUTCMinutes()) + ':' + dosDigits(data.getUTCSeconds());
  }

  function cua() { return llegeix(CLAU_REGISTRES) || []; }
  function desaCua(llista) { desa(CLAU_REGISTRES, llista.slice(-MAX_REGISTRES)); }

  function marcaSincronitzat(id) {
    var llista = cua();
    for (var i = 0; i < llista.length; i++) {
      if (llista[i] && llista[i].id === id) {
        llista[i].sincronitzat = true;
        desa(CLAU_REGISTRES, llista);
        return;
      }
    }
  }
  function descarta(id) {
    var llista = cua().filter(function (rec) { return !rec || rec.id !== id; });
    desa(CLAU_REGISTRES, llista);
  }

  /* Envia el registre al node. «extra» viatja a la petició però no es desa
     al dispositiu (per exemple el DIC i el CST, que només valida el node).
     Retorna null si el node no respon. */
  function cridaIntents(metode) {
    var peticio;
    try {
      peticio = fetch('/api/node0/intent', {
        method: metode,
        headers: metode === 'POST' ? { 'Content-Type': 'application/json' } : {},
        body: metode === 'POST' ? '{}' : undefined,
        credentials: 'same-origin'
      });
    } catch (e) {
      return Promise.resolve(null);
    }
    if (!peticio || !peticio.then) return Promise.resolve(null);
    return peticio.then(function (res) {
      return res.json().catch(function () { return null; });
    }).catch(function () { return null; });
  }

  function envia(rec, extra) {
    var cos = rec;
    if (extra) {
      cos = {};
      for (var k in rec) {
        if (Object.prototype.hasOwnProperty.call(rec, k)) cos[k] = rec[k];
      }
      for (var j in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, j)) cos[j] = extra[j];
      }
    }
    var peticio;
    try {
      peticio = fetch('/api/node0/registre', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cos),
        keepalive: true
      });
    } catch (e) {
      return Promise.resolve(null);
    }
    if (!peticio || !peticio.then) return Promise.resolve(null);
    return peticio.then(function (res) {
      return res.json().then(function (cos) {
        if (cos && typeof cos === 'object') {
          if (cos.ok === undefined) cos.ok = res.ok;
          return cos;
        }
        return { ok: res.ok };
      }).catch(function () { return { ok: res.ok }; });
    }).catch(function () { return null; });
  }

  function registra(rec) {
    var llista = cua();
    llista.push(rec);
    desaCua(llista);
    envia(rec).then(function (res) {
      if (res && res.ok) marcaSincronitzat(rec.id);
      else if (res && res.ok === false) descarta(rec.id);
    });
    return rec;
  }

  function identitat() {
    return llegeix(CLAU_IDENTITAT);
  }

  /* ------------------------------------------------------- intents d'accés
     Quatre intents per sessió. En esgotar-los, el node queda bloquejat
     10 minuts; passat aquest temps només es reobre si la IP i les
     coordenades són iguals o semblants a les de l'últim intent.
     El node també compta els intents per IP a la seva base de dades, així
     que el bloqueig no depèn només d'aquest dispositiu. */
  var CLAU_INTENTS = 'stasi.node0.intents';
  var INTENTS_MAX = 4;
  var BLOQUEIG_MS = 10 * 60 * 1000;

  function entornNet(e) {
    return {
      ip: (e && e.ip) || '',
      coords: (e && e.coords) || '',
      lat: (e && typeof e.lat === 'number') ? e.lat : null,
      lon: (e && typeof e.lon === 'number') ? e.lon : null
    };
  }
  function estatIntents() {
    var e = llegeix(CLAU_INTENTS);
    if (!e || typeof e.restants !== 'number') {
      e = { restants: INTENTS_MAX, bloquejat_fins: 0, ip: '', coords: '', lat: null, lon: null, ts: new Date().toISOString() };
      desa(CLAU_INTENTS, e);
    }
    return e;
  }
  function reiniciaIntents(entorn) {
    var e = entornNet(entorn);
    e.restants = INTENTS_MAX;
    e.bloquejat_fins = 0;
    e.ts = new Date().toISOString();
    desa(CLAU_INTENTS, e);
    return e;
  }
  function descomptaIntents(entorn) {
    var e = estatIntents();
    var n = entornNet(entorn);
    e.ip = n.ip; e.coords = n.coords; e.lat = n.lat; e.lon = n.lon;
    e.restants = Math.max(0, (e.restants || 0) - 1);
    if (e.restants === 0) e.bloquejat_fins = Date.now() + BLOQUEIG_MS;
    e.ts = new Date().toISOString();
    desa(CLAU_INTENTS, e);
    return e.restants;
  }
  /* Mateixa IP o mateix /24 (xarxa del proveïdor). */
  function ipsSemblants(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;
    var pa = String(a).split('.'), pb = String(b).split('.');
    return pa.length === 4 && pb.length === 4 &&
      pa[0] === pb[0] && pa[1] === pb[1] && pa[2] === pb[2];
  }
  /* Mateixes coordenades o fins a ~5 km de distància. */
  function coordsSemblants(a, b) {
    if (a.lat === null || a.lon === null || b.lat === null || b.lon === null) {
      return !!a.coords && a.coords === b.coords;
    }
    return Math.abs(a.lat - b.lat) <= 0.05 && Math.abs(a.lon - b.lon) <= 0.05;
  }
  function intentsRestants() {
    var e = estatIntents();
    return (e.bloquejat_fins && Date.now() < e.bloquejat_fins) ? 0 : (e.restants || 0);
  }
  /* { ok: true, restants } o { ok: false, motiu: BLOQUEJAT | ENTORN_DIFERENT } */
  /* El node compta un intent fallit per IP i retorna el seu comptador. */
  function comptaAlNode() {
    return cridaIntents('POST');
  }
  /* Estat del comptador de la IP al node, sense comptar res. */
  function estatAlNode() {
    return cridaIntents('GET');
  }

  function potReintentar(entorn) {
    var e = estatIntents();
    if (!e.bloquejat_fins && (e.restants || 0) > 0) return { ok: true, restants: e.restants };
    if (!e.bloquejat_fins) {
      e.bloquejat_fins = Date.now() + BLOQUEIG_MS;
      desa(CLAU_INTENTS, e);
    }
    var restant = e.bloquejat_fins - Date.now();
    if (restant > 0) return { ok: false, motiu: 'BLOQUEJAT', restant: restant, restants: 0 };

    var ara = entornNet(entorn);
    var abans = entornNet(e);
    if (!ipsSemblants(abans.ip, ara.ip) || !coordsSemblants(abans, ara)) {
      return { ok: false, motiu: 'ENTORN_DIFERENT', restants: 0 };
    }
    reiniciaIntents(ara);
    return { ok: true, restants: INTENTS_MAX, reiniciat: true };
  }

  /* Alta de l'accés verificat. El codi no es desa: cada sessió en demana un
     de nou. Resol { ok: true } o el rebuig del node ({ ok: false, motiu }). */
  function entra(usuari, dades, metode, credencials) {
    var n = normalitza(usuari);
    var ara = new Date();
    var telegram = n.indexOf('@') === -1;
    var rec = {
      node: 'node0',
      versio: VERSIO,
      id: uid(),
      ts_utc: ara.toISOString(),
      hora_utc: horaUtc(ara),
      usuari: telegram ? '@' + n : n,
      metode: metode || 'telegram'
    };
    for (var clau in dades) {
      if (Object.prototype.hasOwnProperty.call(dades, clau)) rec[clau] = dades[clau];
    }
    rec.hora_utc = rec.hora_utc || horaUtc(ara);

    var llista = cua();
    llista.push(rec);
    desaCua(llista);

    return envia(rec, credencials).then(function (res) {
      if (res && res.ok === false) {
        descarta(rec.id);
        return res;
      }
      desa(CLAU_IDENTITAT, {
        usuari: n,
        metode: rec.metode,
        ts_utc: rec.ts_utc,
        admin: !!(res && res.admin),
        correu: (res && res.correu) || (rec.metode === 'credencials' ? rec.usuari : '')
      });
      if (res && res.ok) marcaSincronitzat(rec.id);
      /* Cada inici de sessió obliga a demanar un codi nou: el token anterior no val. */
      desaAdminToken('');
      return {
        ok: true,
        id: rec.id,
        sincronitzat: !!(res && res.ok),
        admin: !!(res && res.admin),
        correu: (res && res.correu) || (rec.metode === 'credencials' ? rec.usuari : '')
      };
    });
  }

  function registres() {
    return cua();
  }

  /* Etiqueta de l'usuari identificat: @perfil de Telegram o correu de Proton. */
  function etiquetaUsuari(usuari, metode) {
    var n = normalitza(usuari);
    if (metode === 'credencials' || n.indexOf('@') !== -1) return n;
    return '@' + n;
  }

  /* Registre de connexió i desconnexió a nom de l'usuari, sigui quina sigui
     la IP de connexió. No compta intents ni aplica el 3FA: només anota
     l'esdeveniment al node. La desconnexió només es pot anotar si abans
     s'ha anotat la connexió en aquesta mateixa càrrega de pàgina. */
  var sessioOberta = false;
  function logConnexio(esdeveniment, extra) {
    var event = esdeveniment === 'desconnexio' ? 'desconnexio' : 'connexio';
    if (event === 'connexio') {
      sessioOberta = true;
    } else {
      if (!sessioOberta) return Promise.resolve(null);
      sessioOberta = false;
    }
    var ident = identitat();
    if (!ident || !ident.usuari) return Promise.resolve(null);
    var cos = {
      esdeveniment: event,
      usuari: etiquetaUsuari(ident.usuari, ident.metode),
      metode: ident.metode || '',
      ts_utc: new Date().toISOString()
    };
    if (extra && typeof extra === 'object') {
      var camps = ['lloc', 'coords', 'ciutat', 'pais'];
      for (var i = 0; i < camps.length; i++) {
        if (extra[camps[i]]) cos[camps[i]] = String(extra[camps[i]]);
      }
    }
    var text = JSON.stringify(cos);
    try {
      if (event === 'desconnexio' && root.navigator && root.navigator.sendBeacon) {
        var blob = new Blob([text], { type: 'application/json' });
        if (root.navigator.sendBeacon('/api/node0/connexio', blob)) return Promise.resolve({ ok: true });
      }
    } catch (e) {}
    try {
      return fetch('/api/node0/connexio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: text,
        credentials: 'same-origin',
        keepalive: true
      }).then(function (res) {
        return res.json().catch(function () { return { ok: res.ok }; });
      }).catch(function () { return null; });
    } catch (e) {
      return Promise.resolve(null);
    }
  }

  function exportaJs() {
    return '/* STASI · NODE 0 — còpia del registre d\'accés del dispositiu */\n' +
      'export const NODE0_REGISTRES = ' + JSON.stringify(registres(), null, 2) + ';\n';
  }

  var API = {
    VERSIO: VERSIO,
    BOT: BOT,
    normalitza: normalitza,
    valid: valid,
    nouNonce: nouNonce,
    codi: codi,
    verifica: verifica,
    botUrl: botUrl,
    identitat: identitat,
    INTENTS_MAX: INTENTS_MAX,
    BLOQUEIG_MS: BLOQUEIG_MS,
    estatIntents: estatIntents,
    intentsRestants: intentsRestants,
    descomptaIntents: descomptaIntents,
    reiniciaIntents: reiniciaIntents,
    potReintentar: potReintentar,
    comptaAlNode: comptaAlNode,
    estatAlNode: estatAlNode,
    entra: entra,
    registra: registra,
    registres: registres,
    etiquetaUsuari: etiquetaUsuari,
    esAdmin: esAdmin,
    adminToken: adminToken,
    adminTokenActiu: adminTokenActiu,
    desaAdminToken: desaAdminToken,
    esborraAdminToken: esborraAdminToken,
    validaCodiAdmin: validaCodiAdmin,
    reenviaCodiAdmin: reenviaCodiAdmin,
    enviaCodiAdmin: enviaCodiAdmin,
    logConnexio: logConnexio,
    exportaJs: exportaJs
  };

  root.NODE0 = API;
  if (typeof module === 'object' && module.exports) module.exports = API;
})(typeof globalThis !== 'undefined' ? globalThis : this);
