# Scénarios de panne

Ce document décrit, pour chaque panne prévue, ce que font la passerelle (`src/`) et l'API (dépôt `manora-live-api`) d'après le code actuel, comment la provoquer sur le Pi, et où en est la vérification.

Valeurs du code utilisées ci-dessous :

| Élément | Valeur | Source |
| --- | --- | --- |
| Battement de cœur de la passerelle | 30 s (`HEARTBEAT_MS`) | `src/config.ts` |
| Terminal hors ligne côté API | 90 s sans battement, contrôle toutes les 15 s | `fleet.ts` (`TERMINAL_TIMEOUT_MS`), `server.ts` |
| Appareil hors ligne côté API | 2 h sans nouvelles, contrôle toutes les 15 s | `fleet.ts` (`DEVICE_TIMEOUT_MS`) |
| File locale | `/data/queue.json` (volume Docker `passerelle-data`), 10 000 événements au plus, écriture atomique (fichier temporaire puis renommage) | `src/queue.ts`, `compose.yaml` |
| Envoi des événements | lots de 100, `POST /terminal/events`, délai de 10 s par requête | `src/index.ts`, `src/api.ts` |
| Événement ancien | plus de 2 min : enregistré, mais ne déclenche aucune règle | `fleet.ts` (`RULE_MAX_AGE_MS`) |
| Commande avec attente | 504 si l'appareil ne confirme pas son état en 5 s | `fleet.ts` (`COMMAND_TIMEOUT_MS`) |
| Reconnexion MQTT | toutes les 5 s | `src/index.ts` |
| Reconnexion WebSocket | délai doublé à chaque échec (2 s, 4 s, …), 30 s au plus | `src/index.ts` |
| Redémarrage du conteneur | `restart: unless-stopped` | `compose.yaml` |

Colonne « Résultat » : « à vérifier sur le Pi » tant qu'aucun essai n'a été fait sur le matériel. Aucun résultat n'est annoncé ici sans preuve.

## Cas particulier : un appareil est-il marqué hors ligne par l'API ?

Oui, mais avec un délai long. `Fleet.sweep()` (appelée toutes les 15 s) passe un appareil hors ligne s'il n'a rien envoyé depuis **2 heures**, diffuse `device.status` (`online: false`) et écrit « <nom> hors ligne » dans le journal. Il repasse en ligne dès qu'un nouvel événement arrive (`ingest`). Le délai de 2 h est voulu : les capteurs Zigbee sur pile ne se signalent pas à intervalle court.

Limites constatées dans le code :

- Un capteur dont la pile est vide apparaît donc encore « en ligne » pendant 2 h au plus. Dans l'intervalle, la seule alerte possible est le niveau de batterie remonté avant l'arrêt (champ `battery`).
- La passerelle ne signale rien par elle-même : elle ne surveille pas `zigbee2mqtt/bridge/state` ni les messages de disponibilité (le topic `bridge` est ignoré). La détection repose uniquement sur l'API.
- Quand un terminal passe hors ligne (90 s), ses appareils ne sont pas marqués hors ligne en même temps : ils le deviennent individuellement au bout de 2 h.
- Aucun test automatique ne couvre `sweep()` (ni pour les terminaux, ni pour les appareils).

## 1. Wi-Fi / Internet du Pi coupé puis rétabli

**Comportement attendu**

- Les capteurs continuent d'envoyer à Zigbee2MQTT, qui publie sur Mosquitto (local) : la passerelle les reçoit et les ajoute à `/data/queue.json`.
- Chaque tentative d'envoi échoue (`API injoignable`), le lot reste en tête de file, rien n'est supprimé. Le journal du conteneur affiche `envoi en attente (N événement(s) en file)`.
- Le battement de cœur échoue ; au bout de 90 s l'API passe le terminal hors ligne (journal : « Terminal … hors ligne », message `terminal.status`).
- Le canal WebSocket se ferme et se reconnecte avec un délai croissant (30 s au plus).
- Au retour du réseau, le prochain battement réussit, l'API remet le terminal en ligne, puis la passerelle resynchronise les appareils en attente et vide la file par lots de 100, dans l'ordre.
- L'API enregistre tous les événements dans l'historique avec leur date d'origine. Ceux de plus de 2 min ne déclenchent aucune règle (pas de photo ni de notification en retard). Les événements des deux dernières minutes déclenchent les règles normalement.
- Si la coupure dépasse 10 000 événements, les plus anciens sont abandonnés.
- **Mode dégradé** : si l'API ne répond plus depuis `FALLBACK_AFTER_MS` (60 s par défaut), la passerelle allume elle-même la prise `FALLBACK_LIGHT` par MQTT, en local. La borne garde sa lumière sans les règles du serveur. Au retour de l'API, les règles reprennent la main (par exemple « éteindre après 1 minute »).

