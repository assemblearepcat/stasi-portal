/* ==========================================================================
   STASI — Worker del lloc: assets estàtics + API del node 0
   POST /api/node0/registre   alta d'un accés verificat (D1, binding DB)
   GET  /api/node0/registre.js exportació del registre (clau d'administració)
   POST /api/node0/codi-admin  valida o reenvia el codi d'accés admin (2 lletres + 4 xifres)
   GET  /api/node0/connexions registre de connexions (token admin de sessió)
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
      pais TEXT,
      lloc TEXT
    )`
  ).run();
  await env.DB.prepare(
    'CREATE INDEX IF NOT EXISTS node0_connexions_usuari ON node0_connexions (usuari, ts_utc)'
  ).run();
  /* Migració: la població amb nomenclatura de la Confederació. */
  try {
    await env.DB.prepare('ALTER TABLE node0_connexions ADD COLUMN lloc TEXT').run();
  } catch (e) {}
  /* Registre dels tokens d'administració emesos (traça de consultes). */
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS node0_admin_tokens (
      jti TEXT PRIMARY KEY,
      usuari TEXT,
      ts_utc TEXT
    )`
  ).run();
  /* Codis d'accés a l'espai admin (2 lletres + 4 xifres, un per sessió). */
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS node0_codis_admins (
      id TEXT PRIMARY KEY,
      usuari TEXT NOT NULL,
      correu TEXT NOT NULL,
      codi_hash TEXT NOT NULL,
      exp INTEGER NOT NULL,
      intents INTEGER NOT NULL DEFAULT 0,
      usat INTEGER NOT NULL DEFAULT 0,
      ts_utc TEXT
    )`
  ).run();
  await env.DB.prepare(
    'CREATE INDEX IF NOT EXISTS node0_codis_admins_usuari ON node0_codis_admins (usuari, usat)'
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

/* ------------------------------------------------------- administració
   Només aquests perfils identificats poden consultar el registre de
   connexions del node 0. El token és signat (HMAC-SHA256) i val mentre no caduca. */
const ADMINS = { telegram: ['@arc_ct'], correu: ['assemblearepcat@proton.me'] };

function esAdminEtiqueta(etiqueta) {
  const e = String(etiqueta || '').trim().toLowerCase();
  return ADMINS.telegram.indexOf(e) !== -1 || ADMINS.correu.indexOf(e) !== -1;
}

/* Admin o funcionari: els àlies fixes, o qualsevol correu registrat al node
   303 amb perfil AD, FX o VD. Els perfils at/null no hi entren. */
function esAdminRegistre(env, etiqueta) {
  if (esAdminEtiqueta(etiqueta)) return true;
  const e = String(etiqueta || '').trim().toLowerCase();
  const registre = registre303(env);
  const fitxa = registre && registre[e];
  if (!fitxa || !fitxa.dic || !fitxa.cst) return false;
  return PERFILS_ADMIN.indexOf(String(fitxa.perfil || '').toLowerCase()) !== -1;
}

function b64url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
function textB64url(text) {
  return b64url(new TextEncoder().encode(text));
}
function deB64url(text) {
  const base = String(text || '').replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(base + '==='.slice((base.length + 3) % 4));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function hmacAdmin(secret, text) {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text));
  return b64url(new Uint8Array(sig));
}

/* Secret del token: si no ve de l'entorn, el genera el node i el desa a D1. */
async function secretAdmin(env) {
  if (env.NODE0_ADMIN_SECRET) return env.NODE0_ADMIN_SECRET;
  if (!env.DB) return '';
  await esquema(env);
  const fila = await env.DB.prepare(
    'SELECT valor FROM node0_config WHERE clau = ?'
  ).bind('admin_token_secret').first();
  if (fila && fila.valor) return fila.valor;
  const nou = 'adm_' + crypto.randomUUID().replace(/-/g, '') +
    crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  await env.DB.prepare(
    'INSERT OR REPLACE INTO node0_config (clau, valor, ts_utc) VALUES (?,?,?)'
  ).bind('admin_token_secret', nou, new Date().toISOString()).run();
  return nou;
}

