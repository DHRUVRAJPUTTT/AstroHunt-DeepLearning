"""
app.py – the Cosmic Detector web server (FastAPI).

It does two jobs:
  1. answers the API calls from the web page (/api/...)
  2. sends out the web page itself (the files in ../frontend)

Run locally:   uvicorn app:app --reload --port 8000      (from inside the backend folder)
Then open:     http://localhost:8000
"""
import json
import os
from pathlib import Path
from typing import List, Optional

import joblib
import numpy as np
import tensorflow as tf
from tensorflow import keras
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

import cosmic

HERE = Path(__file__).resolve().parent
MODELS_DIR = Path(os.environ.get("MODELS_DIR", HERE / "models"))
FRONTEND_DIR = Path(os.environ.get("FRONTEND_DIR", HERE.parent / "frontend"))

NICE_NAMES = {"logreg": "Logistic Regression", "knn": "k-Nearest Neighbours", "forest": "Random Forest",
              "boost": "Gradient Boosting", "mlp": "Neural Network (MLP)", "lstm": "CNN-LSTM", "cnn": "1D CNN"}

# ------------------------------------------------------------------ load everything once, at start-up
M = {}            # model key -> model
EXAMPLES = []     # real test curves exported from the notebook
META = {}         # real results exported from the notebook
LOAD_ERROR = None
try:
    M["cnn"] = keras.models.load_model(MODELS_DIR / "cnn_model.keras")
    M["mlp"] = keras.models.load_model(MODELS_DIR / "mlp_model.keras")
    M["lstm"] = keras.models.load_model(MODELS_DIR / "lstm_model.keras")
    classic = joblib.load(MODELS_DIR / "classic_models.joblib")
    M.update({k: classic[k] for k in ["logreg", "knn", "forest", "boost"]})
    SCALER = classic["scaler"]
    EXAMPLES = json.load(open(MODELS_DIR / "examples.json"))
    META = json.load(open(MODELS_DIR / "meta.json"))
except Exception as e:                       # the page still opens and explains what is missing
    LOAD_ERROR = f"{type(e).__name__}: {e}"


# ------------------------------------------------------------------ the core: one curve -> all answers
def run_models(X):
    """X: (1024, 2) -> dict of model key -> 4 probabilities."""
    Xb = X[None]
    F = cosmic.make_features(Xb)
    Fs = SCALER.transform(F)
    return {
        "cnn": M["cnn"].predict(Xb, verbose=0)[0],
        "lstm": M["lstm"].predict(Xb, verbose=0)[0],
        "mlp": M["mlp"].predict(Xb, verbose=0)[0],
        "logreg": M["logreg"].predict_proba(Fs)[0],       # LogReg and kNN use the scaled features
        "knn": M["knn"].predict_proba(Fs)[0],
        "forest": M["forest"].predict_proba(F)[0],        # the tree models use the raw features
        "boost": M["boost"].predict_proba(F)[0],
    }


def saliency(X, k):
    """Notebook Step 23: how much each time slot changes the CNN's score for class k."""
    x = tf.convert_to_tensor(X[None])
    with tf.GradientTape() as tape:
        tape.watch(x)
        out = M["cnn"](x, training=False)[0, k]
    imp = np.abs(tape.gradient(out, x).numpy()[0]).sum(1)
    imp = np.convolve(imp, np.ones(9) / 9, "same")
    return imp / (imp.max() + 1e-12)


def deciding_region(imp):
    """The connected stretch of time slots around the most important slot."""
    peak = int(np.argmax(imp)); a = b = peak
    while a > 0 and imp[a - 1] > 0.4: a -= 1
    while b < len(imp) - 1 and imp[b + 1] > 0.4: b += 1
    return a, b


def physics(label, t_rel, flux, level_known, physics_curve):
    """Physics on the curve itself, or (for OGLE lensing examples) on the full multi-year curve, like Step 24."""
    if physics_curve is not None:
        tf_, vf_, kind_ = physics_curve
        tf_ = np.asarray(tf_, float); ff_, known_ = cosmic.to_relative_flux(vf_, kind_)
        return cosmic.physics_for(label, tf_ - tf_.min(), ff_, known_)
    return cosmic.physics_for(label, t_rel, flux, level_known)


