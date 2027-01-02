'use strict';
// Relais entre deux NAS : un seul agent « actif » à la fois exécute les sauvegardes, les demandes du TMS, l'envoi des POD
// et le portail client. L'autre reste en veille et prend le relais si l'agent actif ne donne plus signe de vie
// (panne internet, NAS éteint). Quand le NAS principal revient, l'agent de secours lui rend la main.
// Document partagé : stls_backup/relais = { actif:{ nom, role, depuis }, agents:{ <nom>:{ role, vu, version } }, historique:[…] }
// Chaque agent y écrit son signe de vie (transaction) toutes les 30 s ; un agent sans signe de vie depuis DELAI est considéré absent.
const DELAI_MS = 3 * 60000;

function creerRelais(store, opts){
  const nom = String(opts.nom || 'NAS').slice(0, 40), role = opts.role === 'secours' ? 'secours' : 'principal';
  const delai = opts.delaiMs || DELAI_MS, maintenant = opts.maintenant || (() => new Date());
  let actif = false, dernier = null;
  const log = (...a) => { if(!opts.silencieux) console.log(new Date().toISOString(), '[relais]', ...a); };

  function decider(doc, t, ancienActif){
    const d = doc ? JSON.parse(JSON.stringify(doc)) : {};
    d.agents = d.agents || {};
    d.agents[nom] = { role, vu: t.toISOString(), version: opts.version || '' };
    const frais = n => !!(d.agents[n] && (t - new Date(d.agents[n].vu)) < delai);
    // ancienActif : un agent d'une version sans relais (ex. le dépôt resté en 1.1.0) donne encore signe de vie → le secours s'efface
    const principalPresent = !!ancienActif || Object.keys(d.agents).some(n => n !== nom && d.agents[n].role === 'principal' && frais(n));
    const tenant = d.actif && d.actif.nom, tenantPresent = tenant && tenant !== nom && frais(tenant);
    let prendre = false, rendre = false;
    if(role === 'principal') prendre = !tenantPresent || tenant === nom;   // un secours actif et présent garde la main jusqu'à ce qu'il la rende (pas de double actif)
    else {
      if(tenant === nom) rendre = principalPresent;           // le principal est revenu : on lui rend la main
      else prendre = !tenantPresent && !principalPresent;      // personne d'actif (ou actif muet) et pas de principal : on prend le relais
    }
    if(role === 'principal' && tenantPresent && d.actif.role === 'secours') d.retourDemande = { par: nom, le: t.toISOString() };
    const hist = e => { d.historique = [Object.assign({ le: t.toISOString() }, e)].concat(d.historique || []).slice(0, 30); };
    if(prendre && tenant !== nom){ hist({ evenement: 'relais pris', par: nom, role, precedent: tenant || '' }); d.actif = { nom, role, depuis: t.toISOString() }; if(role === 'principal') delete d.retourDemande; }
    if(rendre){ hist({ evenement: 'main rendue au principal', par: nom }); d.actif = null; }
    const estActif = !!(d.actif && d.actif.nom === nom);
    return { doc: d, actif: estActif };
  }

  async function cycle(){
    const t = maintenant();
    try{
      let ancien = false;
      if(role === 'secours'){   // agent d'une version sans relais encore actif (il écrit stls_backup/etat avec une autre version) ?
        try{ const e = await store.getDoc('stls_backup/etat'); ancien = !!(e && e.vu && !e.agentNom && e.agentVersion && e.agentVersion !== (opts.version || '') && (t - new Date(e.vu)) < delai); }catch(err){}   // un agent avec relais signe agentNom : ce n'est pas un ancien
      }
      const r = await store.transaction('stls_backup/relais', cur => { const x = decider(cur, t, ancien); return { ecrire: x.doc, resultat: x.actif }; });
      if(r !== actif) log(r ? 'cet agent (' + nom + ', ' + role + ') devient ACTIF' : 'cet agent (' + nom + ', ' + role + ') passe en VEILLE');
      actif = r; dernier = t;
    }catch(e){
      // plus d'accès à la base : on ne peut plus rien faire de toute façon ; on se considère en veille au-delà du délai
      log('signe de vie impossible :', e.message);
      if(dernier && (t - dernier) >= delai && actif){ actif = false; log('délai dépassé sans accès à la base : VEILLE'); }
    }
    return actif;
  }
  return { cycle, estActif: () => actif, nom, role, _decider: decider };
}
module.exports = { creerRelais, DELAI_MS };
