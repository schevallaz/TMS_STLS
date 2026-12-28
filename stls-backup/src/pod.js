'use strict';
// Envoi automatique du POD (preuve de livraison) par e-mail, après chaque livraison validée dans STLS DRIVE.
// - Réglage par client dans la fiche client du TMS : podMail = { actif, type, emails: [...] }
//     type « sans_photos_lien » (par défaut) : PDF sans photos + lien sécurisé pour voir les photos
//     type « complet »                     : PDF avec les photos
//     type « sans_photos »                 : PDF sans photos, sans lien
// - Chaque minute : liens STLS DRIVE des 3 derniers jours → événements « livraison_validee » → envoi une seule fois par
//   validation (une livraison rouverte puis revalidée renvoie un POD corrigé). Attente de 3 minutes après la validation pour
//   laisser arriver les signatures, jusqu'à 30 minutes si une signature n'est pas encore envoyée par le téléphone.
// - Trace de chaque envoi : stls_pod_envois/<jeton>_<BL>_<validation> (lu par le TMS). Lien des photos : stls_pod/<id aléatoire>.
// - Emportés remis au comptoir (STLS LOG) : BL avec retraitRemisLe → même envoi, trace stls_pod_envois/retrait_<agence>_<BL>.
const crypto = require('crypto');
const O = require('./outils');

const TYPES = { sans_photos_lien: 'POD sans photos + lien vers les photos', complet: 'POD complet (avec photos)', sans_photos: 'POD sans photos' };
const PHOTOS = [['photo_enlevement', "Photos à l'enlèvement"], ['photo_livraison', 'Photos de la marchandise livrée'], ['photo_reserve', 'Photos de la réserve']];
const LIB = { arrivee_client: 'Arrivée chez le client', photo_livraison: 'Photo de la marchandise livrée', signature_client: 'Signature du client',
  signature_livreur: 'Signature du livreur', reserves: 'Réserves', photo_reserve: 'Photo de la réserve', livraison_validee: 'Livraison validée',
  cr_encaisse: 'Contre-remboursement encaissé', depart_vers_client: 'Départ du chauffeur vers le client', client_prevenu: "Client prévenu de l'arrivée du chauffeur",
  enlevement_effectue: 'Enlèvement effectué', remise_comptoir: 'Remise au comptoir (emporté)', photo_enlevement: "Photo à l'enlèvement", modification_livraison: 'Livraison rouverte pour modification' };
const CR_MODES = { cheque: 'chèque(s)', especes: 'espèces', cb: 'carte bancaire', virement: 'virement' };

function dateFr(iso){ const d = new Date(iso); if(isNaN(d.getTime())) return ''; return O.pad(d.getDate()) + '/' + O.pad(d.getMonth() + 1) + '/' + d.getFullYear() + ' ' + O.pad(d.getHours()) + ':' + O.pad(d.getMinutes()); }
function gps(ev, court){ if(!ev || ev.gpsIndisponible || ev.latitude == null) return court ? '' : 'Position GPS indisponible'; return (court ? '' : 'Position : ') + Number(ev.latitude).toFixed(5) + ', ' + Number(ev.longitude).toFixed(5) + (ev.precision != null ? ' (±' + Math.round(ev.precision) + ' m)' : ''); }
function ageMin(iso, maintenant){ const t = new Date(iso).getTime(); return isNaN(t) ? 0 : (maintenant - t) / 60000; }
function dernier(evs, type){ return evs.filter(e => e.type === type).slice(-1)[0]; }
function emailsValides(l){ return (Array.isArray(l) ? l : String(l || '').split(/[\s,;]+/)).map(x => String(x).trim()).filter(x => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)); }
function nettoyer(t){ return String(t == null ? '' : t).replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/\u2026/g, '...').replace(/[^\x00-\xFF€]/g, ''); }

