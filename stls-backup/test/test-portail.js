'use strict';
// Portail client : fiche résumée par client, retrait au changement de lien, e-mails de RDV (sans rafale à l'activation)
const assert = require('assert');
const M = require('./store-memoire');
const { creerPortail } = require('../src/portail');
(async () => {
  const store = M.creer(), envois = [];
  const mailer = () => ({ sendMail: async m => { envois.push(m); } });
  await store.setDoc('stls_depot/global', { agenciesList: [{ code: '83', name: 'STLS Saint-Maximin', telephone: '04 00 00 00 00' }] });
  const J = 'a'.repeat(30), J2 = 'b'.repeat(30);
  await store.setDoc('stls_depot/agency_83', { prestationTypes: [{ code: 'EMP', libelle: 'Emporté dépôt', adresseBL: 'depot' }, { code: 'MAG', libelle: 'Dépôt au magasin', adresseBL: 'client' }],
    clients: [{ code: 'C1', nom: 'ECO MENAGER', portail: { actif: true, jeton: J, mailRdv: true, emails: ['eco@test.fr'] } }, { code: 'C2', nom: 'AUTRE' }] });
  const BL = (n, d) => store.setDoc('stls_depot/agency_83/bonsLivraison/' + n, d);
  await BL('B1', { statut: 'a_valider_exploitant', contremarque: 'DUPONT', contremarqueAdresse: { cp: '83000', ville: 'Toulon' }, rdv: { date: '2027-01-05', creneauDebut: '08:30', creneauFin: '10:30' }, facturation: { clientCode: 'C1', totalHt: 99 } });
  await BL('B2', { statut: 'a_prendre_rdv', contremarque: 'MARTIN', commandes: [{ client: 'Eco Menager' }] });
  await BL('B3', { statut: 'livre', contremarque: 'DURAND', livraison: { le: new Date().toISOString() }, facturation: { clientCode: 'C1' } });
  await BL('B4', { statut: 'rdv_valide', prestation: 'EMP', contremarque: 'LEROY', rdv: { date: '2027-01-06' }, facturation: { clientCode: 'C1' } });
  await BL('B5', { statut: 'complet', contremarque: 'AUTRE CLIENT', facturation: { clientCode: 'C2' } });
  await BL('B6', { statut: 'annule', contremarque: 'X', facturation: { clientCode: 'C1' } });
  const P = creerPortail(store, { silencieux: true, mailer });
  await P.cycle();
  const f = await store.getDoc('stls_portail/' + J);
  assert.ok(f, 'fiche publiée');
  assert.deepStrictEqual(f.bls.map(x => x.bl), ['B1', 'B4', 'B2', 'B3'], 'BL du client seulement, livrés en dernier : ' + f.bls.map(x => x.bl));
  const b1 = f.bls[0];
  assert.strictEqual(b1.etatLibelle, 'RDV pris'); assert.strictEqual(b1.plage, '08:30 – 10:30');
  assert.ok(!('totalHt' in b1) && !JSON.stringify(f).includes('99'), 'aucun prix');
  assert.strictEqual(f.bls[1].destination, 'Emporté au dépôt'); assert.strictEqual(f.bls[1].etatLibelle, 'Retrait planifié');
  assert.strictEqual(f.bls[2].etatLibelle, 'RDV à planifier'); assert.strictEqual(f.bls[3].etatLibelle, 'Livré');
  assert.strictEqual(envois.length, 0, 'pas de rafale à la première activation');
  // nouveau RDV et RDV modifié → un e-mail groupé
  await BL('B2', { statut: 'a_valider_exploitant', contremarque: 'MARTIN', commandes: [{ client: 'Eco Menager' }], rdv: { date: '2027-01-07', creneauDebut: '13:00', creneauFin: '15:00' } });
  await BL('B1', { statut: 'a_valider_exploitant', contremarque: 'DUPONT', contremarqueAdresse: { cp: '83000', ville: 'Toulon' }, rdv: { date: '2027-01-08', creneauDebut: '08:30', creneauFin: '10:30' }, facturation: { clientCode: 'C1' } });
  await P.cycle();
  assert.strictEqual(envois.length, 1, 'un seul e-mail');
  assert.ok(/2 rendez-vous/.test(envois[0].subject), envois[0].subject);
  assert.ok(envois[0].text.includes('[MODIFIÉ] BL B1') && envois[0].text.includes('BL B2') && envois[0].text.includes('?c=' + J), envois[0].text);
  await P.cycle();
  assert.strictEqual(envois.length, 1, 'pas de renvoi sans changement');
  // lien renouvelé : l'ancienne fiche disparaît
  const A = await store.getDoc('stls_depot/agency_83'); A.clients[0].portail.jeton = J2; await store.setDoc('stls_depot/agency_83', A);
  await P.cycle();
  assert.strictEqual(await store.getDoc('stls_portail/' + J), null, 'ancienne fiche effacée');
  assert.ok(await store.getDoc('stls_portail/' + J2), 'nouvelle fiche');
  // portail coupé : fiche effacée
  A.clients[0].portail.actif = false; await store.setDoc('stls_depot/agency_83', A);
  await P.cycle();
  assert.strictEqual(await store.getDoc('stls_portail/' + J2), null, 'fiche effacée quand le portail est coupé');
  console.log('test-portail : OK');
})().catch(e => { console.error(e); process.exit(1); });
