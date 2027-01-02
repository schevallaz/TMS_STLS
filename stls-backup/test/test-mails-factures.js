'use strict';
// Test de l'envoi des e-mails de facturation déposés par le TMS.
const assert = require('assert');
const M = require('./store-memoire');
const { creerMailsFactures } = require('../src/mails-factures');
(async () => {
  const store = M.creer(), envoyes = [];
  let echouer = 0;
  const transport = { sendMail: async m => { if(echouer){ echouer--; throw new Error('SMTP indisponible'); } envoyes.push(m); } };
  const pdf = Buffer.from('%PDF-1.3 test').toString('base64');
  await store.setDoc('stls_mails_factures/m1', { statut: 'a_envoyer', a: ['compta@client.fr', 'faux'], sujet: 'Facture FA-2027-00001', texte: 'Bonjour', replyTo: 'contact@stls.fr', pieces: [{ nom: 'FA-2027-00001 - CLIENT.pdf', base64: pdf }], type: 'facture' });
  await store.setDoc('stls_mails_factures/m2', { statut: 'a_envoyer', a: [], sujet: 'Relance' });
  await store.setDoc('stls_mails_factures/m3', { statut: 'envoye', a: ['x@y.fr'], sujet: 'Déjà parti' });
  const mf = creerMailsFactures(store, { transport, silencieux: true, from: 'factures@stls.fr' });
  await mf.cycle();
  assert.strictEqual(envoyes.length, 1);
  assert.strictEqual(envoyes[0].to, 'compta@client.fr'); assert.strictEqual(envoyes[0].replyTo, 'contact@stls.fr');
  assert.strictEqual(envoyes[0].attachments[0].content.slice(0, 4).toString(), '%PDF');
  const m1 = await store.getDoc('stls_mails_factures/m1');
  assert.strictEqual(m1.statut, 'envoye'); assert.ok(!m1.pieces[0].base64, 'pièce retirée après envoi');
  assert.strictEqual((await store.getDoc('stls_mails_factures/m2')).statut, 'erreur');
  // échecs répétés → erreur au 5e essai
  await store.setDoc('stls_mails_factures/m4', { statut: 'a_envoyer', a: ['a@b.fr'], sujet: 'Relance 1' });
  echouer = 5;
  for(let i = 0; i < 4; i++){ await mf.cycle(); assert.strictEqual((await store.getDoc('stls_mails_factures/m4')).statut, 'a_envoyer'); }
  await mf.cycle();
  const m4 = await store.getDoc('stls_mails_factures/m4'); assert.strictEqual(m4.statut, 'erreur'); assert.strictEqual(m4.essais, 5);
  console.log('test-mails-factures : OK');
})().catch(e => { console.error(e); process.exit(1); });
