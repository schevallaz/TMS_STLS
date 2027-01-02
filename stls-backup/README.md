# Agent de sauvegarde STLS (NAS DS918+)

Ce petit programme tourne en continu sur le NAS, dans Docker. Il écrit les sauvegardes du TMS dans un dossier partagé du NAS. Le TMS (Paramètres › Maintenance › 💾 Sauvegardes) sert à le régler, à lui donner des ordres et à suivre son travail.

## Ce qu'il fait

| Opération | Quand | Fichier |
|---|---|---|
| **Sauvegarde quotidienne** : activité du jour (tournées, BL, preuves de livraison avec photos et signatures, ramasses, dérogations) et, si l'option est cochée, une copie complète de la base sans les photos | chaque jour à l'heure réglée (23:00 par défaut). Si le NAS était éteint, elle est rattrapée à son redémarrage, jusqu'à 3 jours en arrière | `daily_2026-12-15.zip` |
| **BACKUP** des données terminées d'une période : BL livrés, retournés ou annulés, tournées terminées, preuves du livreur, commandes sorties, journaux | automatiquement le 1er du mois pour le mois écoulé, ou à la demande depuis le TMS (mois, trimestre, période libre) | `backup_2026-11.zip` ou `backup_2026-10-01_au_2026-12-31.zip` |
| **Purge** de la base active | **jamais automatiquement** : seulement sur demande d'un administrateur, avec la confirmation tapée « PURGER » | — |
| **Restauration**, complète ou par période, en fusion ou en écrasement, avec un rapport d'intégrité | sur demande d'un administrateur, avec la confirmation tapée « RESTAURER » | — |
| **Contrôle d'intégrité** (SHA-256) de toutes les archives | chaque dimanche, et à la demande | — |

Chaque archive est accompagnée de deux fichiers :
- `nom.zip.sha256` : son empreinte ;
- `nom.zip.info.json` : son résumé.

Dans chaque archive, `consulter.html` permet de **lire le contenu sans rien restaurer** : décompresse l'archive sur un PC et ouvre ce fichier.

Chaque opération est inscrite dans le journal (date, heure, auteur, contenu, résultat), visible dans le TMS.

Garanties de la purge :
- seuls les documents **identiques** à l'archive sont supprimés : un document modifié depuis l'archivage est conservé ;
- le journal des suppressions n'est jamais purgé ;
- une archive qui échoue au contrôle d'intégrité ne peut servir ni à purger ni à restaurer.

## Installation (une seule fois)

### 1. Dossier partagé
Dans DSM › Panneau de configuration › **Dossier partagé**, crée le dossier `STLS-Backup` sur le volume 1.

Conseil : ajoute ce dossier à une tâche **Hyper Backup** vers l'autre NAS ou vers un disque USB. Tu auras ainsi une seconde copie hors de cette machine.

### 2. Clé du compte de service Firebase
1. Console Firebase › projet `gestion-depot-de9a4` › ⚙️ Paramètres du projet › **Comptes de service** › « Générer une nouvelle clé privée ».
2. Avec File Station, dépose le fichier JSON téléchargé dans `/volume1/docker/stls-backup/secrets/` et renomme-le `compte-service.json`.
3. Supprime-le ensuite de ton PC (dossier Téléchargements).

⚠ Cette clé donne un accès complet à la base. Ne l'envoie à personne, ne la mets **jamais** dans GitHub. Le fichier `.gitignore` de ce dossier l'exclut déjà.

### 3. Lancer l'agent (SSH, port 2298)
```sh
ssh -p 2298 ton-compte-dsm@ip-du-nas
cd /volume1/docker
sudo git clone https://github.com/schevallaz/TMS_STLS.git stls-tms
cd stls-tms/stls-backup
sudo docker-compose up -d --build
sudo docker logs -f stls-backup        # Ctrl+C pour quitter l'affichage
```
Dans les journaux, la ligne `agent de sauvegarde 1.0.0 — dossier /backup` doit apparaître. Côté TMS, Paramètres › Sauvegardes › 📡 État doit afficher « 🟢 Agent en ligne ».

### 4. Règles Firestore
Publie la dernière version des règles (`regles-firestore-v35.txt` ou plus récente), à la racine du dépôt, dans Console Firebase › Firestore › Règles.