async function creaTokenAdmin(env, etiqueta) {
  const secret = await secretAdmin(env);
  if (!secret) return null;
  const payload = textB64url(JSON.stringify({
    u: etiqueta,
    exp: Date.now() + 8 * 60 * 60 * 1000,
    jti: crypto.randomUUID()
  }));
  return payload + '.' + (await hmacAdmin(secret, payload));
}

async function validaTokenAdmin(env, token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const secret = await secretAdmin(env);
  if (!secret) return null;
  const esperat = await hmacAdmin(secret, parts[0]);
  if (esperat.length !== parts[1].length) return null;
  let dif = 0;
  for (let i = 0; i < esperat.length; i++) dif |= esperat.charCodeAt(i) ^ parts[1].charCodeAt(i);
  if (dif !== 0) return null;
  let dades = null;
  try {
    dades = JSON.parse(new TextDecoder().decode(deB64url(parts[0])));
  } catch (e) { return null; }
  if (!dades || !dades.jti || typeof dades.exp !== 'number') return null;
  if (Date.now() > dades.exp) return null;
  if (!esAdminRegistre(env, dades.u)) return null;
  return dades;
}

/* ------------------------------------------------------- codi admin
   Per entrar a l'espai admin cal validar un codi de 2 lletres i 4 xifres
   que el node envia per correu (Resend) al correu registrat de l'usuari.
   Només poden demanar-lo els perfils AD, FX i VD (i @arc_ct). Els
   visitants amb credencial temporal (at / null) no hi tenen accés. */
const CODI_ADMIN_MS = 10 * 60 * 1000;
const CODI_ADMIN_INTENTS = 5;
const PERFILS_ADMIN = ['ad', 'fx', 'vd'];

function esAdminAcces(env, etiqueta, metode, perfil) {
  const e = String(etiqueta || '').trim().toLowerCase();
  if (metode === 'credencials') {
    const p = String(perfil || '').trim().toLowerCase();
    if (ADMINS.correu.indexOf(e) !== -1) return p === 'ad';
    if (PERFILS_ADMIN.indexOf(p) === -1) return false;
    const registre = registre303(env);
    const fitxa = registre && registre[e];
    if (!fitxa || !fitxa.dic || !fitxa.cst) return false;
    return String(fitxa.perfil || '').toLowerCase() === p;
  }
  return ADMINS.telegram.indexOf(e) !== -1;
}

function correuAdmin(env, etiqueta, metode) {
  const e = String(etiqueta || '').trim().toLowerCase();
  if (metode === 'credencials' || e.indexOf('@') !== -1) return e;
  if (ADMINS.telegram.indexOf(e) !== -1) return ADMINS.correu[0] || '';
  return '';
}

function mascaraCorreu(correu) {
  const t = String(correu || '');
  const tall = t.indexOf('@');
  if (tall <= 0) return '--';
  return t.slice(0, 1) + '*'.repeat(Math.max(1, tall - 1)) + t.slice(tall);
}

function nouCodiAdmin() {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let s = '';
  for (let i = 0; i < 2; i++) s += String.fromCharCode(65 + (bytes[i] % 26));
  for (let i = 2; i < 6; i++) s += String(bytes[i] % 10);
  return s;
}

async function hashCodiAdmin(env, codi, usuari, id) {
  const secret = await secretAdmin(env);
  const text = String(codi).toUpperCase() + '|' + String(usuari).toLowerCase() + '|' + id + '|' + secret;
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return b64url(new Uint8Array(buf));
}

