# Architecture — Smart Desk Focus Assistant

## Vue d'ensemble

Le projet est livré en deux formes complémentaires qui partagent exactement la
même logique métier :

1. **Version web déployée** (`index.html` + `assets/`) : elle tourne dans le
   navigateur, utilise la webcam via `getUserMedia`, MediaPipe Face Mesh côté
   client pour le visage/les yeux, et la synthèse vocale du navigateur
   (`speechSynthesis`) pour les alertes. Aucune image ne quitte la machine.
2. **Version Python** (`smart_desk_assistant/`) : OpenCV + MediaPipe +
   YOLOv8 (Ultralytics) + pyttsx3, modulaire et testée, pour un usage local
   hors navigateur avec journal CSV des distractions.

## Design

- **Design Movement** : cockpit de pilotage « mission control » sombre,
  inspiré des tableaux de bord d'avionique : panneaux profonds, chiffres
  monospaced, halos lumineux discrets.
- **Core Principles** : lisibilité immédiate (un coup d'œil suffit pour
  savoir si l'on est concentré), feedback temps réel sans saccade, honnêteté
  des capteurs (chaque indicateur affiche sa source), zéro friction au
  démarrage.
- **Color Philosophy** : fond graphite quasi noir pour réduire la fatigue
  visuelle pendant de longues sessions de travail ; le vert émeraude
  « focus » signale le calme, l'ambre l'approche du seuil, le rouge vif
  l'alerte active. La couleur porte le sens, pas la décoration.
- **Layout Paradigm** : la vidéo occupe la gauche comme un pare-brise, les
  jauges Sleep/Away/Phone forment une colonne d'instruments à droite,
  façon tour de contrôle. Le reste (historique, réglages) se déploie dessous.
- **Signature Elements** : barres de progression à seuil avec valeur
  `x.x / seuil s`, pastille d'état pulsée, réticule de suivi des yeux sur la
  vidéo.
- **Interaction Philosophy** : un seul bouton principal « Démarrer la
  surveillance », tout le reste est réglable mais jamais bloquant.
- **Animation** : transitions douces sur les jauges, pulsation uniquement
  quand une alerte est active (l'animation signale l'urgence, rien d'autre).
- **Typography System** : « Space Grotesk » pour les titres, « Inter » pour
  le texte courant, « JetBrains Mono » pour les chiffres et mesures.
- **Brand Essence** : « Votre copilote de concentration, qui veille pendant
  que vous travaillez » — attentif, discret, bienveillant.
- **Brand Voice** : direct et encourageant. « Posez ce téléphone. » /
  « Encore concentré, belle session. »
- **Wordmark & Logo** : œil stylisé formé d'un arc et d'un point, évoquant
  à la fois la caméra et l'indice EAR.
- **Signature Brand Color** : vert émeraude `#00e5a0`.

## Modules web (`assets/js/`)

| Module | Rôle |
| --- | --- |
| `ear.js` | Calcul du ratio d'aspect des yeux (EAR), lissage par moyenne mobile |
| `gaze.js` | Estimation yaw/pitch de la tête à partir des landmarks, classification « regarde ailleurs » |
| `counters.js` | Compteurs cumulatifs Sleep / Away / Phone avec décrémentation progressive |
| `alerts.js` | Alertes vocales non bloquantes avec anti-répétition |
| `phone.js` | Détection de téléphone (COCO-SSD chargé paresseusement, repli manuel) |
| `app.js` | Boucle vidéo, MediaPipe Face Mesh, HUD canvas, graphique EAR, journal CSV |

## Modules Python (`smart_desk_assistant/`)

| Module | Rôle |
| --- | --- |
| `config.py` | `FocusConfig` : seuils, durées, calibration |
| `ear.py` | EAR MediaPipe, lissage, calibration du seuil personnel |
| `gaze.py` | Orientation de la tête (heuristique + `solvePnP` optionnel) |
| `phone_detector.py` | YOLOv8 classe 67 « cell phone », inférence sur thread séparé |
| `counters.py` | Compteurs cumulatifs anti-faux-positifs |
| `alerts.py` | `pyttsx3` sur thread dédié, cooldown par type d'alerte |
| `ui.py` | Panneaux semi-transparents, barres de progression codées couleur |
| `assistant.py` | Classe `FocusAssistant` qui orchestre tout |
| `main.py` | Point d'entrée CLI (`python run.py`) |

## Optimisation temps réel

- MediaPipe tourne sur chaque image (léger) ; YOLOv8 / COCO-SSD tournent
  toutes les 5 images ou sur un thread séparé.
- Entrée vidéo réduite à 640×480 avant inférence.
- Compteurs cumulatifs : +dt quand l'événement est présent, −dt/2 sinon,
  pour absorber les clignements et les détections fugaces.
