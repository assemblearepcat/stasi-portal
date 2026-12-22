/* ==========================================================================
   STASI — Worker del lloc: assets estàtics + API del node 0
   POST /api/node0/registre   alta d'un accés verificat (D1, binding DB)
   GET  /api/node0/registre.js exportació del registre (clau d'administració)
   ========================================================================== */

const CAPS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store'
};

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: CAPS
  });
}

let esquemaFet = false;

async function esquema(env) {
  if (esquemaFet) return;
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS node0_registres (
      id TEXT PRIMARY KEY,
      ts_utc TEXT NOT NULL,
      hora_utc TEXT,
      usuari TEXT NOT NULL,
      metode TEXT,
      ip TEXT,
      ip_cf TEXT,
      lat REAL,
      lon REAL,
      coords TEXT,
      proveidor TEXT,
      ciutat TEXT,
      pais TEXT,
      codi_pais TEXT,
      zona TEXT,
      navegador TEXT,
      url TEXT,
      referent TEXT,
      dades TEXT
    )`
  ).run();
  await env.DB.prepare(
    'CREATE INDEX IF NOT EXISTS node0_registres_ts ON node0_registres (ts_utc)'
  ).run();
  /* Intents d'accés per IP: el node compta els seus, no només el navegador. */
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS node0_intents (
      ip TEXT PRIMARY KEY,
      intents INTEGER NOT NULL,
      bloquejat_fins INTEGER NOT NULL DEFAULT 0,
      ts_utc TEXT
    )`
  ).run();
  /* Configuració interna del node (secret del webhook de Telegram). */
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS node0_config (
      clau TEXT PRIMARY KEY,
      valor TEXT NOT NULL,
      ts_utc TEXT
    )`
  ).run();
  /* Registre de connexió i desconnexió a nom de l'usuari identificat.
     No depèn de la IP: el mateix usuari pot connectar des de xarxes diferents. */
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS node0_connexions (
      id TEXT PRIMARY KEY,
      ts_utc TEXT NOT NULL,
      usuari TEXT NOT NULL,
      metode TEXT,
      esdeveniment TEXT NOT NULL,
      ip_cf TEXT,
      coords TEXT,
      ciutat TEXT,
      pais TEXT
    )`
  ).run();
  await env.DB.prepare(
    'CREATE INDEX IF NOT EXISTS node0_connexions_usuari ON node0_connexions (usuari, ts_utc)'
  ).run();
  esquemaFet = true;
}

const INTENTS_MAX = 4;
const BLOQUEIG_MS = 10 * 60 * 1000;

async function desaIntents(env, ip, intents, fins) {
  await env.DB.prepare(
    `INSERT INTO node0_intents (ip, intents, bloquejat_fins, ts_utc) VALUES (?,?,?,?)
     ON CONFLICT(ip) DO UPDATE SET
       intents = excluded.intents,
       bloquejat_fins = excluded.bloquejat_fins,
       ts_utc = excluded.ts_utc`
  ).bind(ip, intents, fins, new Date().toISOString()).run();
}

/* Estat del comptador d'una IP, reiniciant-lo si el bloqueig ha vençut. */
async function estatIntents(env, ip) {
  await esquema(env);
  const ara = Date.now();
  const fila = await env.DB.prepare(
    'SELECT intents, bloquejat_fins FROM node0_intents WHERE ip = ?'
  ).bind(ip).first();

  let restants = fila ? Number(fila.intents) : INTENTS_MAX;
  let fins = fila ? Number(fila.bloquejat_fins) || 0 : 0;
  if (!isFinite(restants)) restants = INTENTS_MAX;

  if (fins && ara >= fins) {
    restants = INTENTS_MAX;
    fins = 0;
    await desaIntents(env, ip, restants, fins);
  }
  return { restants: fins && ara < fins ? 0 : restants, restant_ms: fins > ara ? fins - ara : 0 };
}

