'use strict';
// Test : POD d'un emporté remis au comptoir (STLS LOG) — envoi unique, PDF « preuve de remise », lien des photos.
const assert = require('assert');
const M = require('./store-memoire');
const { creerEnvoiPod } = require('../src/pod');
(async () => {
  const store = M.creer(), envoyes = [];
  const transport = { sendMail: async m => { envoyes.push(m); } };
  const now = new Date('2026-12-28T10:00:00');
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  await store.setDoc('stls_depot/global', { agenciesList: [{ code: '83', name: 'STLS Saint-Maximin' }] });
  await store.setDoc('stls_depot/agency_83', { clients: [{ nom: 'Eco Menager', code: 'ECO', podMail: { actif: true, type: 'sans_photos_lien', emails: ['sav@eco.fr'] } }] });
  await store.setDoc('stls_depot/agency_83/bonsLivraison/B1', { numero: 'B1', statut: 'livre', retraitRemisLe: '2026-12-28T09:50:00', contremarque: 'DUPONT', commandes: [{ client: 'Eco Menager', labelNumber: 'R10' }],
    livraison: { mode: 'retrait', le: '2026-12-28T09:50:00', recepteur: 'M. Poseur', par: 'Kévin', photo: png, signature: png, reserves: '' } });
  await store.setDoc('stls_depot/agency_83/bonsLivraison/B2', { numero: 'B2', statut: 'livre', retraitRemisLe: '2026-12-28T09:59:50', contremarque: 'TROP RECENT', commandes: [{ client: 'Eco Menager' }], livraison: { mode: 'retrait', le: '2026-12-28T09:59:50' } });
  const pod = creerEnvoiPod(store, { transport, silencieux: true, maintenant: () => now, baseLien: 'https://exemple.test/pod/' });
  await pod.cycle();
  assert.strictEqual(envoyes.length, 1, 'un seul POD');
  assert.ok(/remis au comptoir/.test(envoyes[0].subject), envoyes[0].subject);
  assert.ok(/exemple\.test\/pod\/\?id=/.test(envoyes[0].text), 'lien des photos');
  const trace = await store.getDoc('stls_depot/../stls_pod_envois/retrait_83_B1'.replace('stls_depot/../', ''));
  assert.ok(trace && trace.statut === 'envoye', 'trace');
  await pod.cycle(); assert.strictEqual(envoyes.length, 1, 'pas de doublon');
  const pdf = envoyes[0].attachments[0].content.toString('latin1');
  assert.ok(pdf.indexOf('%PDF') === 0, 'PDF');
  console.log('test-pod-retrait OK —', envoyes[0].subject);
})().catch(e => { console.error('ÉCHEC', e); process.exit(1); });
