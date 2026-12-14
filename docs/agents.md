# Agents BeamUp — mise en service

**Depuis le 14/12/2026, BeamUp n'appelle plus aucune API d'IA payante.** Les agents (tournois, promotion, modérateur, vérificateur des jeux) sont exécutés depuis le PC de l'administrateur, par ses abonnements ; le site ne fait que poser les questions et appliquer ses garde-fous. Les variables `ANTHROPIC_API_KEY`, `CLAUDE_MODEL` et `AGENTS_EXTERNES` ne sont plus lues, et Vercel n'a plus de tâche planifiée pour les agents. Les passages ci-dessous qui parlent de l'API ou de Vercel Cron décrivent l'ancien fonctionnement.

Les routes `/api/agents/*` restent le point d'entrée des agents. Ils sont pilotés depuis **`/pilotage`**, page réservée aux signataires du Safe `0x5DBE…6a1e` (2 signataires, seuil 1, sur les quatre réseaux).

| Agent | Quand | Ce qu'il fait seul | Ce qui attend un signataire |
|---|---|---|---|
| Tournois | lundi 13 h UTC (9 h en Guadeloupe) | analyse l'audience, crée et annonce un tournoi gratuit (Discord + mail), rappel la veille, archivage | annulation, lots des partenaires |
| Promotion | mardi 12 h UTC | recherche web (créateurs et événements, Antilles d'abord), rédige posts, newsletter, messages de démarchage, décisions | tout, sauf les posts Discord si « publication automatique » est cochée. Le démarchage s'envoie toujours à la main. |
| Modération | chaque jour 10 h UTC | balaie les nouveaux commentaires, masque ceux contraires à la charte (`/charte`) | rétablir ou masquer un commentaire |

Les trois agents sont **arrêtés par défaut**. On les active dans `/pilotage` → Vue d'ensemble.

## Variables d'environnement (Vercel → Settings → Environment Variables)

| Variable | Rôle |
|---|---|
| `ANTHROPIC_API_KEY` | Clé de l'API Claude (console.anthropic.com) |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | Upstash Redis (déjà utilisé pour les vues) |
| `CRON_SECRET` | Secret long et aléatoire ; Vercel l'envoie aux tâches planifiées |
| `ADMIN_SESSION_SECRET` | 32 caractères aléatoires minimum ; signe les sessions de `/pilotage` |
| `ADMIN_SECRET` | Facultatif : accès aux routes d'administration par script (`x-admin-secret`) |
| `UNSUBSCRIBE_SECRET` | Secret aléatoire ; signe les liens de désinscription |
| `RESEND_API_KEY`, `NEWS_FROM_EMAIL` | Envoi des mails (Resend, domaine vérifié), ex. `BeamUp <news@beamup.beautifull-earthcorp.tech>` |
| `ADMIN_EMAIL` | Reçoit les rapports des agents et les signalements |
| `DISCORD_WEBHOOK_URL` | Webhook du salon d'annonces (Discord → Paramètres du salon → Intégrations) |
| `NEXT_PUBLIC_DISCORD_INVITE_URL` | Lien d'invitation affiché sur `/jeux` |
| `GAME_PRODUCTS` | Œuvres premium du jeu, `réseau:œuvre:type`, ex. `56:42:jeu,56:43:pass-saison-1` |
| `SITE_URL` | Facultatif, par défaut `https://beamup.beautifull-earthcorp.tech` |

Générer un secret : `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

## Ordre de mise en service

1. Publier Chains & Crowns comme œuvre premium sur BeamUp (et un pass saison si voulu), noter les numéros d'œuvre, remplir `GAME_PRODUCTS`.
2. Créer les variables ci-dessus, redéployer.
3. Se connecter à `/pilotage` avec un wallet signataire du Safe, vérifier que la configuration est au vert.
4. Activer l'agent modérateur, puis lancer l'agent promotionnel une fois à la main et relire ses propositions.
5. Agent des tournois : le mode tournoi du jeu est prêt (voir « Déroulement d'un tournoi ») ; l'activer quand l'audience le permet, ou créer un tournoi à la main dans `/pilotage` → Tournois.

## Garde-fous légaux et RGPD codés en dur

- Tournois : inscription gratuite (aucun droit d'inscription), réservée aux possesseurs de l'édition complète ou d'un pass saison (achat vérifié par signature du wallet) ; lots uniquement ceux déclarés dans `/pilotage` (offerts par des partenaires) ; mentions légales ajoutées par le code à chaque annonce ; une annonce par semaine au maximum ; dates, places et cadence bornées.
- Contacts : consentement explicite, finalité unique (news et tournois), désinscription en un clic dans chaque mail, effacement sur demande, coordonnées des simples inscrits à un tournoi effacées après 90 jours.
- Promotion : jamais de NFT présenté comme placement ni de promesse de revenus ; démarchage limité aux organisations et pages professionnelles publiques, envoyé par un humain.
- Modération : rien n'est effacé (les commentaires sont sur la blockchain), seulement masqué sur BeamUp avec la raison ; signalement possible par tous ; dernier mot aux signataires.

## Coûts à prévoir

- Claude : modération en effort `low` (quelques centimes par jour au volume actuel), agent des tournois une fois par semaine, agent promotionnel une fois par semaine avec au plus 8 recherches web (10 $ les 1 000 recherches, plus les jetons).
- Resend : gratuit jusqu'à 3 000 mails par mois.
- Vercel : l'agent promotionnel peut durer plusieurs minutes (`maxDuration = 300`), ce qui demande le « Fluid compute » activé (par défaut sur les nouveaux projets).

## Déroulement d'un tournoi

Code : `src/lib/tournamentPlay.ts` (moteur), `src/app/api/tournaments/play` (API du jeu), `js/tournament.js` dans le jeu (portfolio).

1. **Inscription** sur `/jeux#tournoi` : gratuite, réservée aux possesseurs de l'édition complète (le joueur connecte le wallet de l'achat et signe un message, sans transaction ni frais ; un wallet = un joueur). Il reçoit son **lien personnel** (affiché, et envoyé par mail) vers la version web du jeu : `…/chains-and-crowns/index.html?tournoi=<jeton>`. Sans ce lien, la démo n'a pas accès aux tournois.
2. **Début** : à l'heure prévue, la première consultation (un joueur, la page Jeux ou `/pilotage`) apparie les inscrits en système suisse. Aucune tâche planifiée n'est nécessaire.
3. **Ronde** : chaque joueur ouvre son lien ; le jeu signale sa présence, affiche son adversaire et sa couleur, puis « Jouer ma partie » ouvre une salle pair-à-pair privée (identifiant secret connu des deux joueurs seulement), avec une pendule par joueur (cadence du tournoi).
4. **Résultat** : déclaré automatiquement par le jeu des deux joueurs, avec la liste des coups. Concordance → validé ; désaccord → **litige** (nulle provisoire, mail à l'administrateur, à trancher dans `/pilotage` → Tournois → « Arbitrer »).
5. **Forfait** : 10 minutes après le début de la ronde, un joueur présent dont l'adversaire n'est pas venu peut réclamer la victoire.
6. **Fin de ronde** : toutes les tables réglées, ou délai dépassé (2 × cadence + 20 min). Au délai, une déclaration unique est retenue ; un joueur absent perd par forfait et est retiré des rondes suivantes.
7. **Fin** : classement (points, puis départage Buchholz), annonce Discord, mail aux joueurs, mail à l'administrateur avec les gagnants et les lots à remettre. L'agent archive le tournoi le lundi suivant (ou bouton « Archiver »).

Nombre de joueurs impair : un joueur exempté par ronde (1 point, jamais deux fois le même). Le nombre de rondes est réduit si les inscrits sont trop peu nombreux pour éviter les revanches.

## Reste à faire

- Comptes officiels BeamUp sur les réseaux sociaux (l'agent rédige des posts X, Instagram, TikTok, LinkedIn et Facebook, publiés à la main).

## Agents exécutés depuis le PC (sans crédit d'API)

Les agents des tournois et de la promotion, ainsi que le balayage quotidien du modérateur, peuvent tourner depuis le PC de l'administrateur, par un abonnement, au lieu de l'API payante. Le site garde tous ses garde-fous ; seule la « réflexion » change de place.

Fonctionnement (`src/lib/externalAgent.ts`, `src/lib/claude.ts`) : le PC appelle `POST /api/agents/tournament` ou `/api/agents/promotion` avec l'en-tête `x-admin-secret` et un corps `{ "answers": {} }`. La route se déroule normalement ; à chaque question destinée à Claude, elle répond `409 { need: { key, kind, system, prompt, schema } }`. Le PC fait répondre son agent, ajoute la réponse sous `answers[key]` et rappelle la route, jusqu'à recevoir `200`.

| Variable (Vercel) | Rôle |
|---|---|
| `ADMIN_SECRET` | Obligatoire pour ce mode : secret long et aléatoire, le même que dans `beamup_agent.env` sur le PC |
| `AGENTS_EXTERNES` | `1` : la tâche planifiée de Vercel laisse la main au PC s'il a fait le travail dans les dernières 24 h ; sinon elle l'exécute elle-même avec l'API (secours quand le PC est éteint) |
| `CLAUDE_MODEL` | Facultatif : modèle de l'API pour le secours des agents (défaut `claude-haiku-5-5`). La relecture de sécurité des jeux reste toujours sur Opus. |

Côté PC : `Documents\Beautiful Earth Corp\equipe_locale\agents_beamup.py tournament|promotion`, à planifier **avant** les tâches de Vercel (lundi et mardi matin). Seul le conseil du modérateur avant l'envoi d'un commentaire reste sur l'API (Haiku) : il doit répondre à l'instant. Si l'API est indisponible, le commentaire passe sans conseil.

« Lancer maintenant » (page de pilotage) : pour ces trois agents, le bouton dépose une demande (`/api/agents/request`) que le PC vient chercher toutes les trois minutes (`veille_beamup.py`) ; elle expire au bout d'une heure si le PC est éteint.

## Connexion à /pilotage : wallet + Windows Hello

Deux contrôles, tous deux obligatoires (`src/lib/adminAuth.ts`, `src/lib/adminPasskey.ts`, route `/api/admin/passkey`) :

1. le wallet d'un signataire du Safe signe le message de connexion ;
2. le signataire confirme son identité sur son appareil avec Windows Hello (visage, empreinte ou code PIN de sa session Windows). Standard WebAuthn, authentificateur intégré à l'appareil, vérification de l'utilisateur exigée.

À la première connexion, le signataire enregistre son appareil ; ensuite seul cet appareil est accepté (un appareil par signataire). La clé privée reste dans l'appareil ; le site ne garde que la clé publique. Tant que la seconde étape n'est pas faite, la session n'ouvre aucune route d'administration.

Appareil perdu ou remplacé : remettre l'enregistrement à zéro avec un script muni de `ADMIN_SECRET`, puis se reconnecter pour enregistrer le nouvel appareil :

    curl -X DELETE https://beamup.beautifull-earthcorp.tech/api/admin/passkey -H "x-admin-secret: …" -H "Content-Type: application/json" -d '{"address":"0x…"}'

Les scripts authentifiés par `ADMIN_SECRET` (agents exécutés depuis le PC) ne passent pas par Windows Hello.

## Fonctionnement sans API (depuis le 14/12/2026)

| Agent | Qui réfléchit | Quand |
|---|---|---|
| Tournois | agent `beamuptournois` du PC | lundi 8 h (tâche du PC) ou « Lancer maintenant » |
| Promotion | agent `beamuppromotion` du PC | mardi 7 h ou « Lancer maintenant » |
| Modérateur, balayage | agent `moderateur` du PC | tâche du PC, « Lancer maintenant », et dans les minutes qui suivent chaque nouveau commentaire |
| Modérateur, conseil avant envoi | filtre de formules évidentes, sans IA (`quickVerdict`, `src/lib/moderation.ts`) | à l'instant |
| Vérificateur des jeux | agent `beamupverificateur` du PC (modèle le plus fort) | après chaque dépôt : `/api/games/review` |

- Dépôt d'un jeu : la question de relecture est préparée et mise en attente ; le PC rend l'avis, visible dans `/pilotage` → Jeux. Le jeu attend de toute façon la validation d'un signataire.
- PC éteint : rien ne tourne et rien n'est dépensé. Les demandes attendent une heure, les jeux à relire quatorze jours.
- Côté PC : `Documents\Beautiful Earth Corp\equipe_locale\agents_beamup.py tournament|promotion|moderation|games` et `veille_beamup.py` (toutes les trois minutes).