/* Genera un codi nou, invalida els anteriors de l'usuari i l'envia per Resend. */
async function enviaCodiAdmin(env, etiqueta, correu) {
  if (!env.RESEND_STASI_API_KEY) return { ok: false, motiu: 'CORREU_NO_CONFIGURAT' };
  if (!correu) return { ok: false, motiu: 'SENSE_CORREU' };
  await esquema(env);
  const codi = nouCodiAdmin();
  const id = crypto.randomUUID();
  const exp = Date.now() + CODI_ADMIN_MS;
  const hash = await hashCodiAdmin(env, codi, etiqueta, id);
  await env.DB.prepare(
    'UPDATE node0_codis_admins SET usat = 1 WHERE usuari = ? AND usat = 0'
  ).bind(etiqueta).run();
  await env.DB.prepare(
    'INSERT INTO node0_codis_admins (id, usuari, correu, codi_hash, exp, intents, usat, ts_utc) VALUES (?,?,?,?,?,?,?,?)'
  ).bind(id, etiqueta, correu, hash, exp, 0, 0, new Date().toISOString()).run();

  const from = text(env.RESEND_FROM, 200) || 'STASI <onboarding@resend.dev>';
  let res = null;
  try {
    res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + env.RESEND_STASI_API_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: from,
        to: [correu],
        subject: 'STASI · Codi d\'accés a l\'espai admin',
        text: 'STASI · NODE 0\n\nEl teu codi d\'accés a l\'espai d\'administració és: ' + codi +
          '\n\nCaduca d\'aquí a 10 minuts i només serveix per a aquesta sessió.\n' +
          'Si no has demanat aquest accés, ignora aquest missatge.\n'
      })
    });
  } catch (e) { res = null; }
  if (!res || !res.ok) return { ok: false, motiu: 'CORREU_NO_ENVIAT' };
  return { ok: true, id: id };
}

async function codiAdminEndpoint(request, env, url) {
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
  const accio = cos.accio === 'reenvia' ? 'reenvia' : (cos.accio === 'envia' ? 'envia' : 'valida');
  const etiqueta = text(cos.usuari, 120).trim().toLowerCase();
  if (!etiqueta) return json({ ok: false, motiu: 'USUARI_NO_VALID' }, 400);
  await esquema(env);

  if (accio === 'reenvia' || accio === 'envia') {
    const teCodi = await env.DB.prepare(
      'SELECT correu FROM node0_codis_admins WHERE usuari = ? ORDER BY exp DESC LIMIT 1'
    ).bind(etiqueta).first();
    const esAdmin = esAdminRegistre(env, etiqueta) || !!teCodi;
    if (!esAdmin) return json({ ok: false, motiu: 'NO_ADMIN' }, 403);
    const desti = correuAdmin(env, etiqueta, etiqueta.indexOf('@') !== -1 ? 'credencials' : 'telegram') ||
      (teCodi && teCodi.correu) || '';
    const envi = await enviaCodiAdmin(env, etiqueta, desti);
    if (!envi.ok) {
      return json({ ok: false, motiu: envi.motiu }, envi.motiu === 'CORREU_NO_CONFIGURAT' ? 503 : 502);
    }
    return json({ ok: true, correu: mascaraCorreu(desti) });
  }

  const codi = text(cos.codi, 12).toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!/^[A-Z]{2}[0-9]{4}$/.test(codi)) return json({ ok: false, motiu: 'CODI_FORMAT' }, 400);
  const fila = await env.DB.prepare(
    'SELECT * FROM node0_codis_admins WHERE usuari = ? AND usat = 0 ORDER BY exp DESC LIMIT 1'
  ).bind(etiqueta).first();
  if (!fila) return json({ ok: false, motiu: 'CODI_NO_VALID' }, 403);
  if (Date.now() > Number(fila.exp)) {
    await env.DB.prepare('UPDATE node0_codis_admins SET usat = 1 WHERE id = ?').bind(fila.id).run();
    return json({ ok: false, motiu: 'CODI_CADUCAT' }, 403);
  }
  if (Number(fila.intents) >= CODI_ADMIN_INTENTS) {
    return json({ ok: false, motiu: 'CODIS_ESGOTATS', restants: 0 }, 429);
  }
  const hash = await hashCodiAdmin(env, codi, etiqueta, fila.id);
  if (hash !== fila.codi_hash) {
    const intents = Number(fila.intents) + 1;
    await env.DB.prepare('UPDATE node0_codis_admins SET intents = ? WHERE id = ?').bind(intents, fila.id).run();
    const restants = Math.max(0, CODI_ADMIN_INTENTS - intents);
    return json({ ok: false, motiu: restants === 0 ? 'CODIS_ESGOTATS' : 'CODI_NO_VALID', restants: restants }, 403);
  }
  await env.DB.prepare('UPDATE node0_codis_admins SET usat = 1 WHERE id = ?').bind(fila.id).run();
  const adminToken = await creaTokenAdmin(env, etiqueta);
  return json({ ok: true, adminToken: adminToken });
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
    if (!/^(ad|fx|at|vd)$/.test(perfilTriat)) {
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
    perfil: text(cos.perfil, 8),
    lloc: text(cos.lloc, 160)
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

  /* Administrador o funcionari identificat: el codi de 2 lletres i 4 xifres
     NO s'envia aquí. Només s'envia quan l'usuari prem el botó d'admin del
     menú d'ajustament (POST /api/node0/codi-admin amb accio 'envia'). */
  const admin = esAdminAcces(env, etiqueta, metode, cos.perfil);
  return json({ ok: true, id: id, admin: admin });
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
  const ciutat = text(cos.ciutat, 120);
  const pais = text(cos.pais, 120);
  const lloc = text(cos.lloc, 160) || [ciutat, pais].filter(Boolean).join(', ');
  await env.DB.prepare(
    `INSERT INTO node0_connexions (id, ts_utc, usuari, metode, esdeveniment, ip_cf, coords, ciutat, pais, lloc)
     VALUES (?,?,?,?,?,?,?,?,?,?)`
  ).bind(
    crypto.randomUUID(),
    text(cos.ts_utc, 40) || new Date().toISOString(),
    etiqueta,
    esCorreu ? 'credencials' : 'telegram',
    esdeveniment,
    request.headers.get('cf-connecting-ip') || '',
    text(cos.coords, 80),
    ciutat,
    pais,
    lloc
  ).run();

  return json({ ok: true, esdeveniment: esdeveniment, usuari: etiqueta });
}