**Pour tester**

1. Vérifier que le terminal est « en ligne » dans le back-office.
2. Sur le Pi, couper la sortie vers Internet (couper le hotspot, ou `sudo ip link set wlan0 down` / débrancher le partage).
3. Déclencher 3 à 5 événements (appuyer sur le bouton, allumer/éteindre la prise) et lire `docker logs -f manora-live-passerelle`.
4. Compter la file : `docker exec manora-live-passerelle sh -c 'cat /data/queue.json | wc -c'` (le fichier grossit) ou lire le message « en file ».
5. Attendre plus de 90 s : le terminal doit passer hors ligne dans le back-office.
6. Rétablir le réseau. Observer : « appareils synchronisés », file qui se vide, terminal en ligne, événements visibles dans l'historique de l'appareil avec leurs heures d'origine.
7. Vérifier qu'aucune règle ne s'est déclenchée pour les événements vieux de plus de 2 min (journal de l'API).

| Vérification | Résultat |
| --- | --- |
| Mode dégradé : bascule une seule fois après le délai, retour avec l'API | Test automatique : `tests/fallback.test.ts` |
| Persistance et relecture de la file sur disque | Test automatique : `tests/normalize.test.ts` (« file locale : persistée sur disque et relue au redémarrage, bornée ») |
| Renvoi par lots, terminal hors ligne puis en ligne, règles non déclenchées pour les vieux événements | à vérifier sur le Pi |

## 2. API indisponible

**Comportement attendu** (Pi connecté à Internet, VPS ou conteneur `manora-live-api` arrêté)

- Même comportement que le scénario 1 côté passerelle : file sur disque, nouvelle tentative à chaque événement et à chaque battement.
- Une réponse 400 ou 422 de l'API écarte le lot concerné pour ne pas bloquer la file (journal : « lot rejeté par l'API, écarté »). Les erreurs réseau, 5xx et 401 provoquent seulement une nouvelle tentative plus tard.
- Au redémarrage de l'API (`restart: unless-stopped`), la base SQLite est dans le volume `manora-live-data` : rien n'est perdu. Le terminal est marqué hors ligne puis repasse en ligne au premier battement reçu.
- Les clients du back-office et de l'app perdent leur WebSocket ; leur reconnexion relève de ces applications (non vérifiée ici).

**Pour tester**

1. Sur le VPS : `docker stop manora-live-api`.
2. Déclencher quelques événements sur le Pi et lire les journaux de la passerelle.
3. Attendre plus de 30 s pour voir les battements en échec (« battement de cœur en échec »).
4. `docker start manora-live-api`. Vérifier la vidange de la file et le retour « en ligne ».
5. Variante : changer `TERMINAL_KEY` côté API pour provoquer un 401 et vérifier que la file se conserve (aucun événement supprimé).

| Vérification | Résultat |
| --- | --- |
| Conservation de la file | Test automatique : `tests/normalize.test.ts` (file locale) |
| Rejet 400/422, reprise après 5xx ou 401 | à vérifier sur le Pi |
| Redémarrage de l'API sans perte de données | à vérifier sur le VPS |

Point d'attention relevé dans le code : l'API ignore (sans erreur) les événements d'un appareil qu'elle ne connaît pas encore, tout en répondant 200. Si une file contenait des événements d'un appareil non encore synchronisé par `PUT /terminal/devices`, ils seraient supprimés de la file sans être enregistrés. La passerelle envoie la liste des appareils à chaque battement réussi avant de vider la file, ce qui limite le risque ; il n'est pas testé.

## 3. Pi redémarré / coupure de courant

**Comportement attendu**

