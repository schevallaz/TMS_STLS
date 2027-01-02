'use strict';
// Envoi des e-mails du module Facturation du TMS (factures, relances, relevés de compte).
// Le TMS dépose chaque message dans stls_mails_factures/<id> :
//   { statut: 'a_envoyer', a: [adresses], sujet, texte, replyTo, pieces: [{ nom, base64 }], type, agence, factureIds, creeLe, creePar }
// L'agent l'envoie avec la boîte mail réglée dans secrets/smtp.env, puis écrit statut 'envoye' (pièces retirées pour alléger la base :
// le PDF se régénère dans le TMS) ou, après 5 essais, statut 'erreur' avec le message.
const O = require('./outils');
const ESSAIS = 5;
const emailsValides = l => (Array.isArray(l) ? l : String(l || '').split(/[\s,;]+/)).map(x => String(x).trim()).filter(x => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));

function creerMailsFactures(store, opts){
  opts = opts || {};
  const log = (...a) => { if(!opts.silencieux) console.log(O.horodatage(), '[factures]', ...a); };
  let transport = opts.transport || null, smtpAbsentSignale = false, enCours = false;
  const smtp = { host: process.env.SMTP_HOST, port: +(process.env.SMTP_PORT || 465), secure: String(process.env.SMTP_SECURE || (process.env.SMTP_PORT === '587' ? 'false' : 'true')) === 'true',
    user: process.env.SMTP_USER, pass: process.env.SMTP_PASS, from: process.env.SMTP_FROM || process.env.SMTP_USER, replyTo: process.env.SMTP_REPLY_TO || '' };
  function mailer(){
    if(transport) return transport;
    if(!smtp.host || !smtp.user || !smtp.pass){ if(!smtpAbsentSignale){ log('boîte mail non réglée (SMTP_HOST, SMTP_USER, SMTP_PASS) : e-mails de facturation en attente'); smtpAbsentSignale = true; } return null; }
    transport = require('nodemailer').createTransport({ host: smtp.host, port: smtp.port, secure: smtp.secure, auth: { user: smtp.user, pass: smtp.pass } });
    return transport;
  }
  async function cycle(){
    if(enCours) return; enCours = true;
    try{
      const l = await store.listWhere('stls_mails_factures', 'statut', '==', 'a_envoyer');
      if(!l.length) return;
      const t = mailer(); if(!t) return;
      for(const d of l){
        const m = d.data, p = 'stls_mails_factures/' + d.id, a = emailsValides(m.a);
        if(!a.length){ await store.setDoc(p, { statut: 'erreur', erreur: 'aucune adresse e-mail valide', traiteLe: new Date().toISOString() }, true); continue; }
        try{
          await t.sendMail({ from: (opts.from || smtp.from), to: a.join(', '), replyTo: m.replyTo || smtp.replyTo || undefined, subject: String(m.sujet || 'Facture'), text: String(m.texte || ''),
            attachments: (m.pieces || []).filter(x => x && x.base64).map(x => ({ filename: String(x.nom || 'document.pdf').replace(/[\\/:*?"<>|]+/g, ' '), content: Buffer.from(x.base64, 'base64'), contentType: 'application/pdf' })) });
          await store.setDoc(p, { statut: 'envoye', envoyeLe: new Date().toISOString(), a, pieces: (m.pieces || []).map(x => ({ nom: x.nom })) }, true);
          log('e-mail envoyé', m.type || '', '→', a.join(', '), '·', m.sujet || '');
        }catch(e){
          const essais = (m.essais || 0) + 1;
          await store.setDoc(p, essais >= ESSAIS ? { statut: 'erreur', erreur: String(e.message || e).slice(0, 300), essais, traiteLe: new Date().toISOString() } : { essais, dernierEchec: String(e.message || e).slice(0, 300) }, true);
          log('e-mail en échec (' + essais + '/' + ESSAIS + ')', m.sujet || '', ':', e.message);
        }
      }
    }finally{ enCours = false; }
  }
  return { cycle };
}
module.exports = { creerMailsFactures, emailsValides };
