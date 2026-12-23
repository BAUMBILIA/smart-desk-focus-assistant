# Smart Desk Focus Assistant

## Surveillance de l'attention en temps réel par vision par ordinateur : détection de la somnolence (EAR), du regard détourné (yaw/pitch) et du téléphone portable (YOLOv8), avec alertes vocales

| | |
| --- | --- |
| **Réalisé par** | JOHN BAUMBILIA |
| **Encadrante** | Mme GHAZLANE Yasmine |
| **Filière** | Vision par Ordinateur — Traitement du Langage Naturel et Systèmes de Chatbot |
| **Mots-clés** | vision par ordinateur temps réel ; MediaPipe Face Mesh ; ratio d'aspect des yeux (EAR) ; orientation de la tête ; YOLOv8 ; détection d'objets ; synthèse vocale ; filtrage temporel |

### Résumé

Ce travail présente la conception et la réalisation d'un assistant de concentration pour poste de travail, fonctionnant en temps réel à partir d'une simple webcam. Le système combine trois modules de vision par ordinateur : (1) le suivi des points de repère du visage par MediaPipe Face Mesh, qui fournit le ratio d'aspect des yeux (*Eye Aspect Ratio*, EAR) pour détecter la somnolence et une estimation de l'orientation de la tête (yaw/pitch) pour détecter le regard détourné ; (2) le détecteur d'objets YOLOv8, utilisé pour signaler la présence d'un téléphone portable ; (3) une synthèse vocale (*text-to-speech*) qui déclenche des alertes non bloquantes lorsque la distraction dépasse un seuil de durée. Une logique de compteurs cumulatifs à décrémentation progressive évite les fausses alertes dues aux clignements des yeux et aux détections fugaces. Le système est livré sous deux formes partageant la même logique métier : une application web exécutée entièrement dans le navigateur (aucune image ne quitte la machine) et une application Python modulaire (OpenCV, MediaPipe, YOLOv8, pyttsx3) avec journal d'événements CSV. Des tests unitaires valident les calculs du EAR, la calibration personnalisée, les compteurs et l'estimation de la pose.

**Abstract.** This work presents the design and implementation of a real-time desk focus assistant based on a standard webcam. It combines MediaPipe Face Mesh facial landmarks (Eye Aspect Ratio for drowsiness detection and head-pose estimation for gaze aversion), the YOLOv8 object detector (cell-phone detection), cumulative counters with progressive decay (false-alarm rejection), and non-blocking voice alerts. The system ships as a browser application (100 % on-device processing) and as a modular Python application (OpenCV/MediaPipe/YOLOv8/pyttsx3) with CSV event logging. Unit tests validate the EAR computation, personal calibration, counters and head-pose estimation.

---

## 1. Introduction

Les environnements de travail et d'apprentissage modernes exposent l'utilisateur à de nombreuses distractions : somnolence, consultation du téléphone, regard détourné. Les systèmes de surveillance de la vigilance existent déjà dans le domaine automobile (détection de somnolence au volant), mais ils reposent sur des caméras spécialisées et des capteurs coûteux. L'objectif de ce projet est de montrer qu'un assistant de concentration fiable peut être construit avec une simple webcam et des modèles d'apprentissage profond légers et gratuits, en réunissant trois techniques complémentaires de vision par ordinateur.

Les questions scientifiques auxquelles ce travail répond sont les suivantes :

1. Comment quantifier la fermeture des yeux à partir de points de repère faciaux, de manière robuste et indépendante de la morphologie de l'utilisateur ? (ratio EAR + calibration personnelle)
2. Comment estimer l'orientation de la tête sans capteur supplémentaire, uniquement à partir de la géométrie des landmarks ? (heuristique yaw/pitch, alternative `solvePnP`)
3. Comment combiner deux réseaux de neurones (MediaPipe et YOLOv8) en temps réel sans faire chuter le nombre d'images par seconde (FPS) ? (inférence asynchrone, *frame skipping*, réduction de résolution)
4. Comment transformer des détections instantanées, bruitées, en décisions fiables ? (compteurs cumulatifs à décrémentation progressive, lissage par moyenne mobile)

## 2. État de l'art

