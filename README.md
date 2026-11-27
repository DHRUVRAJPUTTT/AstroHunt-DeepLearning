---
title: Cosmic Detector
emoji: 🔭
colorFrom: yellow
colorTo: blue
sdk: docker
app_port: 7860
pinned: false
---

# Cosmic Detector – web app

Draw a light curve (or load a real telescope curve) and a 1D CNN trained on 21,007 real light curves from Kepler, OGLE and ALCDEF says whether it is a **Planet**, **Lensing**, **Asteroid** or **Other**, shows **which part of the curve decided it**, and measures **rough physics** (planet size and orbit, lensing tE and black-hole candidates, asteroid spin).

(The block at the top of this file is for Hugging Face: it tells them to build the app with the `Dockerfile` on port 7860. Leave it there.)

## What is in this folder

```
cosmic-detector-app/
├── backend/
│   ├── app.py          the server (FastAPI): API + sends out the web page
│   ├── cosmic.py       the science, copied from the notebook (Step 5, 8, 24, 25, 26)
│   └── models/         ← put the files from app_export.zip here
├── frontend/
│   ├── index.html      the 6 screens
│   ├── styles.css      the look (brown, cream, baby blue)
│   └── app.js          drawing pad, charts, animations, talking to the server
├── Dockerfile          recipe Hugging Face uses to build the server
├── deploy_to_hf.py     uploads this folder to Hugging Face
└── README.md           this file
```

## Step 1 – Export the trained models from Colab
1. Open the notebook in Colab and run it (Runtime → Run all). If your last run is still open, just run the last cell, **Step 31**.
2. In Google Drive, open `MyDrive/CosmicData/results/` and download **`app_export.zip`**.
3. Unzip it into **`backend/models/`**. You should see `cnn_model.keras`, `lstm_model.keras`, `mlp_model.keras`, `classic_models.joblib`, `examples.json`, `meta.json` and `requirements.txt`.

## Step 2 – Run it on your computer
Open the `cosmic-detector-app` folder in VS Code, then open a terminal (Terminal → New Terminal).

Use **the same Python version as Colab**: open `backend/models/meta.json` and look at `"python"` (for example `3.12.x` → install Python 3.12 from python.org). The library versions are copied from Colab and may not install on an older Python.

**Mac / Linux** (replace 3.12 with Colab's version)
```bash
cd backend
python3.12 -m venv .venv
source .venv/bin/activate
pip install -r models/requirements.txt
uvicorn app:app --reload --port 8000
```

**Windows** (replace 3.12 with Colab's version)
```bat
cd backend
py -3.12 -m venv .venv
.venv\Scripts\activate
pip install -r models\requirements.txt
uvicorn app:app --reload --port 8000
```

Open **http://localhost:8000**. The status pill in the top-right corner should say **Online**.
The install takes a few minutes and about 2 GB (mostly TensorFlow). It all stays in `backend/.venv`; delete that folder to free the space.

## Step 3 – Prove it matches the notebook
On the **About** screen press **Run the check**. It runs all 7 models on the real test curves saved by Step 31 (10 per class; only 5 planets exist in the test set, so 35 curves) and compares every answer with the answer the notebook saved. It should say **✓ PASSED** (245 of 245 answers identical).
You can also open http://localhost:8000/api/check-notebook directly.

## Step 4 – Put it online (free, Hugging Face Spaces)
1. Make a free account at https://huggingface.co.
2. Create a token: Settings → Access Tokens → **New token** → type **Write**.
3. In the terminal (with the `.venv` still active), from the `cosmic-detector-app` folder:
   ```bash
   pip install huggingface_hub
   huggingface-cli login          # paste the token
   python deploy_to_hf.py YOUR-USERNAME/cosmic-detector
   ```
4. Hugging Face builds the app (5–10 minutes the first time). The script prints the link, e.g. `https://your-username-cosmic-detector.hf.space`.

To update the app later, change the files and run `python deploy_to_hf.py YOUR-USERNAME/cosmic-detector` again.

**Before a demo:** open the link 2 minutes early. A free Space falls asleep after a while without visitors, and the first visit wakes it up (the status pill shows "Waking up").

## Hosting the page somewhere else (optional)
The server already sends out the page, so one Space is enough. If you later host `frontend/` on another site, add this line in `index.html` before `app.js`:
`<script>window.COSMIC_API = "https://your-username-cosmic-detector.hf.space"</script>`

## The API (for reference)
| Call | What it does |
|---|---|
| `GET /api/health` | is the server up, are the models loaded |
| `GET /api/info` | the real results from the notebook (used by the About screen) |
| `GET /api/examples?cls=Planet` | list the real test curves |
| `GET /api/example/{id}` | one real test curve, ready to plot |
| `POST /api/predict/drawing` | `{values: [...], duration_days: 30, noise_level: 0.002}` |
| `POST /api/predict/curve` | `{times: [...], values: [...], kind: "flux" or "mag"}` (CSV upload) |
| `POST /api/predict/example/{id}` | predict a real test curve |
| `GET /api/check-notebook` | proof test: same answers as the notebook |

Every prediction returns: the CNN's class and probabilities, the other 6 models' answers and how many agree, the saliency (where the CNN looked), the deciding region in days, view A and view B, and physics numbers.

## Good to know
- **The time span does not change the answer.** Step 5 always rescales a curve to 1,024 slots, so the models see only the shape. The span (6 h / 2 d / 30 d / 200 d) is used for the physics numbers (orbit in days, tE in days, spin in hours).
- **Planet dips must be short and sharp.** Real transits last hours, about 0.4% of a Kepler curve. Wide, V-shaped drawn dips look nothing like that, and the model will usually say Other.
- **Drawings get a little noise (0.2%, or 1% with the toggle).** The models learned from real telescope data, which always has noise, and Step 5 divides by the noise level. A perfectly clean drawing would be unlike anything the model has seen.
- **The CNN gives the answer;** the other 6 models are a second opinion. If fewer than 4 of 6 agree, or the CNN is less than 60% sure, the app marks the answer **unclear**.
- **Kepler's Kaggle files are centred around zero,** so for those curves the true brightness level is unknown and the app does not report a dip depth or planet size for them.

## Troubleshooting
| Problem | Fix |
|---|---|
| Status pill says **No models** | the files from `app_export.zip` are not in `backend/models/` |
| `ValueError` / `TypeError` when loading a `.keras` file | install the versions from `models/requirements.txt` exactly (they match Colab) |
| `python3.12: command not found` | install that Python version from python.org (the one in `meta.json`) |
| `pip` says no matching version | your Python is older than Colab's: install Colab's version |
| Hugging Face build fails | open the Space's **Logs** tab; usually a missing file in `backend/models/` |