- Au démarrage, Docker relance le conteneur (`restart: unless-stopped`), à condition que le service Docker soit activé au démarrage du système.
- La file est relue depuis `/data/queue.json` (volume nommé, persistant). Le journal affiche au démarrage le nombre d'événements en file.
- La file est écrite par fichier temporaire puis renommage : une coupure pendant l'écriture laisse l'ancien fichier intact. Si le fichier est quand même illisible ou invalide, la passerelle démarre avec une file vide (le contenu est alors perdu).
- Zigbee2MQTT et Mosquitto sont des services systemd : ils doivent être activés (`systemctl enable`) et relancés au démarrage. Mosquitto doit être prêt avant que la passerelle se connecte ; sinon la passerelle réessaie toutes les 5 s.
- Les événements produits pendant l'arrêt du Pi ne sont pas récupérés (les capteurs n'ont pas de mémoire côté Pi) ; l'API passe le terminal hors ligne au bout de 90 s.
- Au retour : battement, synchronisation des appareils, vidange de la file.

**Pour tester**

1. Couper le réseau (scénario 1) et générer des événements pour remplir la file.
2. Débrancher l'alimentation du Pi (ou `sudo reboot` pour une version propre).
3. Rebrancher, attendre le démarrage, sans se connecter. Puis `docker ps`, `systemctl status zigbee2mqtt mosquitto`.
4. Rétablir le réseau et vérifier que les événements de l'étape 1 arrivent dans l'API.
5. Contrôler `systemctl is-enabled docker zigbee2mqtt mosquitto` et la politique `Restart=` des deux unités.

| Vérification | Résultat |
| --- | --- |
| Relecture de la file au démarrage | Test automatique : `tests/normalize.test.ts` (file locale persistée et relue) |
| Relance automatique des conteneurs et services, sans intervention | à vérifier sur le Pi |
| Coupure franche pendant l'écriture de la file | à vérifier sur le Pi |

## 4. Capteur sans pile ou hors de portée

**Comportement attendu**

- La passerelle ne reçoit plus rien de ce capteur et ne s'en aperçoit pas : aucune alerte locale, aucun événement.
- L'API garde l'appareil « en ligne » avec sa dernière valeur jusqu'à 2 h sans nouvelles, puis le passe hors ligne (message `device.status`, entrée « hors ligne » dans le journal). Voir le cas particulier ci-dessus.
- Les règles qui dépendent de ce capteur ne se déclenchent plus ; celles avec une durée (`forSeconds`) ne sont pas déclenchées par l'absence de mesure.
- Quand le capteur revient (pile remplacée, retour à portée), son premier message le remet en ligne (journal : « en ligne »).

**Pour tester**

1. Retirer la pile du bouton (ou l'éloigner / l'enfermer dans une boîte métallique).
2. Vérifier dans le back-office que la fiche reste « en ligne » (comportement attendu pendant 2 h).
3. Pour ne pas attendre 2 h : lancer l'API en local avec une horloge avancée, ou temporairement réduire `DEVICE_TIMEOUT_MS` dans un essai local. Ne pas modifier la production.
4. Remettre la pile et vérifier le retour en ligne.

| Vérification | Résultat |
| --- | --- |
| Passage hors ligne d'un appareil après 2 h (`sweep`) | à vérifier sur le Pi (aucun test automatique de `sweep`) |
| Retour en ligne à la réception d'un événement | à vérifier sur le Pi |

## 5. Zigbee2MQTT ou Mosquitto arrêté

**Comportement attendu**

- Mosquitto arrêté : la passerelle perd sa connexion MQTT (journal : `MQTT : …`) et réessaie toutes les 5 s. À la reconnexion elle se réabonne (`bridge/devices` et `+`) ; la liste des appareils, message retenu par Zigbee2MQTT, est relue. Le battement de cœur continue : le terminal reste « en ligne » alors qu'il ne reçoit plus de mesures.
- Zigbee2MQTT arrêté (Mosquitto actif) : plus aucune mesure n'arrive, la passerelle reste connectée et le terminal reste « en ligne ». Les commandes publiées sur `zigbee2mqtt/<appareil>/set` ne sont lues par personne.
- Dans les deux cas, l'API ne signale la panne qu'indirectement : les appareils passent hors ligne après 2 h sans nouvelles. La passerelle n'envoie pas d'état de santé Zigbee2MQTT.
- Les unités systemd doivent se relancer d'elles-mêmes (politique `Restart=` à contrôler sur le Pi) ; au retour de Zigbee2MQTT, les mesures reprennent sans action sur la passerelle.