**Points de repère faciaux.** MediaPipe Face Mesh [1] estime 468 points de repère 3D du visage (478 avec le raffinement de l'iris) à partir d'une seule image RGB, grâce à un réseau entièrement convolutionnel optimisé pour le temps réel mobile. Il succède aux approches classiques de détection de visage (cascade de Haar/Viola-Jones [2], HOG + SVM) en offrant une précision sous-pixellique des contours des yeux et des lèvres, indispensable pour le calcul du EAR.

**Ratio d'aspect des yeux (EAR).** Introduit par Soukupová et Čech [3] pour la détection de clignements, l'EAR est le rapport entre les distances verticales et horizontales des six points décrivant un œil. Il est approximativement constant lorsque l'œil est ouvert et tend vers zéro lorsque l'œil se ferme, ce qui en fait un descripteur simple, invariant à l'échelle et peu coûteux — idéal pour un système temps réel.

**Orientation de la tête.** Les méthodes classiques résolvent le problème *Perspective-n-Point* (PnP) [4] entre des points 3D canoniques du visage et leurs projections 2D détectées, puis décomposent la matrice de rotation en angles d'Euler (yaw, pitch, roll). Des heuristiques géométriques plus simples, fondées sur la position relative du nez, donnent une estimation suffisante pour une tâche de seuil (regard dirigé ou non vers l'écran), comme nous le verrons à la section 3.2.

**Détection d'objets en une étape.** La famille YOLO (*You Only Look Once*) [5] prédit en une seule passe du réseau les boîtes englobantes et les classes des objets. YOLOv8 [6] est *anchor-free* (sans boîtes d'ancrage prédéfinies), utilise un backbone CSPDarknet et une tête découplée ; sa version nano (`yolov8n`) vise précisément les applications temps réel sur matériel modeste, ce qui correspond à notre contrainte.

**Synthèse vocale.** Les bibliothèques *text-to-speech* (pyttsx3 côté Python, `speechSynthesis` dans les navigateurs) permettent de transformer une alerte textuelle en message sonore. Leur latence étant élevée, elles doivent être exécutées hors de la boucle de traitement d'image (section 3.5).

## 3. Méthodologie

### 3.1 Somnolence : le ratio d'aspect des yeux (EAR)

Chaque œil est décrit par six points de repère $p_1, \dots, p_6$ (deux coins et quatre points de paupières). L'EAR est défini par [3] :

$$\text{EAR} = \frac{\lVert p_2 - p_6 \rVert + \lVert p_3 - p_5 \rVert}{2 \, \lVert p_1 - p_4 \rVert}$$

Le numérateur mesure les distances verticales (ouverture de l'œil), le dénominateur la distance horizontale (largeur de l'œil). Lorsque l'œil est ouvert, l'EAR vaut typiquement entre 0,25 et 0,35 ; lorsqu'il est fermé, il chute sous 0,20. Avec MediaPipe Face Mesh, les indices utilisés sont :

- œil gauche : `[362, 385, 387, 263, 373, 380]`
- œil droit : `[33, 160, 158, 133, 153, 144]`

Nous moyennons les deux yeux pour la robustesse, puis nous lissons le signal par une **moyenne mobile** sur les 5 dernières valeurs, ce qui supprime les sauts ponctuels dus au bruit de détection des landmarks.

**Calibration personnelle.** La valeur de repos du EAR dépend de la morphologie de chaque personne (forme des yeux, lunettes). Plutôt qu'un seuil universel fixe, le système demande à l'utilisateur de regarder l'écran, les yeux ouverts, pendant 2 secondes, puis définit le seuil comme 65 % de la médiane des échantillons mesurés, borné à $[0{,}12 ; 0{,}30]$ :

$$\text{seuil}_{\text{EAR}} = \operatorname{clamp}\bigl(0{,}65 \cdot \operatorname{median}(\text{EEAR}_{\text{repos}}),\; 0{,}12,\; 0{,}30\bigr)$$

La médiane est utilisée parce qu'elle est robuste aux valeurs aberrantes (un clignement pendant la fenêtre de calibration ne fausse pas le résultat).

### 3.2 Regard détourné : estimation yaw/pitch

Nous estimons l'orientation de la tête par une heuristique géométrique sur les landmarks, suffisante pour une décision binaire « face à l'écran / ailleurs » :