/* Compta un intent fallit (o reinicia el comptador si l'accés ha estat bo). */
async function comptaIntents(env, ip, reinicia) {
  await esquema(env);
  const ara = Date.now();
  const fila = await env.DB.prepare(
    'SELECT intents, bloquejat_fins FROM node0_intents WHERE ip = ?'
  ).bind(ip).first();

  let restants = fila ? Number(fila.intents) : INTENTS_MAX;
  let fins = fila ? Number(fila.bloquejat_fins) || 0 : 0;
  if (!isFinite(restants)) restants = INTENTS_MAX;

  if (fins && ara >= fins) { restants = INTENTS_MAX; fins = 0; }

  if (reinicia) {
    restants = INTENTS_MAX;
    fins = 0;
  } else if (!(fins && ara < fins)) {
    restants = Math.max(0, restants - 1);
    if (restants === 0) fins = ara + BLOQUEIG_MS;
  }

  await desaIntents(env, ip, restants, fins);
  return { restants: fins && ara < fins ? 0 : restants, restant_ms: fins > ara ? fins - ara : 0 };
}

/* GET: estat del comptador. POST: compta un intent fallit. Sempre per IP. */
async function intentsEndpoint(request, env, url) {
  if (!env.DB) return json({ ok: false, motiu: 'SENSE_BASE_DE_DADES' }, 503);
  const ip = request.headers.get('cf-connecting-ip') || '';
  if (!ip) return json({ ok: false, motiu: 'SENSE_IP' }, 400);

  await esquema(env);

  if (request.method === 'GET' || request.method === 'HEAD') {
    const e = await estatIntents(env, ip);
    return json({ ok: true, restants: e.restants, restant_ms: e.restant_ms, maxim: INTENTS_MAX });
  }
  if (request.method !== 'POST') return json({ ok: false, motiu: 'METODE_NO_PERMES' }, 405);

  const origen = request.headers.get('Origin');
  if (origen && origen !== url.origin) return json({ ok: false, motiu: 'ORIGEN_NO_AUTORITZAT' }, 403);

  const e = await comptaIntents(env, ip, false);
  return json({ ok: true, restants: e.restants, restant_ms: e.restant_ms, maxim: INTENTS_MAX });
}

function text(valor, maxim) {
  if (valor === null || valor === undefined) return '';
  return String(valor).slice(0, maxim || 300);
}

function nombre(valor) {
  const n = Number(valor);
  return isFinite(n) ? n : null;
}

/* Registre privat del node 303 (secret NODE303_REGISTRE de l'entorn).
   Conté correu → perfil, DIC i CST. No surt mai del Worker. */
function registre303(env) {
  if (!env.NODE303_REGISTRE) return null;
  try {
    const j = JSON.parse(env.NODE303_REGISTRE);
    return j && typeof j === 'object' ? j : null;
  } catch (e) {
    return null;
  }
}

function igual(a, b) {
  const x = String(a === null || a === undefined ? '' : a).trim().toUpperCase();
  const y = String(b === null || b === undefined ? '' : b).trim().toUpperCase();
  if (!x.length || x.length !== y.length) return false;
  let dif = 0;
  for (let i = 0; i < x.length; i++) dif |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return dif === 0;
}

/* Valida DIC i CST contra el registre privat. Retorna el motiu o null. */
function motiuCredencials(env, correu, dic, cst, perfil) {
  const registre = registre303(env);
  if (!registre) return 'NODE303_NO_CONFIGURAT';
  if (!Object.prototype.hasOwnProperty.call(registre, correu)) return 'NO_REGISTRAT';
  const fitxa = registre[correu];
  if (!fitxa || !fitxa.dic || !fitxa.cst) return 'FITXA_INCOMPLETA';
  if (!igual(dic, fitxa.dic) || !igual(cst, fitxa.cst)) return 'CREDENCIALS_NO_VALIDES';
  if (String(fitxa.perfil || '').toLowerCase() !== perfil) return 'PERFIL_NO_COINCIDEIX';
  return null;
}