## Deuxième NAS en secours (panne internet)

Depuis la version 1.2.0, l'agent peut tourner sur **deux NAS à la fois**, à deux endroits avec deux connexions internet différentes. Un seul travaille ; l'autre attend.

| Situation | Ce qui se passe |
|---|---|
| Les deux NAS sont en ligne | Le NAS **principal** (dépôt) fait tout : sauvegardes, demandes du TMS, POD par e-mail, portail client. Le **secours** reste en veille. |
| Panne internet (ou NAS éteint) au dépôt | Au bout de **3 minutes** sans signe de vie du principal, le secours prend le relais et rattrape aussitôt ce qui était dû (sauvegarde du jour, POD en attente). |
| Le dépôt revient | Le secours rend la main dans la minute. Jamais deux agents actifs en même temps : pas de POD envoyé deux fois. |

Le TMS (Paramètres › Sauvegardes › 📡 État) affiche les deux NAS, celui qui est actif et les dernières bascules.

### Installer le secours sur le deuxième NAS
1. Sur le deuxième NAS : paquet **Docker** (DSM 7.1) ou **Container Manager** (DSM 7.2 et plus), SSH activé.
2. Crée le dossier partagé `STLS-Backup` et le dossier `/volume1/docker/stls-backup/secrets/`.
3. Copie-y **toi-même** les deux fichiers secrets du premier NAS, `compte-service.json` et `smtp.env` (File Station, ou une clé USB). Ne les envoie à personne et ne les mets pas dans GitHub.
4. En SSH :
```sh
cd /volume1/docker
sudo git clone https://github.com/schevallaz/TMS_STLS.git stls-tms
cd stls-tms/stls-backup
printf 'AGENT_ROLE=secours\nAGENT_NOM=SECOURS\n' | sudo tee .env
sudo docker-compose up -d --build
sudo docker logs -f stls-backup     # « … — SECOURS (secours) » puis « passe en VEILLE »
```
5. Sur le NAS du **dépôt**, déclare-le comme principal puis relance l'agent :
```sh
cd /volume1/docker/stls-tms/stls-backup
sudo git pull
printf 'AGENT_ROLE=principal\nAGENT_NOM=DEPOT\n' | sudo tee .env
sudo docker-compose up -d --build
```
Sans fichier `.env`, l'agent fonctionne seul comme avant.

### Garder les sauvegardes au même endroit
Pendant une panne, les sauvegardes sont écrites sur le NAS de secours. Pour retrouver toutes les archives sur les deux NAS, synchronise le dossier `STLS-Backup` dans les deux sens avec **Synology Drive ShareSync** (ou une tâche Hyper Backup de chaque côté). Une restauration ou une purge demandée depuis le TMS est faite par le NAS actif, avec les archives qu'il a sur son disque.

## Envoi automatique des POD par e-mail

Les emportés remis au comptoir dans STLS LOG (nom, photo, signature) reçoivent aussi leur POD, avec le même réglage client : « Preuve de remise », trace `stls_pod_envois/retrait_<agence>_<BL>`.

Depuis la version avec `src/pod.js`, l'agent envoie aussi la **preuve de livraison (POD)** par e-mail, quelques minutes après chaque livraison validée dans STLS DRIVE, aux clients pour qui l'option est cochée dans le TMS (Base › Fiche client › 📧 Envoi automatique du POD : type de POD et adresses e-mail).

| Type de POD (fiche client) | Contenu de l'e-mail |
|---|---|
| POD sans photos + lien (recommandé) | PDF léger (signatures, réserves, historique) + lien sécurisé vers les photos (page `pod/` du site, valable 1 an) |
| POD complet | PDF avec les photos |
| POD sans photos | PDF seul |

Chaque envoi est tracé dans `stls_pod_envois` et s'affiche dans le TMS (Livraisons › Preuves / POD du BL : « 📧 POD envoyé le … à … »).

