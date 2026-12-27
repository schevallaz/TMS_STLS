'use strict';
// Test de l'envoi automatique des POD : réglage client, attente des preuves, envoi unique, lien des photos, PDF.
const assert = require('assert');
const fs = require('fs');
const M = require('./store-memoire');
const { creerEnvoiPod } = require('../src/pod');
(async () => {
  const store = M.creer(), envoyes = [];
  const transport = { sendMail: async m => { envoyes.push(m); } };
  const now = new Date('2026-12-27T15:00:00');
  // 1x1 PNG
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  await store.upload('livreur/T1/sig1.png', png); await store.upload('livreur/T1/p1.jpg', png);
  await store.setDoc('stls_depot/global', { agenciesList: [{ code: '83', name: 'STLS Saint-Maximin', telephone: '04 94 00 00 00', siegeId: 's1' }], siegesList: [{ id: 's1', nom: 'EURL STLS', siret: '123', adresse1: 'ZA', cp: '83470', ville: 'Saint-Maximin' }] });
  await store.setDoc('stls_depot/agency_83', { clients: [
    { nom: 'Cuisines Provence', code: 'CP', podMail: { actif: true, type: 'sans_photos_lien', emails: ['sav@cuisines.fr', 'pas-un-mail', 'compta@cuisines.fr'] } },
    { nom: 'Darty', code: 'DA', podMail: { actif: false, emails: ['x@darty.fr'] } } ] });
  await store.setDoc('stls_livreur/T1', { agence: '83', date: '2026-12-27', actif: true });
  await store.setDoc('stls_depot/agency_83/bonsLivraison/BL1', { numero: 'BL1', contremarque: 'DURAND', contremarqueAdresse: { adresse1: '4 chemin', cp: '83510', ville: 'Lorgues' }, commandes: [{ client: 'Cuisines Provence', labelNumber: 'R000227' }] });
  await store.setDoc('stls_depot/agency_83/bonsLivraison/BL2', { numero: 'BL2', contremarque: 'PETIT', commandes: [{ client: 'Darty' }] });
  const E = (id, d) => store.setDoc('stls_livreur/T1/evenements/' + id, d);
  await E('a1', { bl: 'BL1', type: 'arrivee_client', dateHeureAppareil: '2026-12-27T14:30:00', latitude: 43.4, longitude: 6.2 });
  await E('a2', { bl: 'BL1', type: 'photo_livraison', photoPath: 'livreur/T1/p1.jpg', dateHeureAppareil: '2026-12-27T14:35:00', gpsIndisponible: true });
  await E('a3', { bl: 'BL1', type: 'signature_client', signaturePath: 'livreur/T1/sig1.png', signataire: 'M. Durand', dateHeureAppareil: '2026-12-27T14:40:00' });
  await E('a4', { bl: 'BL1', type: 'reserves', aReserves: false, dateHeureAppareil: '2026-12-27T14:41:00' });
  await E('a5', { bl: 'BL1', type: 'livraison_validee', dateHeureAppareil: '2026-12-27T14:42:00' });
  await E('b5', { bl: 'BL2', type: 'livraison_validee', dateHeureAppareil: '2026-12-27T14:50:00' });
  await E('c5', { bl: 'BL3', type: 'livraison_validee', dateHeureAppareil: '2026-12-27T14:59:00' });   // trop récent
  const pod = creerEnvoiPod(store, { transport, silencieux: true, maintenant: () => now, baseLien: 'https://exemple.test/pod/' });
  await pod.cycle();
  assert.strictEqual(envoyes.length, 1, 'un seul POD (client avec option)');
  const m = envoyes[0];
  assert.strictEqual(m.to, 'sav@cuisines.fr, compta@cuisines.fr');
  assert.ok(/BL1/.test(m.subject) && /DURAND/.test(m.subject));
  assert.ok(/https:\/\/exemple\.test\/pod\/\?id=/.test(m.text), 'lien des photos dans le mail');
  assert.strictEqual(m.attachments[0].filename, 'POD_BL1.pdf');
  assert.ok(m.attachments[0].content.slice(0, 4).toString() === '%PDF');
  fs.writeFileSync('/tmp/POD_BL1.pdf', m.attachments[0].content);
  const lienId = m.text.match(/\?id=([\w-]+)/)[1], page = await store.getDoc('stls_pod/' + lienId);
  assert.strictEqual(page.photos.length, 1); assert.ok(/stockage\.test/.test(page.photos[0].url));
  const env = (await store.listDocs('stls_pod_envois')).map(d => d.data.statut).sort();
  assert.deepStrictEqual(env, ['envoye', 'sans_option']);
  await pod.cycle();
  assert.strictEqual(envoyes.length, 1, 'pas de second envoi');
  // livraison rouverte puis revalidée : POD corrigé
  await E('a6', { bl: 'BL1', type: 'livraison_validee', dateHeureAppareil: '2026-12-27T14:55:00' });
  const pod2 = creerEnvoiPod(store, { transport, silencieux: true, maintenant: () => new Date('2026-12-27T15:10:00') });
  await pod2.cycle();
  assert.strictEqual(envoyes.length, 2, 'POD renvoyé après revalidation');
  // signature pas encore envoyée par le téléphone : on attend (moins de 30 min)
  await store.setDoc('stls_depot/agency_83/bonsLivraison/BL4', { numero: 'BL4', contremarque: 'ROUX', commandes: [{ client: 'Cuisines Provence' }] });
  await E('d3', { bl: 'BL4', type: 'signature_client', dateHeureAppareil: '2026-12-27T15:00:00' });
  await E('d5', { bl: 'BL4', type: 'livraison_validee', dateHeureAppareil: '2026-12-27T15:01:00' });
  await pod2.cycle();
  assert.strictEqual(envoyes.length, 2, 'attente de la signature');
  console.log('test-pod : OK');
})().catch(e => { console.error(e); process.exit(1); });
