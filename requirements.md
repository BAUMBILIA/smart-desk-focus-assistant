# Exigences — Smart Desk Focus Assistant

## Demande utilisateur (source : pasted_content.txt)

Concevoir un « Smart Desk Focus Assistant » qui surveille l'attention en
temps réel :

1. **Visage et yeux (MediaPipe)** : points de repère faciaux, ratio d'aspect
   des yeux (EAR) pour la somnolence, orientation de la tête (yaw/pitch)
   pour le regard détourné.
2. **Objets (YOLOv8)** : détection d'un téléphone portable sur le bureau.
3. **Alertes vocales (pyttsx3 côté Python, synthèse vocale du navigateur
   côté web)** quand la distraction dure au-delà d'un seuil.
4. **Interface** : flux vidéo en direct, statistiques (FPS, EAR, état),
   barres de progression Sleep / Away / Phone.
5. **Livrables** : code Python modulaire, étapes d'installation, explication
   de l'intégration MediaPipe + YOLOv8 en temps réel fluide.

## Exigences fonctionnelles retenues

- Capture webcam avec démarrage/arrêt explicites et message d'erreur clair
  si la caméra est refusée ou absente.
- EAR calculé sur les deux yeux, lissé (moyenne mobile), seuil réglable et
  calibration personnelle en 2 secondes.
- Yaw/pitch estimés depuis les landmarks ; « away » si |yaw| ou pitch
  dépassent les seuils pendant la durée configurée.
- Compteurs cumulatifs Sleep/Away/Phone : incrément si événement, décrément
  progressif sinon (un clignement ne déclenche jamais d'alerte).
- Barres de progression codées couleur : vert < 50 %, ambre < 100 %, rouge
  à seuil atteint, avec valeur `courant / seuil s`.
- Alertes vocales non bloquantes, avec cooldown anti-répétition et
  interrupteur général.
- Détection téléphone : YOLOv8 en Python ; COCO-SSD chargé à la demande
  dans le navigateur, avec bascule manuelle de repli toujours disponible.
- Journal des événements horodatés exportable en CSV (Python : écriture
  directe ; web : bouton d'export).
- Statistiques de session : FPS, EAR courant, % de temps concentré, nombre
  d'alertes.

## Contraintes

- Aucune image vidéo ne quitte l'appareil (traitement 100 % local).
- La version web doit fonctionner sur l'aperçu Manus (HTTPS) et une fois
  publiée ; pas de backend requis (statique).
- Le dépôt GitHub doit contenir le code Python complet et la version web.

## Hors périmètre

- Identification de personnes, enregistrement vidéo, envoi réseau.
- Détection de posture complète (évoquée comme piste future uniquement).
