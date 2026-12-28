'use strict';
// Portail client : chaque client (donneur d'ordre) qui l'a activé dans sa fiche client du TMS voit, par un lien secret,
// les rendez-vous de ses contremarques, en lecture seule. Option : un e-mail à chaque RDV pris ou modifié.
// - Réglage par client (fiche client) : portail = { actif, jeton, mailRdv, emails: [...] }
// - Toutes les 5 minutes : une fiche résumée par client, stls_portail/<jeton> (sans prix ni données internes : jamais le BL lui-même).
//   Un lien coupé ou renouvelé : l'ancienne fiche est effacée. Registre des fiches publiées : stls_portail_etat/registre.
// - E-mail RDV : dernière date et plage connues de chaque BL dans stls_portail_etat/rdv_<agence>_<code client> ;
//   à la première activation, les RDV existants sont notés sans envoi (pas de rafale) ; ensuite un e-mail groupé par client et par tour.
const O = require('./outils');
const { emailsValides } = require('./pod');

const FINIS = ['livre', 'retourne', 'annule'];
const A_PLANIFIER = ['incomplet', 'complet', 'a_prendre_rdv', 'rdv_en_cours', 'brouillon', ''];
function jourFr(iso){ const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? m[3] + '/' + m[2] + '/' + m[1] : ''; }
function nomJour(iso){ const d = new Date(String(iso).slice(0, 10) + 'T12:00:00'); return isNaN(d.getTime()) ? '' : ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'][d.getDay()]; }
function dateBL(b){ const r = b.rdv || {}; if(b.estImperative && b.dateImperative) return b.dateImperative; return r.date || b.dateSouhaitee || b.dateLivraisonPrevue || b.dateImperative || ''; }
function plageBL(b){
  if(b.estImperative && b.heureImperative) return b.heureImperative + ' (heure impérative)';
  const r = b.rdv || {}; if(!r.creneauDebut && !r.creneauFin) return '';
  return (r.creneauDebut || '') + (r.creneauFin && r.creneauFin !== r.creneauDebut ? ' – ' + r.creneauFin : '');
}
function retraitBL(b, types){
  if(b.type === 'emporte' || b.destination === 'emporte') return true;
  const t = (types || []).find(x => x.code === b.prestation) || null;
  if(!t) return false;
  const m = t.adresseBL || (t.adresseClient ? 'client' : '');
  return m === 'depot' || (!m && (/^EMP/i.test(t.code || '') || /emport/i.test(t.libelle || '')));
}
function destinationBL(b, types){
  if(retraitBL(b, types)) return 'Emporté au dépôt';
  const t = (types || []).find(x => x.code === b.prestation) || null;
  if(b.destination === 'magasin' || (t && ((t.adresseBL || '') === 'client' || /^MAG/i.test(t.code || '')))) return 'Livraison au magasin';
  return 'Livraison';
}
// statut lisible par le client : jamais le détail interne (validation exploitant, facturation…)
function etatBL(b, types){
  const r = b.rdv || {}, retrait = retraitBL(b, types), lv = b.livraison || {};
  if(b.statut === 'livre') return { code: 'livre', libelle: retrait ? 'Remis au dépôt' : 'Livré', le: String(lv.le || b.retraitRemisLe || '').slice(0, 10) };
  if(b.statut === 'retourne') return { code: 'retour', libelle: 'Non livré, revenu au dépôt : un nouveau RDV va être pris' };
  if(b.statut === 'affecte_tournee' || (b.affectation && b.affectation.instanceId)) return { code: 'tournee', libelle: 'Planifié dans une tournée' };
  if(r.date || (b.estImperative && b.dateImperative && b.heureImperative) || ['a_valider_exploitant', 'valide_pour_tournee', 'rdv_valide'].indexOf(b.statut) >= 0) return { code: 'rdv', libelle: retrait ? 'Retrait planifié' : 'RDV pris' };
  return { code: 'a_planifier', libelle: 'RDV à planifier' };
}
function concerne(b, cl){
  const f = b.facturation || {};
  if(f.clientCode) return f.clientCode === cl.code;
  const nom = String(cl.nom || '').trim().toLowerCase();
  return !!nom && (b.commandes || []).some(c => String(c.client || '').trim().toLowerCase() === nom);
}

function creerPortail(store, opts){
  opts = opts || {};
  const log = (...a) => { if(!opts.silencieux) console.log(O.horodatage(), '[portail]', ...a); };
  const baseLien = (opts.baseLien || process.env.PORTAIL_LIEN_BASE || 'https://tms.stls.fr/portail/').replace(/\/?$/, '/');
  const pod = opts.mailer ? null : require('./pod').creerEnvoiPod(store, { silencieux: true, transport: opts.transport });
  const mailer = opts.mailer || (pod && pod._mailer) || (() => null);
  const from = process.env.SMTP_FROM || process.env.SMTP_USER, replyTo = process.env.SMTP_REPLY_TO || '';
  let enCours = false;

  async function cycle(){
    if(enCours) return; enCours = true;
    try{
      const maintenant = opts.maintenant ? opts.maintenant() : new Date(), depuis = O.ajouterJours(O.jourIso(maintenant), -30);
      const G = await store.getDoc('stls_depot/global') || {}, registre = (await store.getDoc('stls_portail_etat/registre')) || { fiches: {} }, publies = {};
      for(const a of (G.agenciesList || [])){
        const A = await store.getDoc('stls_depot/agency_' + a.code) || {};
        const clients = (A.clients || []).filter(c => c && c.code && c.portail && c.portail.actif && /^[\w-]{24,}$/.test(c.portail.jeton || ''));
        if(!clients.length) continue;
        let bls;
        try{
          const ouverts = await store.listWhere('stls_depot/agency_' + a.code + '/bonsLivraison', 'statut', 'not-in', FINIS);
          const livres = await store.listWhere('stls_depot/agency_' + a.code + '/bonsLivraison', 'livraison.le', '>=', depuis);
          const vus = {}; bls = [];
          ouverts.concat(livres).forEach(d => { if(vus[d.id]) return; vus[d.id] = 1; bls.push(Object.assign({ numero: d.id }, d.data)); });
        }catch(e){ log('BL', a.code, e.message); continue; }
        const types = A.prestationTypes || [];
        for(const cl of clients){
          const siens = bls.filter(b => b.statut !== 'annule' && concerne(b, cl));
          const lignes = siens.map(b => {
            const e = etatBL(b, types), adr = b.contremarqueAdresse || {};
            return { bl: b.numero, contremarque: b.contremarque || '', cp: adr.cp || '', ville: adr.ville || '', destination: destinationBL(b, types),
              etat: e.code, etatLibelle: e.libelle, date: e.code === 'livre' ? (e.le || '') : dateBL(b), plage: e.code === 'livre' ? '' : plageBL(b),
              imperative: !!(b.estImperative && b.dateImperative), dateImperative: b.estImperative ? (b.dateImperative || '') : '', colis: +b.nbColisTotal || 0 };
          }).sort((x, y) => (x.etat === 'livre') - (y.etat === 'livre') || String(x.date || '9999').localeCompare(String(y.date || '9999')) || String(x.bl).localeCompare(String(y.bl)));
          const jeton = cl.portail.jeton;
          await store.setDoc('stls_portail/' + jeton, { agence: a.code, agenceNom: a.name || '', telephone: a.telephone || A.telephone || '', mail: a.mail || '',
            clientCode: cl.code, clientNom: cl.nom || cl.code, majLe: new Date().toISOString(), bls: lignes });
          publies[a.code + '_' + cl.code] = jeton;
          if(cl.portail.mailRdv) await mailsRdv(a, cl, siens, types, jeton);
        }
      }
      // fiches d'un lien coupé ou renouvelé : effacées
      for(const k of Object.keys(registre.fiches || {})){
        const j = registre.fiches[k];
        if(publies[k] !== j){ try{ await store.deleteDoc('stls_portail/' + j); log('fiche retirée', k); }catch(e){ log('retrait', k, e.message); } }
      }
      await store.setDoc('stls_portail_etat/registre', { fiches: publies, majLe: new Date().toISOString() });
    }finally{ enCours = false; }
  }

  async function mailsRdv(a, cl, siens, types, jeton){
    const ref = 'stls_portail_etat/rdv_' + a.code + '_' + String(cl.code).replace(/[^\w-]/g, ''), connu = await store.getDoc(ref), avant = (connu && connu.bls) || {}, apres = {}, changes = [];
    siens.forEach(b => {
      if(FINIS.indexOf(b.statut) >= 0) return;
      const d = (b.rdv || {}).date || (b.estImperative && b.heureImperative ? b.dateImperative : ''), p = plageBL(b);
      if(!d) return;
      const sig = d + '|' + p; apres[b.numero] = sig;
      if(connu && avant[b.numero] !== sig) changes.push({ b, d, p, modifie: !!avant[b.numero] });
    });
    const dest = emailsValides(cl.portail.emails);
    if(!connu || !changes.length || !dest.length){ if(!connu || JSON.stringify(avant) !== JSON.stringify(apres)) await store.setDoc(ref, { bls: apres, majLe: new Date().toISOString() }); return; }
    const t = mailer(); if(!t) return;   // boîte mail non réglée : on réessaiera au prochain tour, sans rien marquer
    const lignes = changes.sort((x, y) => x.d.localeCompare(y.d)).map(c => {
      const adr = c.b.contremarqueAdresse || {}, retrait = retraitBL(c.b, types);
      return '- ' + (c.modifie ? '[MODIFIÉ] ' : '') + 'BL ' + c.b.numero + ' · ' + (c.b.contremarque || '') + ([adr.cp, adr.ville].filter(Boolean).length ? ' (' + [adr.cp, adr.ville].filter(Boolean).join(' ') + ')' : '') +
        ' : ' + (retrait ? 'retrait au dépôt' : 'livraison') + ' le ' + nomJour(c.d) + ' ' + jourFr(c.d) + (c.p ? ', ' + c.p : '');
    });
    const sujet = (changes.length > 1 ? changes.length + ' rendez-vous pris ou modifiés' : 'RDV ' + (changes[0].modifie ? 'modifié' : 'pris') + ' - BL ' + changes[0].b.numero + ' - ' + (changes[0].b.contremarque || '')) + ' - ' + (a.name || 'STLS');
    const texte = 'Bonjour,\n\n' + (changes.length > 1 ? 'Voici les rendez-vous pris ou modifiés pour vos clients :' : 'Un rendez-vous a été ' + (changes[0].modifie ? 'modifié' : 'pris') + ' pour votre client :') + '\n\n' + lignes.join('\n') +
      '\n\nTous vos rendez-vous à venir : ' + baseLien + '?c=' + jeton + '\n\nPour toute modification, merci d\'appeler l\'exploitation' + (a.telephone ? ' au ' + a.telephone : '') + '.\n\nCordialement,\n' + (a.name || 'STLS') +
      '\n\n(Message envoyé automatiquement, merci de ne pas répondre directement à cet e-mail.)';
    await t.sendMail({ from, to: dest.join(', '), replyTo: replyTo || undefined, subject: sujet, text: texte });
    await store.setDoc(ref, { bls: apres, majLe: new Date().toISOString(), dernierEnvoi: { le: new Date().toISOString(), a: dest, bls: changes.map(c => c.b.numero) } });
    log('e-mail RDV', cl.code, '→', dest.join(', '), changes.length + ' RDV');
  }
  return { cycle };
}
module.exports = { creerPortail, etatBL, destinationBL, plageBL, dateBL };