async function desaRegistre(request, env, url) {
  if (request.method !== 'POST') return json({ ok: false, motiu: 'METODE_NO_PERMES' }, 405);
  if (!env.DB) return json({ ok: false, motiu: 'SENSE_BASE_DE_DADES' }, 503);

  const origen = request.headers.get('Origin');
  if (origen && origen !== url.origin) return json({ ok: false, motiu: 'ORIGEN_NO_AUTORITZAT' }, 403);

  let cos;
  try {
    cos = await request.json();
  } catch (e) {
    return json({ ok: false, motiu: 'COS_NO_VALID' }, 400);
  }

  /* IP de l'encarregat del node (no la que declara el navegador). */
  const ipCf = request.headers.get('cf-connecting-ip') || text(cos.ip, 64);

  /* Dues vies d'accés: perfil de Telegram o credencials del node 303. */
  const metode = text(cos.metode, 24) || 'telegram';
  let etiqueta;
  if (metode === 'credencials') {
    etiqueta = text(cos.usuari, 120).trim().toLowerCase();
    /* Només correu de Proton: cap altre proveïdor no és vàlid al node. */
    if (!/^[^\s@]{1,64}@(proton\.me|protonmail\.com|pm\.me)$/.test(etiqueta)) {
      return json({ ok: false, motiu: 'CORREU_NO_PERMES' }, 400);
    }
    const perfilTriat = text(cos.perfil, 8).toLowerCase();
    if (!/^(ad|fx|at)$/.test(perfilTriat)) {
      return json({ ok: false, motiu: 'PERFIL_NO_VALID' }, 400);
    }
    /* El DIC i el CST només es poden validar aquí, mai al navegador. */
    const motiu = motiuCredencials(env, etiqueta, cos.dic, cos.cst, perfilTriat);
    if (motiu) {
      const compte = motiu === 'NODE303_NO_CONFIGURAT'
        ? { restants: null, restant_ms: 0 }
        : await comptaIntents(env, ipCf, false);
      return json(
        { ok: false, motiu: motiu, restants: compte.restants, restant_ms: compte.restant_ms },
        motiu === 'NODE303_NO_CONFIGURAT' ? 503 : 403
      );
    }
  } else {
    const usuari = text(cos.usuari, 64).replace(/^@+/, '').toLowerCase();
    if (!/^[a-z0-9_]{5,32}$/.test(usuari)) return json({ ok: false, motiu: 'USUARI_NO_VALID' }, 400);
    etiqueta = '@' + usuari;
  }

  const id = text(cos.id, 80) || crypto.randomUUID();

  const dades = {
    lat: nombre(cos.lat),
    lon: nombre(cos.lon),
    coords: text(cos.coords, 80),
    proveidor: text(cos.proveidor, 160),
    ciutat: text(cos.ciutat, 120),
    pais: text(cos.pais, 120),
    codi_pais: text(cos.codi_pais, 8),
    zona: text(cos.zona, 80),
    navegador: text(cos.navegador, 400),
    idioma: text(cos.idioma, 40),
    pantalla: text(cos.pantalla, 40),
    perfil: text(cos.perfil, 8)
  };

  await esquema(env);

  /* Bloqueig per IP: si el node ha esgotat els intents, no accepta res. */
  const estatIp = await estatIntents(env, ipCf);
  if (estatIp.restants <= 0) {
    return json({ ok: false, motiu: 'INTENTS_ESGOTATS', restant_ms: estatIp.restant_ms }, 429);
  }

  /* 3FA: el triple perfil de Telegram + IP + coordenades ha de ser sempre el
     mateix. Si aquesta IP i aquestes coordenades ja consten amb un altre
     perfil de Telegram, el segon perfil no pot entrar: dos comptes al mateix
     telèfon comparteixen IP i coordenades. */
  if (metode === 'telegram') {
    const ip = ipCf || text(cos.ip, 64);
    if (ip && dades.coords) {
      const { results } = await env.DB.prepare(
        "SELECT usuari FROM node0_registres WHERE ip_cf = ? AND coords = ? AND metode = 'telegram' AND usuari <> ? LIMIT 1"
      ).bind(ip, dades.coords, etiqueta).all();
      const vinculat = results && results[0] && results[0].usuari;
      if (vinculat) {
        const compte = await comptaIntents(env, ipCf, false);
        return json(
          { ok: false, motiu: 'IDENTITAT_DUPLICADA', vinculat: vinculat, restants: compte.restants, restant_ms: compte.restant_ms },
          409
        );
      }
    }
  }

  await env.DB.prepare(
    `INSERT OR REPLACE INTO node0_registres
      (id, ts_utc, hora_utc, usuari, metode, ip, ip_cf, lat, lon, coords,
       proveidor, ciutat, pais, codi_pais, zona, navegador, url, referent, dades)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).bind(
    id,
    text(cos.ts_utc, 40) || new Date().toISOString(),
    text(cos.hora_utc, 16),
    etiqueta,
    metode,
    text(cos.ip, 64),
    ipCf,
    dades.lat,
    dades.lon,
    dades.coords,
    dades.proveidor,
    dades.ciutat,
    dades.pais,
    dades.codi_pais,
    dades.zona,
    dades.navegador,
    text(cos.url, 500),
    text(cos.referent, 500),
    JSON.stringify(dades)
  ).run();

  /* Accés concedit: la IP recupera el comptador sencer. */
  await comptaIntents(env, ipCf, true);

  return json({ ok: true, id: id });
}

/* Connexió / desconnexió a nom de l'usuari identificat: @perfil de Telegram
   o correu de Proton. No compta intents ni aplica el 3FA: només anota
   l'esdeveniment, sigui quina sigui la IP de connexió. */
async function desaConnexio(request, env, url) {
  if (request.method !== 'POST') return json({ ok: false, motiu: 'METODE_NO_PERMES' }, 405);
  if (!env.DB) return json({ ok: false, motiu: 'SENSE_BASE_DE_DADES' }, 503);

  const origen = request.headers.get('Origin');
  if (origen && origen !== url.origin) return json({ ok: false, motiu: 'ORIGEN_NO_AUTORITZAT' }, 403);

  let cos;
  try {
    cos = await request.json();
  } catch (e) {
    return json({ ok: false, motiu: 'COS_NO_VALID' }, 400);
  }

  const etiqueta = text(cos.usuari, 120).trim().toLowerCase();
  const esCorreu = /^[^\s@]{1,64}@(proton\.me|protonmail\.com|pm\.me)$/.test(etiqueta);
  const esPerfil = /^@[a-z0-9_]{5,32}$/.test(etiqueta);
  if (!esCorreu && !esPerfil) return json({ ok: false, motiu: 'USUARI_NO_VALID' }, 400);

  const esdeveniment = cos.esdeveniment === 'desconnexio' ? 'desconnexio' : 'connexio';
  await esquema(env);
  await env.DB.prepare(
    `INSERT INTO node0_connexions (id, ts_utc, usuari, metode, esdeveniment, ip_cf, coords, ciutat, pais)
     VALUES (?,?,?,?,?,?,?,?,?)`
  ).bind(
    crypto.randomUUID(),
    text(cos.ts_utc, 40) || new Date().toISOString(),
    etiqueta,
    esCorreu ? 'credencials' : 'telegram',
    esdeveniment,
    request.headers.get('cf-connecting-ip') || '',
    text(cos.coords, 80),
    text(cos.ciutat, 120),
    text(cos.pais, 120)
  ).run();

  return json({ ok: true, esdeveniment: esdeveniment, usuari: etiqueta });
}

async function exportaRegistre(request, env, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return json({ ok: false, motiu: 'METODE_NO_PERMES' }, 405);
  }
  const clau = env.NODE0_ADMIN_KEY;
  if (!clau) return json({ ok: false, motiu: 'EXPORTACIO_NO_CONFIGURADA' }, 503);
  if (url.searchParams.get('clau') !== clau) return json({ ok: false, motiu: 'CLAU_NO_VALIDA' }, 403);
  if (!env.DB) return json({ ok: false, motiu: 'SENSE_BASE_DE_DADES' }, 503);

  await esquema(env);
  const { results } = await env.DB.prepare(
    'SELECT * FROM node0_registres ORDER BY ts_utc ASC LIMIT 5000'
  ).all();

  const cos = '/* STASI · NODE 0 — exportació del registre d\'accés */\n' +
    'export const NODE0_REGISTRES = ' + JSON.stringify(results || [], null, 2) + ';\n';

  return new Response(cos, {
    status: 200,
    headers: {
      'content-type': 'application/javascript; charset=utf-8',
      'cache-control': 'no-store',
      'content-disposition': 'inline; filename="db.node0.js"'
    }
  });
}

/* ==========================================================================
   BOT DE TELEGRAM · @regcens_assemblearepcat_bot

   El web obre t.me/<bot>?start=node0-<usuari>-<nonce>. El bot ha de calcular
   el mateix codi de sis xifres que espera la pàgina i enviar-lo al xat.
   Aquí hi ha el receptor del webhook i el càlcul, idèntic al del navegador.

   Secrets de l'entorn:
     TELEGRAM_BOT_TOKEN       token del bot (BotFather)
     TELEGRAM_WEBHOOK_SECRET  cadena secreta per validar les crides de Telegram
   ========================================================================== */

function node0Codi(usuari, nonce) {
  const text = 'regcens|node0|' + usuari + '|' + nonce;
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = (h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)) >>> 0;
  }
  return String(100000 + (h % 900000));
}

function netejaUsuari(valor) {
  return String(valor || '').trim().replace(/^@+/, '').replace(/\s+/g, '').toLowerCase();
}

/* «node0-<usuari>-<nonce>» o només «<nonce>». El guió no pot aparèixer en
   un nom d'usuari de Telegram, així que el darrer tram és sempre el nonce. */
function payloadNode0(argument) {
  const arg = String(argument || '').trim();
  if (!arg) return { usuari: '', nonce: '' };
  if (arg.toLowerCase().startsWith('node0-')) {
    const resta = arg.slice('node0-'.length);
    const tall = resta.lastIndexOf('-');
    if (tall <= 0) return { usuari: '', nonce: '' };
    return { usuari: netejaUsuari(resta.slice(0, tall)), nonce: resta.slice(tall + 1).toLowerCase() };
  }
  return { usuari: '', nonce: arg.toLowerCase() };
}

/* Secret del webhook: si no ve de l'entorn, el genera el node i el desa a la
   D1. Així no cal que ningú copiï cap valor a mà. */
async function secretWebhook(env) {
  if (env.TELEGRAM_WEBHOOK_SECRET) return env.TELEGRAM_WEBHOOK_SECRET;
  if (!env.DB) return '';
  await esquema(env);
  const fila = await env.DB.prepare(
    'SELECT valor FROM node0_config WHERE clau = ?'
  ).bind('telegram_webhook_secret').first();
  if (fila && fila.valor) return fila.valor;

  const nou = 'wh_' + crypto.randomUUID().replace(/-/g, '') +
    crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  await env.DB.prepare(
    'INSERT OR REPLACE INTO node0_config (clau, valor, ts_utc) VALUES (?,?,?)'
  ).bind('telegram_webhook_secret', nou, new Date().toISOString()).run();
  return nou;
}

async function telegramApi(env, metode, cos) {
  const res = await fetch('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/' + metode, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(cos)
  });
  return res.json().catch(() => null);
}

async function telegramEnvia(env, xat, text) {
  return telegramApi(env, 'sendMessage', {
    chat_id: xat,
    text: text,
    parse_mode: 'HTML',
    disable_web_page_preview: true
  });
}

function missatgeAjuda() {
  return 'STASI · NODE 0\n\n' +
    'Obre el botó <b>DEMANAR EL CODI AL BOT</b> des de la pàgina del node 0 ' +
    'perquè el codi quedi lligat a la sessió.\n\n' +
    'Si ja tens la pantalla oberta, envia:\n' +
    '<code>/codi CODI_DE_SESSIÓ</code>\n' +
    'amb el codi de sessió que apareix sota el botó.';
}

async function telegramWebhook(request, env) {
  if (request.method !== 'POST') return json({ ok: false, motiu: 'METODE_NO_PERMES' }, 405);
  if (!env.TELEGRAM_BOT_TOKEN) return json({ ok: false, motiu: 'BOT_NO_CONFIGURAT' }, 503);

  const secret = await secretWebhook(env);
  if (secret && request.headers.get('x-telegram-bot-api-secret-token') !== secret) {
    return json({ ok: false, motiu: 'SECRET_NO_VALID' }, 403);
  }

  let update;
  try {
    update = await request.json();
  } catch (e) {
    return json({ ok: false, motiu: 'COS_NO_VALID' }, 400);
  }

  const missatge = update && (update.message || update.edited_message);
  if (!missatge || !missatge.text || !missatge.chat) return json({ ok: true });

  const xat = missatge.chat.id;
  const text = String(missatge.text).trim();
  const ordre = text.split(/\s+/)[0].toLowerCase();
  const argument = (text.split(/\s+/)[1] || '').trim();

  /* Perfil real de Telegram: mana sobre el que digui l'enllaç. */
  const perfilReal = netejaUsuari(missatge.from && missatge.from.username);

  let usuari = perfilReal;
  let nonce = '';

  if (ordre === '/start' || ordre === '/codi' || ordre.startsWith('/start@') || ordre.startsWith('/codi@')) {
    const dades = payloadNode0(argument);
    nonce = dades.nonce;
    if (dades.usuari) usuari = perfilReal || dades.usuari;
  } else {
    await telegramEnvia(env, xat, missatgeAjuda());
    return json({ ok: true });
  }

  if (!nonce || !/^[a-z0-9]{8}$/.test(nonce)) {
    await telegramEnvia(env, xat, missatgeAjuda());
    return json({ ok: true, motiu: 'SENSE_NONCE' });
  }

  if (!/^[a-z0-9_]{5,32}$/.test(usuari)) {
    await telegramEnvia(env, xat,
      'STASI · NODE 0\n\nNo has pogut identificar el teu perfil de Telegram.\n' +
      'Els comptes sense nom d\'usuari no poden entrar al node 0.');
    return json({ ok: true, motiu: 'SENSE_USUARI' });
  }

  const codi = node0Codi(usuari, nonce);
  const resposta = 'STASI · NODE 0\n\n' +
    'Codi d\'accés: <b>' + codi + '</b>\n' +
    'Perfil: @' + usuari + '\n' +
    'Sessió: ' + nonce.toUpperCase() + '\n\n' +
    'Vàlid només per a aquesta sessió. Torna al web i escriu-lo abans de tancar ' +
    'o recarregar la pàgina: si la recarregues, caldrà demanar-ne un de nou.';

  const res = await telegramEnvia(env, xat, resposta);
  return json({ ok: true, enviat: !!(res && res.ok) });
}

/* Registre del webhook: /api/telegram/setup?clau=<TELEGRAM_WEBHOOK_SECRET>
   Sense ?clau torna l'estat (getWebhookInfo). */
async function telegramSetup(request, env, url) {
  if (!env.TELEGRAM_BOT_TOKEN) return json({ ok: false, motiu: 'BOT_NO_CONFIGURAT' }, 503);

  /* Si el secret ve de l'entorn, cal la clau a la URL; si el genera el node,
     n'hi ha prou d'obrir aquesta adreça. */
  if (env.TELEGRAM_WEBHOOK_SECRET && url.searchParams.get('clau') !== env.TELEGRAM_WEBHOOK_SECRET) {
    return json({ ok: false, motiu: 'CLAU_NO_VALIDA' }, 403);
  }

  const secret = await secretWebhook(env);

  if (url.searchParams.get('estat') === '1') {
    const info = await telegramApi(env, 'getWebhookInfo', {});
    return json({ ok: !!(info && info.ok), telegram: info });
  }

  const desti = url.origin + '/api/telegram/webhook';
  const res = await telegramApi(env, 'setWebhook', {
    url: desti,
    secret_token: secret || undefined,
    allowed_updates: ['message']
  });
  return json({ ok: !!(res && res.ok), desti: desti, telegram: res }, res && res.ok ? 200 : 502);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/node0/registre') return desaRegistre(request, env, url);
    if (url.pathname === '/api/node0/registre.js') return exportaRegistre(request, env, url);
    if (url.pathname === '/api/node0/intent') return intentsEndpoint(request, env, url);
    if (url.pathname === '/api/node0/connexio') return desaConnexio(request, env, url);
    if (url.pathname === '/api/telegram/webhook') return telegramWebhook(request, env);
    if (url.pathname === '/api/telegram/setup') return telegramSetup(request, env, url);

    return env.ASSETS.fetch(request);
  }
};
