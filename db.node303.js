/* ==========================================================================
   STASI — NODE 303 · índex de correus i perfils (db.node303.js)

   Aquest fitxer és només l'ÍNDEX públic del node 303: quins correus de
   Proton hi ha registrats i amb quin perfil (!user). No conté cap DIC ni
   cap CST.

   El DIC i el CST es validen sempre al Worker, contra el registre privat
   del node 303 (secret NODE303_REGISTRE de l'entorn). Si no coincideixen,
   el node no deixa entrar: aquest fitxer no pot confirmar cap credencial.

   Perfils !user i prelació (número més alt, més prelació):
     vd · agent de verificació desenvolupada (5) · ad · admin (4) ·
     fx · funcionari (3) · at · autoritzat (2) · null (1)
   «null» no és cap perfil: obliga a triar-lo expressament.

   Només s'admeten correus de Proton. Cap altre proveïdor (Gmail, webmail,
   correu corporatiu aliè) no és vàlid en aquest node.
   ========================================================================== */
(function (root) {
  'use strict';

  var VERSIO = 3;

  /* Proveïdors de correu admesos: només Proton. */
  var DOMINIS = ['proton.me', 'protonmail.com', 'pm.me'];

  /* Perfils !user i la seva prelació. */
  var PERFILS = [
    { codi: 'vd', nom: 'agent de verificació desenvolupada', prelacio: 5 },
    { codi: 'ad', nom: 'admin', prelacio: 4 },
    { codi: 'fx', nom: 'funcionari', prelacio: 3 },
    { codi: 'at', nom: 'autoritzat', prelacio: 2 },
    { codi: '', nom: 'null', prelacio: 1 }
  ];

  /* Índex del node 303: correu, perfil i nom. Sense credencials. */
  var REGISTRATS = [
    { correu: 'assemblearepcat@proton.me', perfil: 'ad', nom: 'Assemblea Republicana Catalana' }
  ];

  function normalitza(correu) {
    return String(correu || '').trim().replace(/\s+/g, '').toLowerCase();
  }
  function domini(correu) {
    var c = normalitza(correu);
    var i = c.lastIndexOf('@');
    return i === -1 ? '' : c.slice(i + 1);
  }
  function formatValid(correu) {
    return /^[^\s@]{1,64}@[^\s@]{2,}\.[a-z]{2,}$/.test(normalitza(correu));
  }
  function validCorreu(correu) {
    return formatValid(correu) && DOMINIS.indexOf(domini(correu)) !== -1;
  }
  function cerca(correu) {
    var c = normalitza(correu);
    for (var i = 0; i < REGISTRATS.length; i++) {
      if (REGISTRATS[i] && normalitza(REGISTRATS[i].correu) === c) return REGISTRATS[i];
    }
    return null;
  }
  function perfil(codi) {
    for (var i = 0; i < PERFILS.length; i++) {
      if (PERFILS[i].codi === String(codi || '').toLowerCase() && PERFILS[i].codi) return PERFILS[i];
    }
    return null;
  }

  /* Comprovacions que pot fer el navegador. El DIC i el CST no es poden
     comprovar aquí: només el Worker té el registre privat. */
  function revisa(correu, dic, cst, perfilTriat) {
    if (!perfilTriat) return { ok: false, motiu: 'PERFIL_NO_VALID' };
    if (!formatValid(correu)) return { ok: false, motiu: 'CORREU_NO_VALID' };
    if (!validCorreu(correu)) return { ok: false, motiu: 'DOMINI_NO_PERMES' };
    if (!cerca(correu)) return { ok: false, motiu: 'NO_REGISTRAT' };
    if (!dic) return { ok: false, motiu: 'SENSE_DIC' };
    if (!cst) return { ok: false, motiu: 'SENSE_CST' };
    return { ok: true };
  }

  function missatge(motiu) {
    switch (motiu) {
      case 'CORREU_NO_VALID':
        return 'Cal un correu de Proton registrat al node 303, al camp de l\'usuari.';
      case 'DOMINI_NO_PERMES':
        return 'Només s\'admet correu de Proton (proton.me, protonmail.com, pm.me).';
      case 'SENSE_DIC':
        return 'Falta el DIC (document identificatiu).';
      case 'SENSE_CST':
        return 'Falta el CST (Telematic Support Code).';
      case 'NO_REGISTRAT':
        return 'Aquest correu no consta al registre del node 303.';
      case 'PERFIL_NO_VALID':
        return 'Seleccioneu el perfil (!user).';
      default:
        return 'Credencials no vàlides.';
    }
  }

  function nomPerfil(codi) {
    var p = perfil(codi);
    return p ? p.nom : '';
  }

  var API = {
    VERSIO: VERSIO,
    DOMINIS: DOMINIS,
    PERFILS: PERFILS,
    REGISTRATS: REGISTRATS,
    normalitza: normalitza,
    domini: domini,
    formatValid: formatValid,
    validCorreu: validCorreu,
    cerca: cerca,
    revisa: revisa,
    missatge: missatge,
    perfil: perfil,
    nomPerfil: nomPerfil
  };

  root.NODE303 = API;
  if (typeof module === 'object' && module.exports) module.exports = API;
})(typeof globalThis !== 'undefined' ? globalThis : this);
