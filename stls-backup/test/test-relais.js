'use strict';
// Relais entre deux NAS : un seul actif, bascule sur le secours quand le principal se tait, retour au principal.
const assert = require('assert');
const { creer } = require('./store-memoire');
const { creerRelais } = require('../src/relais');
(async () => {
  const s = creer(); let t = new Date('2027-01-01T10:00:00Z');
  const horloge = () => t, avance = min => { t = new Date(t.getTime() + min * 60000); };
  const P = creerRelais(s, { nom: 'DEPOT', role: 'principal', maintenant: horloge, silencieux: true });
  const S = creerRelais(s, { nom: 'MAISON', role: 'secours', maintenant: horloge, silencieux: true });
  const un = () => [P.estActif(), S.estActif()].filter(Boolean).length;

  // 1. les deux en ligne : le principal est actif, le secours en veille
  await P.cycle(); await S.cycle();
  assert.ok(P.estActif() && !S.estActif()); console.log('1. démarrage : DEPOT actif, MAISON en veille OK');
  for(let i = 0; i < 6; i++){ avance(0.5); await P.cycle(); await S.cycle(); assert.strictEqual(un(), 1); }

  // 2. panne internet au dépôt : le principal ne peut plus écrire ; le secours attend le délai (3 min) puis prend le relais
  s._horsLigne = false; let pPanne = true;
  const cycleP = async () => { if(!pPanne) return P.cycle(); };
  let bascule = null;
  for(let i = 1; i <= 10; i++){ avance(0.5); await cycleP(); await S.cycle(); if(S.estActif() && !bascule) bascule = i * 0.5; }
  assert.ok(S.estActif(), 'le secours doit être actif'); assert.ok(bascule >= 3 && bascule <= 4, 'bascule après ' + bascule + ' min');
  console.log('2. panne du dépôt : MAISON prend le relais après', bascule, 'min OK');

  // 3. le principal revient : pas de double actif ; le secours rend la main, le principal reprend
  pPanne = false;
  const etapes = [];
  for(let i = 0; i < 4; i++){ avance(0.5); await P.cycle(); await S.cycle(); etapes.push((P.estActif() ? 'P' : '-') + (S.estActif() ? 'S' : '-')); assert.ok(un() <= 1, 'double actif : ' + etapes.join(' ')); }
  assert.ok(P.estActif() && !S.estActif(), etapes.join(' '));
  console.log('3. retour du dépôt : ' + etapes.join(' → ') + ' — DEPOT reprend la main OK');

  // 4. un seul NAS (pas de secours) : le principal reste actif même après une longue coupure
  const s2 = creer(); let t2 = new Date('2027-01-01T10:00:00Z');
  const P2 = creerRelais(s2, { nom: 'SEUL', role: 'principal', maintenant: () => t2, silencieux: true });
  await P2.cycle(); t2 = new Date(t2.getTime() + 3600000); await P2.cycle();
  assert.ok(P2.estActif()); console.log('4. un seul NAS : toujours actif OK');

  // 5. dépôt resté sur l'ancienne version (sans relais) : le secours s'efface dès que l'ancien agent redonne signe de vie
  const s3 = creer(); let t3 = new Date('2027-01-01T10:00:00Z');
  const S3 = creerRelais(s3, { nom: 'SECOURS', role: 'secours', version: '1.2.0', maintenant: () => t3, silencieux: true });
  await S3.cycle(); assert.ok(S3.estActif(), 'secours seul : actif');
  s3._docs.set('stls_backup/etat', { agentVersion: '1.1.0', vu: new Date(t3.getTime() + 30000).toISOString() });
  t3 = new Date(t3.getTime() + 60000); await S3.cycle(); assert.ok(!S3.estActif(), 'ancien agent revenu : le secours doit se mettre en veille');
  t3 = new Date(t3.getTime() + 10 * 60000); await S3.cycle(); assert.ok(S3.estActif(), 'ancien agent de nouveau muet : le secours reprend');
  console.log('5. dépôt en ancienne version : le secours s\'efface quand il revient, reprend s\'il se tait OK');

  const d = s._docs.get('stls_backup/relais');
  console.log('   historique :', d.historique.map(h => h.evenement + ' (' + h.par + ')').reverse().join(' ; '));
  console.log('\nTests du relais OK');
})().catch(e => { console.error('ÉCHEC', e); process.exit(1); });