function partsUtc(iso) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return { data: '', hora: '' };
  const p = n => String(n).padStart(2, '0');
  return {
    data: d.getUTCFullYear() + '/' + p(d.getUTCMonth() + 1) + '/' + p(d.getUTCDate()),
    hora: p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds())
  };
}
function duradaHms(ms) {
  if (!isFinite(ms) || ms < 0) return '';
  const s = Math.floor(ms / 1000);
  const p = n => String(n).padStart(2, '0');
  return p(Math.floor(s / 3600)) + ':' + p(Math.floor((s % 3600) / 60)) + ':' + p(s % 60);
}

/* Registre de connexions per a l'administrador identificat. Cada connexió es
   emparella amb la seva desconnexió (mateix usuari) per donar l'hora de sortida
   i la durada. El token es pot reutilitzar fins que caduca (8 hores). */
async function connexionsEndpoint(request, env, url) {
  if (request.method !== 'GET') return json({ ok: false, motiu: 'METODE_NO_PERMES' }, 405);
  if (!env.DB) return json({ ok: false, motiu: 'SENSE_BASE_DE_DADES' }, 503);

  const auth = request.headers.get('authorization') || '';
  const token = auth.toLowerCase().startsWith('bearer ')
    ? auth.slice(7).trim()
    : (url.searchParams.get('token') || '');
  const dades = await validaTokenAdmin(env, token);
  if (!dades) return json({ ok: false, motiu: 'TOKEN_NO_VALID' }, 403);

  await esquema(env);

  const { results } = await env.DB.prepare(
    'SELECT * FROM node0_connexions ORDER BY ts_utc ASC LIMIT 10000'
  ).all();
  const { results: registres } = await env.DB.prepare(
    'SELECT * FROM node0_registres ORDER BY ts_utc ASC LIMIT 5000'
  ).all();

  const obertes = new Map();
  const llista = [];
  const tempsPerUsuari = new Map();
  for (const r of (results || [])) {
    if (r.esdeveniment === 'desconnexio') {
      const o = obertes.get(r.usuari);
      if (!o) continue;
      const des = partsUtc(r.ts_utc);
      const tDes = Date.parse(r.ts_utc);
      o.hora_desconnexio = des.hora;
      o.durada = isFinite(tDes) ? duradaHms(tDes - o._t) : '';
      obertes.delete(r.usuari);
      continue;
    }
    const con = partsUtc(r.ts_utc);
    const tCon = Date.parse(r.ts_utc);
    const fila = {
      com: r.metode === 'credencials' ? 'EMAIL' : 'TLG',
      metode: r.metode || '',
      nom_user: r.usuari,
      ip: r.ip_cf || '',
      poblacio: r.lloc || [r.ciutat, r.pais].filter(Boolean).join(', '),
      data_connexio: con.data,
      hora_connexio: con.hora,
      hora_desconnexio: '',
      data: con.data,
      durada: '',
      _t: tCon
    };
    llista.push(fila);
    obertes.set(r.usuari, fila);
    if (!tempsPerUsuari.has(r.usuari)) tempsPerUsuari.set(r.usuari, []);
    tempsPerUsuari.get(r.usuari).push(tCon);
  }

  /* També hi entra qualsevol usuari que hagi entrat al node (registre
     d'accés), encara que no tingui cap esdeveniment de connexió. Si ja hi
     ha una connexió del mateix usuari en aquell moment, no es duplica. */
  for (const r of (registres || [])) {
    const tReg = Date.parse(r.ts_utc);
    const temps = tempsPerUsuari.get(r.usuari) || [];
    if (isFinite(tReg) && temps.some(t => isFinite(t) && Math.abs(t - tReg) <= 120000)) continue;
    let lloc = '';
    try {
      const d = r.dades ? JSON.parse(r.dades) : null;
      if (d && typeof d === 'object') lloc = d.lloc || '';
    } catch (e) {}
    if (!lloc) lloc = [r.ciutat, r.pais].filter(Boolean).join(', ');
    const con = partsUtc(r.ts_utc);
    llista.push({
      com: r.metode === 'credencials' ? 'EMAIL' : 'TLG',
      metode: r.metode || '',
      nom_user: r.usuari,
      ip: r.ip_cf || r.ip || '',
      poblacio: lloc,
      data_connexio: con.data,
      hora_connexio: con.hora,
      hora_desconnexio: '',
      data: con.data,
      durada: '',
      _t: tReg
    });
  }

  llista.sort((a, b) => (b._t || 0) - (a._t || 0));
  const camps = ['com', 'nom_user', 'ip', 'poblacio', 'data_connexio', 'hora_connexio', 'hora_desconnexio', 'data', 'durada'];
  for (const f of llista) {
    delete f._t;
    for (const k of camps) {
      const v = f[k];
      if (v === null || v === undefined || v === '' || v === 'null') f[k] = '--';
    }
  }

  return json({ ok: true, connexions: llista, total: llista.length });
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
  const { results: connexions } = await env.DB.prepare(
    'SELECT * FROM node0_connexions ORDER BY ts_utc ASC LIMIT 10000'
  ).all();

  const cos = '/* STASI · NODE 0 — exportació del registre d\'accés */\n' +
    'export const NODE0_REGISTRES = ' + JSON.stringify(results || [], null, 2) + ';\n' +
    '\n/* STASI · NODE 0 — exportació del registre de connexions */\n' +
    'export const NODE0_CONNEXIONS = ' + JSON.stringify(connexions || [], null, 2) + ';\n';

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

    /* Pàgina principal (node central) i inici comparteixen l'index.html. */
    if (url.pathname === '/node-central' || url.pathname === '/node-central/') {
      return env.ASSETS.fetch(new Request(new URL('/', url), request));
    }

    if (url.pathname === '/api/node0/registre') return desaRegistre(request, env, url);
    if (url.pathname === '/api/node0/registre.js') return exportaRegistre(request, env, url);
    if (url.pathname === '/api/node0/intent') return intentsEndpoint(request, env, url);
    if (url.pathname === '/api/node0/connexio') return desaConnexio(request, env, url);
    if (url.pathname === '/api/node0/codi-admin') return codiAdminEndpoint(request, env, url);
    if (url.pathname === '/api/node0/connexions') return connexionsEndpoint(request, env, url);
    if (url.pathname === '/api/telegram/webhook') return telegramWebhook(request, env);
    if (url.pathname === '/api/telegram/setup') return telegramSetup(request, env, url);

    return env.ASSETS.fetch(request);
  }
};