**Pour tester**

1. `sudo systemctl stop mosquitto`, observer `docker logs -f manora-live-passerelle` (tentatives toutes les 5 s), puis `sudo systemctl start mosquitto` : « connecté à MQTT » doit réapparaître seul.
2. `sudo systemctl stop zigbee2mqtt`, appuyer sur le bouton : aucun événement. `sudo systemctl start zigbee2mqtt` : les mesures reprennent.
3. Vérifier la reprise automatique : `sudo systemctl kill -s KILL zigbee2mqtt`, puis `systemctl status zigbee2mqtt` après quelques secondes.

| Vérification | Résultat |
| --- | --- |
| Reconnexion MQTT après arrêt de Mosquitto | à vérifier sur le Pi |
| Reprise des mesures après arrêt de Zigbee2MQTT | à vérifier sur le Pi |
| Relance automatique par systemd | à vérifier sur le Pi |

## 6. WebSocket de commandes coupé

**Comportement attendu**

- La passerelle se reconnecte seule : 2 s, 4 s, 8 s, … jusqu'à 30 s entre deux essais ; le compteur est remis à zéro à la réouverture. Les mesures et battements continuent par HTTP, le terminal reste « en ligne ».
- Pendant la coupure, une commande envoyée par l'API (ou une règle avec action « commande ») échoue immédiatement en **504** « Le terminal ne répond pas » : `sendToTerminal` ne trouve aucun terminal connecté, la commande n'est ni mise en attente ni rejouée. Même chose pour l'ouverture de l'appairage (`permit_join`).
- La coupure peut venir du proxy nginx du VPS (mise à niveau WebSocket pour `/ws`) ; l'API envoie un ping toutes les 30 s pour maintenir la connexion ouverte.

**Pour tester**

1. Redémarrer l'API (`docker restart manora-live-api`) : le WebSocket se ferme, la passerelle affiche « canal de commandes fermé, nouvelle tentative dans N s ».
2. Pendant ce temps, envoyer une commande depuis le back-office : 504 attendu.
3. Attendre la reconnexion (« canal de commandes ouvert ») et renvoyer la commande : elle doit passer.

| Vérification | Résultat |
| --- | --- |
| 504 si le terminal n'est pas connecté en WebSocket | Test automatique : `api/tests/http.test.ts` (commande avec terminal non connecté, statut 504) |
| Reconnexion avec délai croissant | à vérifier sur le Pi |

## 7. Commande vers la prise sans réponse

**Comportement attendu**

- Avec attente de confirmation, l'API envoie `terminal.command` puis attend que l'état réel de la capacité revienne par `/terminal/events`. Sans retour en **5 s**, elle répond **504** « L'appareil n'a pas confirmé la commande à temps ». La commande n'est pas annulée : si la prise finit par réagir, son état est mis à jour par la mesure suivante.
- La passerelle publie la commande sur `zigbee2mqtt/<appareil>/set` sans attendre de réponse et sans réessai. Si l'appareil est inconnu d'elle, elle l'ignore (journal : « commande ignorée : appareil inconnu »).
- Une commande publiée alors que la connexion MQTT est coupée est conservée en mémoire par la bibliothèque MQTT et partira à la reconnexion (comportement par défaut de la bibliothèque, non vérifié) : elle peut alors s'exécuter avec retard, sans passer par l'API.
- Les commandes lancées par une règle n'attendent pas de confirmation : un échec est seulement écrit dans le journal du serveur.

**Pour tester**

1. Débrancher la prise (ou l'éloigner), puis envoyer « allumer » depuis le back-office : 504 après environ 5 s.
2. Rebrancher la prise et vérifier que son état est remis à jour par la mesure suivante.
3. Variante : arrêter Zigbee2MQTT (scénario 5) puis envoyer la commande : 504 après 5 s ; observer si elle s'exécute au redémarrage (elle ne devrait pas, le message n'étant pas retenu côté Mosquitto).

| Vérification | Résultat |
| --- | --- |
| Commande exécutée et état confirmé | à vérifier sur le Pi |
| 504 après 5 s sans confirmation | à vérifier sur le Pi (le test existant de l'API couvre seulement le terminal non connecté) |
| Commande publiée pendant une coupure MQTT | à vérifier sur le Pi |