- **Yaw** : décalage horizontal du nez (indice 1) par rapport au milieu des coins internes des yeux (362 et 133), normalisé par la largeur inter-oculaire (coins externes 263 et 33), converti en degrés équivalents (facteur 90).
- **Pitch** : position verticale du nez entre la ligne des yeux et le menton (152), normalisée par la hauteur du visage (front 10 → menton 152) ; regarder vers le bas (écran bas, téléphone) augmente le pitch.

L'utilisateur est considéré « ailleurs » si $|\text{yaw}| > 25°$ ou $\text{pitch} > 20°$ (seuils réglables). Pour une précision métrique, `cv2.solvePnP` peut être branché sur les mêmes points (nez, coins des yeux, coins de la bouche, menton) avec un modèle 3D canonique du visage.

### 3.3 Téléphone portable : YOLOv8

La détection d'objets repose sur YOLOv8 nano (`yolov8n.pt`, ~6 Mo). Dans le jeu de données COCO, la classe **67** correspond à « cell phone ». Nous ne conservons que les prédictions de cette classe avec une confiance minimale de 0,45 ; la boîte englobante est dessinée sur la vidéo pour rendre la détection explicable à l'utilisateur. Dans la version web, le modèle COCO-SSD [7] joue le même rôle côté navigateur, chargé à la demande, avec une bascule manuelle toujours disponible en repli.

### 3.4 Compteurs cumulatifs : du signal instantané à la décision

Les détecteurs ci-dessus produisent des décisions par image, bruitées : un clignement dure 0,1 à 0,3 s, une détection YOLO peut apparaître et disparaître en quelques images. Déclencher une alerte dès qu'un événement est vu une seule fois produirait de nombreuses fausses alarmes. Nous introduisons donc, pour chaque canal (Sleep, Away, Phone), un **compteur cumulatif** $c(t)$ :