### Régler la boîte mail d'envoi (une seule fois)
Avec File Station, crée le fichier texte **`/volume1/docker/stls-backup/secrets/smtp.env`** (il est **obligatoire**, même vide, pour que l'agent démarre) :
```
SMTP_HOST=ssl0.ovh.net
SMTP_PORT=465
SMTP_USER=contact@ton-domaine.fr
SMTP_PASS=le-mot-de-passe-de-la-boite
SMTP_FROM=STLS <contact@ton-domaine.fr>
SMTP_REPLY_TO=contact@ton-domaine.fr
```
Valeurs selon le fournisseur de la boîte :

| Fournisseur | SMTP_HOST | SMTP_PORT |
|---|---|---|
| OVH | `ssl0.ovh.net` | 465 |
| Gmail / Google Workspace | `smtp.gmail.com` (mot de passe d'application obligatoire) | 465 |
| Outlook / Microsoft 365 | `smtp.office365.com` | 587 |
| IONOS | `smtp.ionos.fr` | 465 |

Puis relance l'agent (voir « Mise à jour »). Tant que la boîte n'est pas réglée, l'agent écrit « boîte mail non réglée » dans ses journaux et **garde les POD en attente** : ils partent dès que le réglage est fait (livraisons des 3 derniers jours).

⚠ Ce fichier contient un mot de passe : il reste dans `secrets/`, jamais dans GitHub.

## E-mails du module Facturation (agent 1.3.0)
Depuis Facturation (factures, avoirs, devis, relances, relevés de compte), le bouton « ✉ Envoyer par e-mail » dépose le message dans `stls_mails_factures`. L'agent actif l'envoie dans la minute avec **la même boîte mail que les POD** (`secrets/smtp.env`). Les réponses vont à l'e-mail de la société réglé dans Facturation › Société et mentions.

Après l'envoi, le TMS affiche « envoyé » sur la facture, et les PDF joints sont retirés de la base (ils se régénèrent dans le TMS). En cas d'échec, l'agent réessaie à chaque tour ; après 5 échecs, le TMS affiche « échec » avec le message d'erreur.

## Mise à jour
```sh
cd /volume1/docker/stls-tms && sudo git pull
cd stls-backup && sudo docker-compose up -d --build
```

## Changer de disque
Le TMS règle seulement le **sous-dossier**, à l'intérieur du dossier monté. Pour écrire sur un autre disque, par exemple un disque USB branché sur le NAS (`/volumeUSB1/usbshare`), modifie la première ligne `volumes:` de `docker-compose.yml` :
```yaml
      - /volumeUSB1/usbshare/STLS-Backup:/backup
```
Relance ensuite avec `sudo docker-compose up -d`.

Si le disque n'est pas branché, ou s'il est plein ou en lecture seule, l'agent le signale. Le TMS affiche alors « Disque externe indisponible » avec un bouton « Relancer la sauvegarde ».

## Repartir de zéro après une perte
1. Réinstalle l'agent (étapes 2 et 3).
2. Dans le TMS, Paramètres › Sauvegardes › ♻️ Restauration : choisis la dernière `daily_…` (copie complète de la base) en mode **fusion**.
3. Restaure ensuite les `backup_…` dont tu as besoin.

Le rapport affiché après chaque restauration compte les documents par type et vérifie les références : BL → tournée, tournée → lien chauffeur, preuve → photo, commande → BL.

## Tests

`node test/test-mails-factures.js` : e-mails du module Facturation (envoi, pièces jointes, 5 essais).
`node test/test-pod.js` : envoi des POD (réglage client, attente des signatures, envoi unique, lien des photos, PDF).
```sh
npm install && npm test
```
Les tests tournent sur une fausse base en mémoire. Ils couvrent la sauvegarde quotidienne, le BACKUP, le contrôle d'une archive corrompue, la purge, la restauration, le disque absent et les demandes du TMS.

## Portail client des RDV (agent 1.1.0)

Toutes les 5 minutes, pour chaque client dont la fiche (Gestion Dépôt › Clients › Fiche client détaillée › Portail client) a le portail activé, l'agent publie une fiche résumée `stls_portail/<jeton>` : n° de BL, contremarque, ville, destination, date et plage du RDV, statut. Jamais de prix ni le BL lui-même. Le client la consulte sur `https://tms.stls.fr/portail/?c=<jeton>`, en lecture seule. Un lien coupé ou renouvelé efface l'ancienne fiche.

Option « e-mail à chaque RDV pris ou modifié » : un message groupé par client et par tour, avec la même boîte SMTP que les POD. À l'activation, les RDV déjà pris sont notés sans envoi. Suivi : `stls_portail_etat/`. Règles Firestore : v37.