def thin(t, f, n=1200):
    """Send at most n points to the browser, keeping the lowest and highest point of each chunk
    so that narrow dips (planets!) are never thrown away."""
    t = np.asarray(t, float); f = np.asarray(f, float)
    if len(t) <= n:
        return t, f
    keep = []
    for chunk in np.array_split(np.arange(len(t)), n // 2):
        a, b = chunk[np.argmin(f[chunk])], chunk[np.argmax(f[chunk])]
        keep += sorted([a, b])
    keep = np.array(keep)
    return t[keep], f[keep]


def analyse(t, v, kind, extra=None, physics_curve=None):
    t = np.asarray(t, float); v = np.asarray(v, float)
    if len(t) < 40:
        raise HTTPException(400, "Too few points: a light curve needs at least 40 measurements.")
    if np.ptp(t) <= 0:
        raise HTTPException(400, "All times are the same: the curve needs a time span.")
    X = cosmic.make_same_format(t, v, kind)
    probs = run_models(X)
    main = probs["cnn"]; k = int(np.argmax(main)); label = cosmic.CLASSES[k]

    others = {NICE_NAMES[m]: cosmic.CLASSES[int(np.argmax(p))] for m, p in probs.items() if m != "cnn"}
    agree = sum(lbl == label for lbl in others.values())

    imp = saliency(X, k)
    a, b = deciding_region(imp)
    t_rel = t - t.min(); span = float(t_rel.max())
    flux, level_known = cosmic.to_relative_flux(v, kind)
    tp, fp = thin(t_rel, flux)

    answer = {
        "label": label,
        "confidence": float(main[k]),
        "probs": {c: float(p) for c, p in zip(cosmic.CLASSES, main)},
        "second_opinion": {"models": others, "agree": agree, "total": len(others),
                           "unclear": bool(agree < 4 or main[k] < 0.6)},
        "all_probs": {NICE_NAMES[m]: [float(x) for x in p] for m, p in probs.items()},
        "saliency": [round(float(x), 3) for x in imp[::4]],          # 256 values, enough to draw
        "region_days": [a / cosmic.N_BINS * span, (b + 1) / cosmic.N_BINS * span],
        "curve": {"t": [round(float(x), 5) for x in tp], "flux": [round(float(x), 6) for x in fp]},
        "views": {"A": [round(float(x), 3) for x in X[::4, 0]], "B": [round(float(x), 3) for x in X[::4, 1]]},
        "span_days": span,
        "level_known": level_known,
        "physics": physics(label, t_rel, flux, level_known, physics_curve),
    }
    if extra:
        answer.update(extra)
    return answer


# ------------------------------------------------------------------ the API
app = FastAPI(title="Cosmic Detector API")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


def need_models():
    if LOAD_ERROR:
        raise HTTPException(503, f"The trained models are not loaded. Put the files from app_export.zip "
                                 f"into backend/models/. Details: {LOAD_ERROR}")


class DrawRequest(BaseModel):
    values: List[float] = Field(..., description="relative brightness, left to right (1.0 = normal)")
    duration_days: float = Field(30, gt=0, le=2000)
    noise_level: float = Field(0.002, ge=0.0005, le=0.05)


class CurveRequest(BaseModel):
    times: List[float]
    values: List[float]
    kind: str = Field("flux", pattern="^(flux|mag)$")


@app.get("/api/health")
def health():
    return {"ok": LOAD_ERROR is None, "models": sorted(M), "examples": len(EXAMPLES), "error": LOAD_ERROR}


@app.get("/api/info")
def info():
    need_models()
    return META


@app.get("/api/examples")
def list_examples(cls: Optional[str] = None):
    need_models()
    return [{"id": e["id"], "label": e["label"], "source": e["source"], "obj": e["obj"], "points": len(e["t"])}
            for e in EXAMPLES if cls is None or e["label"] == cls]


@app.get("/api/example/{ex_id}")
def get_example(ex_id: int):
    need_models()
    if not 0 <= ex_id < len(EXAMPLES):
        raise HTTPException(404, "No example with that number.")
    e = EXAMPLES[ex_id]
    t = np.asarray(e["t"]); t = t - t.min()
    flux, level_known = cosmic.to_relative_flux(e["v"], e["kind"])
    tp, fp = thin(t, flux)
    return {"id": e["id"], "label": e["label"], "source": e["source"], "obj": e["obj"], "span_days": float(t.max()),
            "level_known": level_known,
            "t": [round(float(x), 5) for x in tp], "flux": [round(float(x), 6) for x in fp]}


@app.post("/api/predict/drawing")
def predict_drawing(req: DrawRequest):
    need_models()
    if len(req.values) < 20:
        raise HTTPException(400, "Draw across at least half the box.")
    t, flux = cosmic.drawing_to_curve(req.values, req.duration_days, req.noise_level)
    return analyse(t, flux, "flux", {"input": "drawing", "noise_added": req.noise_level})


@app.post("/api/predict/curve")
def predict_curve(req: CurveRequest):
    need_models()
    if len(req.times) != len(req.values):
        raise HTTPException(400, "Times and values must have the same length.")
    return analyse(req.times, req.values, req.kind, {"input": "upload"})


@app.post("/api/predict/example/{ex_id}")
def predict_example(ex_id: int):
    need_models()
    if not 0 <= ex_id < len(EXAMPLES):
        raise HTTPException(404, "No example with that number.")
    e = EXAMPLES[ex_id]
    full = (e["t_full"], e["v_full"], e["kind"]) if e.get("t_full") else None
    return analyse(e["t"], e["v"], e["kind"], {"input": "real example", "true_label": e["label"], "source": e["source"],
                                               "obj": e["obj"], "tE_published": e.get("tE_published")}, physics_curve=full)


@app.get("/api/check-notebook")
def check_notebook():
    """Proof test 1: the app must give the same answers as the notebook on real test curves."""
    need_models()
    rows, worst = [], 0.0
    for e in EXAMPLES:
        X = cosmic.make_same_format(e["t"], e["v"], e["kind"])
        probs = run_models(X)
        for m, p in probs.items():
            nb = np.asarray(e["notebook_proba"][m])
            worst = max(worst, float(np.abs(nb - p).max()))
            rows.append(int(np.argmax(nb)) == int(np.argmax(p)))
    return {"curves": len(EXAMPLES), "answers_compared": len(rows), "same_answer": int(sum(rows)),
            "largest_probability_difference": worst, "passed": all(rows) and worst < 1e-3}


# the web page itself (must come last, so /api/... is matched first)
if FRONTEND_DIR.exists():
    app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")