$$c(t + \Delta t) = \begin{cases} c(t) + \Delta t & \text{si l'événement est présent} \\ \max\bigl(0,\; c(t) - 0{,}5\,\Delta t\bigr) & \text{sinon} \end{cases}$$

L'alerte est émise une seule fois lorsque $c(t)$ atteint le seuil configuré (défaut : Sleep 3 s, Away 4 s, Phone 3 s), puis le compteur doit redescendre sous 50 % du seuil avant de pouvoir alerter à nouveau. La décrémentation douce garantit qu'un clignement isolé ne peut jamais déclencher d'alerte, tandis qu'une fermeture des yeux prolongée le fait systématiquement.

### 3.5 Intégration temps réel et optimisation

Exécuter MediaPipe et YOLOv8 sur chaque image à pleine résolution ferait chuter les FPS. Trois techniques, combinées, maintiennent un affichage fluide :

1. **Résolution réduite** : le flux est ramené à 640×480 avant inférence — largement suffisant pour un visage ou un téléphone.
2. **Frame skipping** : MediaPipe (léger) tourne sur chaque image ; YOLOv8 ne tourne que toutes les 5 images, ce qui est largement suffisant pour une alerte de distraction (une vérification toutes les ~150 ms).
3. **Multithreading** : l'inférence YOLOv8 et la synthèse vocale pyttsx3 tournent sur des threads séparés ; la boucle d'affichage ne bloque jamais. La file d'attente vocale ne contient qu'un seul message (le plus récent), avec un *cooldown* de 8 s par type d'alerte pour éviter les répétitions.

### 3.6 Interface utilisateur

L'interface affiche le flux vidéo annoté (contour des yeux, nez, boîtes de détection), les statistiques (FPS, EAR, yaw, pitch, état) et trois barres de progression représentant les compteurs Sleep/Away/Phone. En Python/OpenCV, le texte est dessiné sur un calque noir semi-transparent fusionné par `cv2.addWeighted`, ce qui garantit la lisibilité quel que soit l'arrière-plan. Le code couleur est constant dans les deux versions : **vert** = situation normale, **ambre** = seuil proche (≥ 60 %), **rouge** = alerte active. Un journal horodaté (CSV) enregistre chaque événement pour un suivi des progrès dans le temps.

## 4. Implémentation

### 4.1 Deux livrables, une même logique

Le projet est livré en deux formes qui partagent exactement les mêmes algorithmes (EAR, yaw/pitch, compteurs, seuils) :

- **Version web** (`index.html`, `assets/`) : webcam via `getUserMedia`, MediaPipe Face Mesh côté client, COCO-SSD chargé à la demande, synthèse vocale du navigateur. Aucune image ne quitte la machine.
- **Version Python** (`smart_desk_assistant/`) : OpenCV + MediaPipe + YOLOv8 + pyttsx3, structurée en modules indépendants et testables (`ear.py`, `gaze.py`, `counters.py`, `phone_detector.py`, `alerts.py`, `ui.py`, `assistant.py`, `config.py`), orchestrée par la classe `FocusAssistant`.

### 4.2 Architecture logicielle

La classe `FocusAssistant` encapsule les modèles et l'état ; la boucle principale reste courte (capture → `process_frame` → affichage). Chaque module a une responsabilité unique : calcul du EAR et calibration, estimation de la pose, compteurs cumulatifs, détection du téléphone, alertes vocales, dessin du HUD. Cette séparation rend le système maintenable : remplacer YOLOv8 par un autre détecteur, ou brancher `solvePnP`, ne touche qu'un seul module.

## 5. Expérimentation

### 5.1 Protocole de test

Les modules de logique pure (EAR, calibration, compteurs, pose) sont validés par des tests unitaires (`tests/test_assistant.py`, 10 tests) qui ne nécessitent ni webcam ni modèle : des landmarks synthétiques géométriquement cohérents sont générés pour vérifier le calcul du EAR (œil ouvert vs fermé), la robustesse de la calibration (médiane, bornes), le comportement des compteurs (un clignement répété ne déclenche jamais d'alerte ; un front montant unique au franchissement du seuil) et la classification du regard (face caméra vs tête tournée vs regard vers le bas).

### 5.2 Résultats

Les 10 tests passent. Les vérifications automatiques confirment en outre la syntaxe des modules JavaScript (`node --check`) et la compilation Python de l'ensemble des fichiers. Sur le plan fonctionnel, l'expérience montre que le lissage du EAR et la décrémentation douce des compteurs suppriment les fausses alertes tout en conservant une réactivité de l'ordre de la seconde sur les événements réels.

### 5.3 Discussion et limites

Plusieurs limites doivent être mentionnées honnêtement. L'estimation yaw/pitch est une heuristique en degrés « équivalents », suffisante pour un seuil de distraction mais pas pour une mesure métrique précise ; `solvePnP` serait nécessaire pour cela. Le EAR peut être perturbé par des lunettes à reflets, une faible luminosité ou une caméra très éloignée. La détection du téléphone dépend de la visibilité de l'objet dans le champ de la webcam : un téléphone tenu hors champ n'est pas détecté (d'où la bascule manuelle de repli). Enfin, le système est un outil d'auto-assistance volontaire, non un dispositif de surveillance imposé : toutes les données restent locales.

## 6. Conclusion

Ce projet démontre qu'un assistant de concentration temps réel, fondé sur trois briques de vision par ordinateur complémentaires (landmarks faciaux et EAR, estimation de pose, détection d'objets YOLOv8), peut être réalisé avec une simple webcam et des modèles légers, à condition de soigner deux aspects souvent négligés : la **calibration personnelle** (chaque visage est différent) et le **filtrage temporel** (des compteurs cumulatifs qui transforment des détections instantanées bruitées en décisions fiables). Les perspectives d'évolution incluent l'estimation de pose par `solvePnP`, la détection de la posture, l'analyse de la fatigue sur la durée (tendance du EAR sur la session) et un tableau de bord de progression hebdomadaire à partir du journal CSV.

---

## Installation et utilisation (macOS, Windows, Linux/Unix)

Le projet est librement clonable et téléchargeable sur **macOS, Windows et Linux/Unix**. Vous pouvez soit cloner le dépôt Git, soit télécharger le code depuis la page GitHub du projet (bouton vert **Code → Download ZIP**), puis suivre les étapes ci-dessous selon votre système.

### Étape 1 — Récupérer le projet