// ---------- PDF (même présentation que le POD du TMS) ----------
async function pdfPod(ctx){
  const { jsPDF } = require('jspdf');
  const { b, evs, siege, type, lien, store } = ctx, retrait = !!ctx.retrait;
  const doc = new jsPDF({ unit: 'mm', format: 'a4' }), mx = 15, W = 210, cw = W - 2 * mx;
  let y = 20;
  const T = (s, x, yy, o) => doc.text(nettoyer(s), x, yy, o);
  const wrap = (s, x, yy, w, lh) => { doc.splitTextToSize(nettoyer(s), w).forEach(l => { doc.text(l, x, yy); yy += lh; }); return yy; };
  // pied de page légal du siège
  const pied = [];
  if(siege){
    const capN = /^\d+$/.test(String(siege.capital || '').replace(/\s/g, '')), capT = capN ? String(siege.capital).replace(/\s/g, '').replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' €' : String(siege.capital || '');
    const ident = [siege.nom, siege.capital ? 'capital de ' + capT : '', siege.siret ? 'SIRET ' + siege.siret : '', siege.tva ? 'TVA intracom. ' + siege.tva : ''].filter(Boolean).join(' · ');
    const adr = [siege.adresse1, siege.adresse2, [siege.cp, siege.ville].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    const ct = [siege.telephone ? 'Tél : ' + siege.telephone : '', siege.mail ? 'Email : ' + siege.mail : ''].filter(Boolean).join(' · ');
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5);
    [ident, adr ? 'Siège social : ' + adr : '', ct].filter(Boolean).forEach(p => doc.splitTextToSize(nettoyer(p), cw).forEach(l => pied.push(l)));
  }
  const piedY = pied.length ? 291 - (pied.length - 1) * 3.4 - 5 : 292, bas = piedY - 3;
  const place = h => { if(y + h > bas){ doc.addPage(); y = 20; } };
  const image = async p => { if(/^data:image\//.test(p)) return p; const buf = await store.download(p); return 'data:image/' + (/\.png$/i.test(p) ? 'png' : 'jpeg') + ';base64,' + buf.toString('base64'); };   // remise au comptoir : images déjà dans le BL
  const fmt = p => /\.png$/i.test(p) || /^data:image\/png/.test(p) ? 'PNG' : 'JPEG';
  const val = dernier(evs, 'livraison_validee'), adr = b.contremarqueAdresse || {};

  doc.setFont('helvetica', 'bold'); doc.setFontSize(16); T(retrait ? 'PREUVE DE REMISE' : 'PREUVE DE LIVRAISON', mx, y);
  doc.setFontSize(12); T('BL ' + b.numero, W - mx, y, { align: 'right' }); y += 6;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(30, 142, 87); T(retrait ? 'EMPORTÉ : REMIS AU COMPTOIR DU DÉPÔT' : 'LIVRAISON VALIDÉE', mx, y); doc.setTextColor(0, 0, 0); y += 4;
  doc.setLineWidth(0.3); doc.line(mx, y, W - mx, y); y += 8;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(11); T('Destinataire', mx, y); y += 6;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
  y = wrap(b.contremarque || '-', mx, y, cw, 5);
  if(adr.adresse1) y = wrap(adr.adresse1, mx, y, cw, 5);
  if(adr.cp || adr.ville) y = wrap([adr.cp, adr.ville].filter(Boolean).join(' '), mx, y, cw, 5);
  const clients = [...new Set((b.commandes || []).map(c => String(c.client || '').trim()).filter(Boolean))];
  if(clients.length) y = wrap('Donneur d\'ordre : ' + clients.join(' / '), mx, y, cw, 5);
  const refs = (b.commandes || []).map(c => c.labelNumber).filter(Boolean);
  if(refs.length) y = wrap('Réf. : ' + refs.join(', '), mx, y, cw, 5);
  y += 4;
  if(val){
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11); T(retrait ? 'Remise au comptoir' : 'Livraison validée', mx, y); y += 6;
    doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
    y = wrap('Le ' + dateFr(val.dateHeureAppareil) + (retrait && val.recepteur ? ' à ' + val.recepteur : '') + (retrait && val.par ? ' (remis par ' + val.par + ')' : ''), mx, y, cw, 5); if(!retrait) y = wrap(gps(val), mx, y, cw, 5); y += 4;
  }
  // signatures
  const sc = dernier(evs, 'signature_client'), sl = dernier(evs, 'signature_livreur');
  if(sc || sl){
    place(60); doc.setFont('helvetica', 'bold'); doc.setFontSize(11); T('Signatures', mx, y); y += 6;
    const colW = (cw - 8) / 2, yT = y;
    const pose = async (ev, x, titre) => {
      doc.setFont('helvetica', 'normal'); doc.setFontSize(9); T(titre, x, yT); doc.rect(x, yT + 3, colW, 35);
      if(ev && ev.signaturePath){
        try{ doc.addImage(await image(ev.signaturePath), fmt(ev.signaturePath), x + 2, yT + 5, colW - 4, 31, undefined, 'FAST'); }catch(e){ doc.text('(image indisponible)', x + 4, yT + 20); }
        doc.setFontSize(8); T(dateFr(ev.dateHeureAppareil) + (ev.signataire ? ' - ' + ev.signataire : ''), x, yT + 41);
      } else { doc.setFontSize(8); T('Non recueillie', x + 4, yT + 20); }
    };
    await pose(sc, mx, (retrait ? 'Personne qui retire' : 'Client') + (sc && sc.signataire ? ' - ' + sc.signataire : '')); if(!retrait) await pose(sl, mx + colW + 8, 'Livreur');
    y = yT + 49;
  }
  const res = dernier(evs, 'reserves');
  place(14); doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
  if(res && res.aReserves){ doc.setTextColor(232, 121, 46); T('Réserve émise', mx, y); doc.setTextColor(0, 0, 0); y += 6; doc.setFont('helvetica', 'normal'); doc.setFontSize(10); y = wrap(res.description || '', mx, y, cw, 5); }
  else { T('Réserves', mx, y); y += 6; doc.setFont('helvetica', 'normal'); doc.setFontSize(10); y = wrap('Aucune réserve', mx, y, cw, 5); }
  y += 4;
  const cr = dernier(evs, 'cr_encaisse');
  if(cr){ place(16); doc.setFont('helvetica', 'bold'); doc.setFontSize(11); T('Contre-remboursement', mx, y); y += 6; doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
    y = wrap('Encaissé : ' + String(cr.total).replace('.', ',') + ' € (' + (cr.paiements || []).map(p => (CR_MODES[p.mode] || p.mode) + ' ' + String(p.montant).replace('.', ',') + ' €').join(', ') + ')', mx, y, cw, 5); y += 4; }
  // photos : grille (POD complet) ou nombre + lien
  const photos = PHOTOS.map(([t, titre]) => [titre, evs.filter(e => e.type === t && e.photoPath)]).filter(x => x[1].length);
  if(photos.length && type === 'complet'){
    for(const [titre, l] of photos){
      place(15); doc.setFont('helvetica', 'bold'); doc.setFontSize(11); T(titre + ' (' + l.length + ')', mx, y); y += 6;
      const per = 3, gap = 4, iw = (cw - gap * (per - 1)) / per, ih = iw * 0.75;
      for(let i = 0; i < l.length; i++){
        const c = i % per; if(c === 0) place(ih + 10);
        const x = mx + c * (iw + gap); doc.rect(x, y, iw, ih);
        try{ doc.addImage(await image(l[i].photoPath), fmt(l[i].photoPath), x + 1, y + 1, iw - 2, ih - 2, undefined, 'FAST'); }catch(e){ doc.setFontSize(7); doc.text('indisponible', x + 2, y + ih / 2); }
        doc.setFont('helvetica', 'normal'); doc.setFontSize(7); T(gps(l[i], true), x, y + ih + 3);
        if(c === per - 1 || i === l.length - 1) y += ih + 8;
      }
      y += 2;
    }
  } else if(photos.length){
    place(18); doc.setFont('helvetica', 'bold'); doc.setFontSize(11); T('Photos', mx, y); y += 6; doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
    y = wrap(photos.map(([t, l]) => t + ' : ' + l.length).join(' · '), mx, y, cw, 5);
    if(lien){ doc.setTextColor(15, 107, 87); y = wrap('Consulter les photos en ligne : ' + lien, mx, y, cw, 5); doc.link(mx, y - 6, cw, 6, { url: lien }); doc.setTextColor(0, 0, 0); }
    y += 4;
  }
  // historique
  place(15); doc.setFont('helvetica', 'bold'); doc.setFontSize(11); T('Historique', mx, y); y += 6;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
  evs.filter(e => e.bl === b.numero && !(retrait && e.type !== 'remise_comptoir')).forEach(e => { place(5); y = wrap(dateFr(e.dateHeureAppareil) + ' - ' + (LIB[e.type] || e.type) + (gps(e, true) ? ' - ' + gps(e, true) : ''), mx, y, cw, 4.2); });
  if(pied.length){
    for(let p = 1; p <= doc.getNumberOfPages(); p++){
      doc.setPage(p); doc.setDrawColor(150, 150, 150); doc.setLineWidth(0.2); doc.line(mx, piedY, W - mx, piedY);
      doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(90, 90, 90);
      pied.forEach((l, i) => doc.text(l, W / 2, piedY + 4 + i * 3.4, { align: 'center' })); doc.setTextColor(0, 0, 0); doc.setDrawColor(0, 0, 0);
    }
  }
  return Buffer.from(doc.output('arraybuffer'));
}

// ---------- envoi ----------
function creerEnvoiPod(store, opts){
  opts = opts || {};
  const log = (...a) => { if(!opts.silencieux) console.log(O.horodatage(), '[POD]', ...a); };
  const baseLien = (opts.baseLien || process.env.POD_LIEN_BASE || 'https://tms.stls.fr/pod/').replace(/\/?$/, '/');
  let transport = opts.transport || null, smtpAbsentSignale = false, enCours = false;
  const smtp = { host: process.env.SMTP_HOST, port: +(process.env.SMTP_PORT || 465), secure: String(process.env.SMTP_SECURE || (process.env.SMTP_PORT === '587' ? 'false' : 'true')) === 'true',
    user: process.env.SMTP_USER, pass: process.env.SMTP_PASS, from: process.env.SMTP_FROM || process.env.SMTP_USER, replyTo: process.env.SMTP_REPLY_TO || '' };
  function mailer(){
    if(transport) return transport;
    if(!smtp.host || !smtp.user || !smtp.pass){ if(!smtpAbsentSignale){ log('boîte mail non réglée (SMTP_HOST, SMTP_USER, SMTP_PASS) : envoi des POD en attente'); smtpAbsentSignale = true; } return null; }
    const nodemailer = require('nodemailer');
    transport = nodemailer.createTransport({ host: smtp.host, port: smtp.port, secure: smtp.secure, auth: { user: smtp.user, pass: smtp.pass } });
    return transport;
  }
  const cacheAgence = {}, faits = new Set();
  async function agence(code){
    const c = cacheAgence[code];
    if(c && Date.now() - c.t < 5 * 60000) return c.v;
    const v = await store.getDoc('stls_depot/agency_' + code) || {}; cacheAgence[code] = { t: Date.now(), v }; return v;
  }
  async function globalDoc(){ const c = cacheAgence.__global; if(c && Date.now() - c.t < 30 * 60000) return c.v; const v = await store.getDoc('stls_depot/global') || {}; cacheAgence.__global = { t: Date.now(), v }; return v; }

  async function traiter(lien, token, val, maintenant, R){   // R : remise au comptoir { b, evs } (sinon livraison STLS DRIVE)
    const numero = val.bl, cle = R ? 'retrait_' + (lien.agence || '') + '_' + numero : token + '_' + numero + '_' + String(val.id || val.dateHeureAppareil || '').replace(/[^\w-]/g, '').slice(0, 60);
    if(faits.has(cle)) return;
    if(await store.getDoc('stls_pod_envois/' + cle)){ faits.add(cle); return; }
    const ag = lien.agence || '';
    const b = R ? R.b : await store.getDoc('stls_depot/agency_' + ag + '/bonsLivraison/' + numero);
    if(!b){ return; }
    const A = await agence(ag), noms = [...new Set((b.commandes || []).map(c => String(c.client || '').trim().toLowerCase()).filter(Boolean))];
    const clients = (A.clients || []).filter(c => noms.indexOf(String(c.nom || '').trim().toLowerCase()) >= 0 && c.podMail && c.podMail.actif && emailsValides(c.podMail.emails).length);
    if(!clients.length){ await store.setDoc('stls_pod_envois/' + cle, { statut: 'sans_option', bl: numero, agence: ag, token, le: new Date().toISOString() }); faits.add(cle); return; }
    // toutes les preuves de ce BL sur ce lien, dans l'ordre
    let evs = R ? R.evs : (await store.listWhere('stls_livreur/' + token + '/evenements', 'bl', '==', numero)).map(d => Object.assign({ id: d.id }, d.data));
    evs.sort((x, y) => String(x.dateHeureAppareil || '').localeCompare(String(y.dateHeureAppareil || '')));
    const ids = {}; evs.forEach(e => { ids[e.id] = e; });
    evs = evs.filter(e => e.photoPath || e.signaturePath || !/^photo_/.test(e.type || '') || !(ids[e.id + '_m'] && ids[e.id + '_m'].photoPath));
    const sigsManquantes = ['signature_client', 'signature_livreur'].some(t => { const s = dernier(evs, t); return s && !s.signaturePath; });
    if(sigsManquantes && ageMin(val.dateHeureAppareil, maintenant) < 30) return;   // le téléphone n'a pas fini d'envoyer
    const G = await globalDoc(), agL = (G.agenciesList || []).find(a => a.code === ag) || {}, siege = (G.siegesList || []).find(s => s.id === agL.siegeId) || null;
    for(const cl of clients){
      const type = TYPES[cl.podMail.type] ? cl.podMail.type : 'sans_photos_lien', dest = emailsValides(cl.podMail.emails);
      let lienPhotos = '';
      const photos = evs.filter(e => PHOTOS.some(p => p[0] === e.type) && e.photoPath);
      if(type === 'sans_photos_lien' && photos.length){
        const id = crypto.randomBytes(18).toString('base64url');
        const liste = [];
        for(const p of photos){ try{ liste.push({ titre: (PHOTOS.find(x => x[0] === p.type) || [])[1] || 'Photo', url: /^data:image\//.test(p.photoPath) ? p.photoPath : await store.urlPublique(p.photoPath), le: p.dateHeureAppareil || '', gps: gps(p, true) }); }catch(e){ log('photo', p.photoPath, e.message); } }
        await store.setDoc('stls_pod/' + id, { bl: numero, destinataire: b.contremarque || '', ville: (b.contremarqueAdresse || {}).ville || '', client: cl.nom || '', livreLe: val.dateHeureAppareil || '', photos: liste,
          agence: ag, agenceNom: agL.name || '', creeLe: new Date().toISOString(), expireLe: new Date(Date.now() + 365 * 86400000).toISOString() });
        lienPhotos = baseLien + '?id=' + id;
      }
      const pdf = await pdfPod({ b, evs, siege, type, lien: lienPhotos, store, retrait: !!R });
      const t = mailer(); if(!t) return;   // reviendra au prochain tour, sans rien marquer
      const sujet = 'POD - BL ' + numero + ' - ' + (b.contremarque || '') + (R ? ' - remis au comptoir le ' : ' - livré le ') + dateFr(val.dateHeureAppareil).slice(0, 10);
      const texte = 'Bonjour,\n\nVeuillez trouver ci-joint la preuve de livraison du BL ' + numero + ' (' + (b.contremarque || '') + (((b.contremarqueAdresse || {}).ville) ? ', ' + b.contremarqueAdresse.ville : '') + '), livré le ' + dateFr(val.dateHeureAppareil) + '.\n' +
        (lienPhotos ? '\nPhotos de la livraison : ' + lienPhotos + '\n' : '') + '\nCordialement,\n' + (agL.name || 'STLS') + (agL.telephone ? '\n' + agL.telephone : '') + '\n\n(Message envoyé automatiquement, merci de ne pas répondre directement à cet e-mail.)';
      await t.sendMail({ from: smtp.from, to: dest.join(', '), replyTo: smtp.replyTo || undefined, subject: sujet, text: texte,
        attachments: [{ filename: 'POD_' + numero + '.pdf', content: pdf, contentType: 'application/pdf' }] });
      await store.setDoc('stls_pod_envois/' + cle + (clients.length > 1 ? '_' + String(cl.code || cl.nom).replace(/[^\w-]/g, '') : ''), { statut: 'envoye', bl: numero, agence: ag, token, client: cl.nom || '', type, a: dest, lien: lienPhotos, validation: val.dateHeureAppareil || '', le: new Date().toISOString() });
      log('POD envoyé', numero, '→', dest.join(', '));
    }
    if(clients.length > 1) await store.setDoc('stls_pod_envois/' + cle, { statut: 'envoye', bl: numero, agence: ag, token, multi: true, le: new Date().toISOString() });
    faits.add(cle);
  }

  async function cycle(){
    if(enCours) return; enCours = true;
    const maintenant = opts.maintenant ? opts.maintenant().getTime() : Date.now();
    try{
      const depuis = O.ajouterJours(O.jourIso(new Date(maintenant)), -2);
      const liens = (await store.listWhere('stls_livreur', 'date', '>=', depuis)).filter(l => l.data.agence);
      for(const l of liens){
        let vals;
        try{ vals = (await store.listWhere('stls_livreur/' + l.id + '/evenements', 'type', '==', 'livraison_validee')).map(d => Object.assign({ id: d.id }, d.data)); }catch(e){ log('événements', l.id, e.message); continue; }
        // dernière validation de chaque BL, au moins 3 minutes après
        const parBL = {}; vals.forEach(v => { if(v.bl && (!parBL[v.bl] || String(v.dateHeureAppareil) > String(parBL[v.bl].dateHeureAppareil))) parBL[v.bl] = v; });
        for(const numero of Object.keys(parBL)){
          const v = parBL[numero];
          if(ageMin(v.dateHeureAppareil, maintenant) < 3) continue;
          try{ await traiter(l.data, l.id, v, maintenant); }catch(e){ log('POD', numero, 'en échec :', e.message); }
        }
      }
      // emportés remis au comptoir (STLS LOG) : le BL porte la remise (nom, photo, signature)
      const G = await globalDoc();
      for(const a of (G.agenciesList || [])){
        let bls;
        try{ bls = await store.listWhere('stls_depot/agency_' + a.code + '/bonsLivraison', 'retraitRemisLe', '>=', depuis); }catch(e){ log('remises', a.code, e.message); continue; }
        for(const d of bls){
          const b = Object.assign({ numero: d.id }, d.data), lv = b.livraison || {};
          if(b.statut !== 'livre' || lv.mode !== 'retrait' || ageMin(lv.le, maintenant) < 1) continue;
          const evs = [{ id: 'r1', bl: b.numero, type: 'remise_comptoir', dateHeureAppareil: lv.le }, { id: 'r2', bl: b.numero, type: 'livraison_validee', dateHeureAppareil: lv.le, recepteur: lv.recepteur || '', par: lv.par || '', gpsIndisponible: true }];
          if(lv.signature) evs.push({ id: 'r3', bl: b.numero, type: 'signature_client', signaturePath: lv.signature, signataire: lv.recepteur || '', dateHeureAppareil: lv.le, gpsIndisponible: true });
          if(lv.photo) evs.push({ id: 'r4', bl: b.numero, type: 'photo_livraison', photoPath: lv.photo, dateHeureAppareil: lv.le, gpsIndisponible: true });
          evs.push({ id: 'r5', bl: b.numero, type: 'reserves', aReserves: !!lv.reserves, description: lv.reserves || '', dateHeureAppareil: lv.le });
          try{ await traiter({ agence: a.code }, '', evs[1], maintenant, { b, evs }); }catch(e){ log('POD remise', b.numero, 'en échec :', e.message); }
        }
      }
    }finally{ enCours = false; }
  }
  return { cycle, _pdf: pdfPod, _mailer: mailer };
}
module.exports = { creerEnvoiPod, pdfPod, emailsValides, TYPES };
