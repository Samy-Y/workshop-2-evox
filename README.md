# E-VOX : Workshop #2 — Mode d'emploi des Fake News

Application web interactive (Flask WSGI + SQLite + HTML/CSS/JS vanilla, zéro WebSocket) conçue pour accompagner en mode hybride l'atelier **« E-VOX : Workshop #2 — Mode d'emploi des Fake News »** (Nov. 2026).

---

## 1. Lancement en local

```bash
python -m venv .venv
# Windows PowerShell :
.venv\Scripts\Activate.ps1
# macOS / Linux :
# source .venv/bin/activate

pip install -r requirements.txt
python app.py
```

Au premier démarrage, la base SQLite `workshop.db` est automatiquement créée et initialisée à partir de `data/workshop_data.json`.

### Les 3 interfaces
| Route | Rôle | Détails |
| :--- | :--- | :--- |
| `http://localhost:5000/` | **Mobile Représentant** | 1 connecté par équipe (verrouillé en `100dvh`). |
| `http://localhost:5000/stage` | **Vidéoprojecteur 16:9** | Accueil QR code, Phase Blue Team (12 passages) & Grand Reveal (`100vh` sans scroll). |
| `http://localhost:5000/presenter` | **Régie Animateur** | Pilotage complet + « Outils de test ». PIN par défaut en dev : **`2026`** (modifiable via `PRESENTER_PIN`). |

---

## 2. Logos & Sons optionnels (avec fallback automatique)

- **Logos (`static/assets/`)** : déposez `logo_evox_black.png` (fonds clairs) et `logo_evox_white.png` (bandeaux `#ff3131` / `#5170ff` / noirs). Tant que les fichiers ne sont pas déposés, un badge typographique `E-VOX` propre s'affiche automatiquement.
- **Audio (`static/sounds/`)** : déposez vos 4 sons courts `phase.mp3`, `vote.mp3`, `timer_end.mp3` et `reveal.mp3`. Tant qu'ils ne sont pas présents, `Howler.js` bascule automatiquement sur un synthétiseur doux `Tone.js` (accords sinusoïdaux type marimba/cloche).

---

## 3. Déploiement sur PythonAnywhere (WSGI standard)

1. **Cloner ou téléverser le projet** dans une console Bash PythonAnywhere :
   ```bash
   git clone <url-du-repo> ~/workshop-2-evox
   cd ~/workshop-2-evox
   mkvirtualenv --python=/usr/bin/python3.11 evox-env
   pip install -r requirements.txt
   ```

2. **Créer la Web App** (onglet **Web** → *Add a new web app* → *Manual configuration* → *Python 3.11*) :
   - **Source code :** `/home/<username>/workshop-2-evox`
   - **Virtualenv :** `/home/<username>/.virtualenvs/evox-env`

3. **Configurer le fichier WSGI** (`/var/www/<username>_pythonanywhere_com_wsgi.py`) :
   ```python
   import os
   import sys

   project_home = '/home/<username>/workshop-2-evox'
   if project_home not in sys.path:
       sys.path.insert(0, project_home)

   os.environ['PRESENTER_PIN'] = 'VOTRE_PIN_SECRET'
   from wsgi import application
   ```

4. **Mapper les fichiers statiques** (onglet **Web** → section *Static files*) :
   - **URL :** `/static/`
   - **Directory :** `/home/<username>/workshop-2-evox/static`

5. **Recharger l'application** (*Reload*) puis pointer le raccourci `txt.ma/workshop-2-evox` vers l'URL PythonAnywhere. Avant le début de l'atelier, ouvrez `/presenter` → **Outils de test** → **« Réinitialiser la session »** pour repartir d'une base vierge.