```bash
git clone https://github.com/BAUMBILIA/smart-desk-focus-assistant.git
cd smart-desk-focus-assistant
```

Sans Git : ouvrez la page du dépôt sur GitHub, cliquez sur **Code**, puis **Download ZIP**, et décompressez l'archive.

### Étape 2 — Créer un environnement virtuel et installer les dépendances

**macOS / Linux (Unix)** :

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

**Windows (PowerShell)** :

```powershell
py -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

Le premier lancement télécharge automatiquement le modèle YOLOv8 nano (`yolov8n.pt`, ~6 Mo). Aucune configuration supplémentaire n'est requise : pyttsx3 utilise la synthèse vocale native de chaque système (SAPI sous Windows, NSSpeechSynthesizer sous macOS, eSpeak sous Linux — installez le paquet `espeak-ng` si la voix ne fonctionne pas sous Linux).

### Étape 3 — Lancer

```bash
python run.py                      # webcam 0, seuils par défaut
python run.py --camera 1           # autre webcam
python run.py --calibrate          # calibration EAR au démarrage (2 s)
python run.py --sleep 2 --away 5 --phone 4 --no-voice
python run.py --help               # toutes les options
```

Touches pendant l'exécution : `q` quitter, `c` calibrer, `p` basculer le téléphone manuel. Chaque événement est journalisé dans `focus_log.csv`.

### Version web (sans installation)

La version déployée fonctionne directement dans le navigateur (Chrome, Edge, Firefox, Safari récents) sur macOS, Windows et Linux : ouvrez la page publiée, cliquez sur **« Démarrer la surveillance »** et autorisez la webcam. Aucune donnée n'est envoyée sur un serveur.

### Tests

```bash
python tests/test_assistant.py     # 10 tests, sans webcam ni modèle
```

## Structure du dépôt

| Fichier | Rôle |
| --- | --- |
| `index.html`, `assets/css/`, `assets/js/` | Version web (webcam, MediaPipe Face Mesh, COCO-SSD, voix du navigateur) |
| `smart_desk_assistant/config.py` | Seuils centralisés (`FocusConfig`) |
| `smart_desk_assistant/ear.py` | EAR, lissage, calibration du seuil personnel |
| `smart_desk_assistant/gaze.py` | Orientation de la tête (yaw/pitch) |
| `smart_desk_assistant/counters.py` | Compteurs cumulatifs anti-faux-positifs |
| `smart_desk_assistant/phone_detector.py` | YOLOv8 sur thread séparé + frame skipping |
| `smart_desk_assistant/alerts.py` | Alertes vocales pyttsx3 non bloquantes |
| `smart_desk_assistant/ui.py` | HUD OpenCV : panneaux semi-transparents, jauges codées couleur |
| `smart_desk_assistant/assistant.py` | Classe `FocusAssistant` qui orchestre tout |
| `smart_desk_assistant/main.py`, `run.py` | CLI |
| `tests/test_assistant.py` | Tests unitaires |
| `architecture.md`, `requirements.md` | Design et exigences |

## Références

[1] G. Lugaresi et al., « MediaPipe: A Framework for Building Perception Pipelines », *arXiv:1906.08172*, 2019.
[2] P. Viola et M. Jones, « Rapid Object Detection using a Boosted Cascade of Simple Features », *CVPR*, 2001.
[3] T. Soukupová et J. Čech, « Real-Time Eye Blink Detection using Facial Landmarks », *CVWW*, 2016.
[4] E. Marchand, H. Uchiyama et F. Spindler, « Pose Estimation for Augmented Reality: A Hands-On Survey », *IEEE TVCG*, 2016.
[5] J. Redmon et al., « You Only Look Once: Unified, Real-Time Object Detection », *CVPR*, 2016.
[6] G. Jocher, A. Chaurasia et J. Qiu, « YOLOv8 », Ultralytics, 2023. https://github.com/ultralytics/ultralytics
[7] TensorFlow.js, « COCO-SSD object detection model », https://github.com/tensorflow/tfjs-models/tree/master/coco-ssd

## Vie privée

Traitement 100 % local dans les deux versions : aucun envoi réseau des images. Le journal CSV ne contient que des horodatages et des types d'événements, jamais d'images.
