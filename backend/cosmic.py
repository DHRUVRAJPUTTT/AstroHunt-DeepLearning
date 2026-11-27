"""
cosmic.py – the science part of the app.

Everything here is copied from the Colab notebook, so the app prepares a light
curve in EXACTLY the same way the models saw during training:
  - make_same_format()  = notebook Step 5
  - make_features()     = notebook Step 8
  - fit_tE()            = notebook Step 24 (black-hole timescale)
  - rotation_period()   = notebook Step 25 (asteroid spin)
  - find_orbit()        = notebook Step 26 (planet orbit)
"""
import numpy as np
from scipy.signal import savgol_filter
from scipy.stats import skew, kurtosis
from scipy.optimize import curve_fit
from scipy.ndimage import median_filter
from astropy.timeseries import LombScargle, BoxLeastSquares

CLASSES = ["Other", "Planet", "Lensing", "Asteroid"]
N_BINS = 1024


# ---------------------------------------------------------------- Step 5
def make_same_format(t, v, kind):
    """Any light curve -> a (1024, 2) table: view A (whole curve) and view B (fast changes)."""
    t = np.asarray(t, float); v = np.asarray(v, float)
    ok = np.isfinite(t) & np.isfinite(v); t, v = t[ok], v[ok]
    order = np.argsort(t); t, v = t[order], v[order]

    if kind == "mag":                                   # 1. magnitude -> flux (up = brighter)
        v = 10 ** (-0.4 * (v - np.median(v))) - 1
    else:
        v = v - np.median(v)
    noise = np.median(np.abs(np.diff(v))) + 1e-9        # typical jump between raw neighbours

    edges = np.linspace(t.min(), t.max(), N_BINS + 1)   # 2. average into 1,024 time slots
    slot = np.clip(np.digitize(t, edges) - 1, 0, N_BINS - 1)
    total = np.bincount(slot, weights=v, minlength=N_BINS)
    count = np.bincount(slot, minlength=N_BINS)
    curve = np.full(N_BINS, np.nan)
    curve[count > 0] = total[count > 0] / count[count > 0]
    empty = np.isnan(curve)
    curve[empty] = np.interp(np.where(empty)[0], np.where(~empty)[0], curve[~empty])

    fast = curve - savgol_filter(curve, 51, 2)          # 3. view B = fast changes only

    A = np.clip((curve - np.median(curve)) / noise, -30, 30)   # 4. divide by the noise, cap at ±30
    B = np.clip(fast / noise, -30, 30)
    return np.stack([A, B], axis=1).astype(np.float32)


# ---------------------------------------------------------------- Step 8
FEATURE_NAMES = ["A_std", "A_min", "A_max", "A_skew", "A_kurtosis", "A_frac_above_3", "A_frac_below_-3",
                 "B_std", "B_min", "B_max", "B_skew", "B_frac_below_-3", "A_peak_width", "A_autocorr_50"]


def make_features(X):
    A, B = X[:, :, 0], X[:, :, 1]
    peak_width = (A > A.max(1, keepdims=True) / 2).mean(1)
    Ac = A - A.mean(1, keepdims=True)
    autocorr = (Ac[:, :-50] * Ac[:, 50:]).mean(1) / (Ac.var(1) + 1e-9)
    return np.column_stack([A.std(1), A.min(1), A.max(1), skew(A, axis=1), kurtosis(A, axis=1),
                            (A > 3).mean(1), (A < -3).mean(1),
                            B.std(1), B.min(1), B.max(1), skew(B, axis=1), (B < -3).mean(1),
                            peak_width, autocorr])


# ---------------------------------------------------------------- helpers
def to_relative_flux(v, kind):
    """
    Brightness relative to normal (1.0 = normal), for plots and physics.
    Returns (flux, level_known). Kepler's Kaggle files are centred around 0, so their true
    brightness level is unknown: then we return the change in noise units and level_known=False
    (a depth in % can't be measured honestly from such a file).
    """
    v = np.asarray(v, float)
    if kind == "mag":
        return 10 ** (-0.4 * (v - np.median(v))), True
    med = np.median(v)
    spread = np.percentile(v, 95) - np.percentile(v, 5)
    if med > 0 and med > 3 * spread:
        return v / med, True
    sigma = 1.4826 * np.median(np.abs(v - med)) + 1e-12
    return (v - med) / sigma, False


def drawing_to_curve(values, duration_days, noise_level=0.002, seed=0, n_points=2000):
    """
    A drawing has no telescope noise, but the models were trained on real noisy data
    (and Step 5 divides by the noise). So we resample the drawing to n_points and add
    a small, realistic amount of noise before predicting. Fixed seed -> repeatable answers.
    """
    values = np.asarray(values, float)
    t_draw = np.linspace(0, duration_days, len(values))
    t = np.linspace(0, duration_days, n_points)
    flux = np.interp(t, t_draw, values)
    rng = np.random.default_rng(seed)
    return t, flux + rng.normal(0, noise_level, n_points)


# ---------------------------------------------------------------- Step 24
def lens_model(t, t0, tE, u0, base, fs):
    u = np.sqrt(u0**2 + ((t - t0) / tE)**2)
    A = (u**2 + 2) / (u * np.sqrt(u**2 + 4))
    return base * (fs * A + 1 - fs)


def fit_tE(t, flux):
    """Paczyński fit with 12 starting guesses; returns (t0, tE, u0, base, fs) or None."""
    t = np.asarray(t, float); flux = np.asarray(flux, float)
    peak_time = t[np.argmax(median_filter(flux, 9))]
    best = None
    for tE_guess in [5, 20, 60, 150]:
        for u0_guess in [0.05, 0.3, 0.8]:
            try:
                p, _ = curve_fit(lens_model, t, flux, p0=[peak_time, tE_guess, u0_guess, 1, 1],
                                 bounds=([t.min(), 0.5, 1e-4, 0, 0.01], [t.max(), 1000, 3, 10, 1]), maxfev=5000)
                err = np.sum((flux - lens_model(t, *p))**2)
                if best is None or err < best[1]:
                    best = (p, err)
            except Exception:
                pass
    return best[0] if best else None


# ---------------------------------------------------------------- Step 25
def rotation_period_hours(t, flux):
    t = np.asarray(t, float)
    span = t.max() - t.min()
    f_max = min(48.0, 0.5 / np.median(np.diff(np.sort(t))))      # Nyquist limit (cycles per day)
    freq = np.linspace(1 / span, f_max, 4000)
    power = LombScargle(t, flux).power(freq)
    return 2 * 24 / freq[np.argmax(power)]                       # two bumps per rotation


# ---------------------------------------------------------------- Step 26
def find_orbit(t, flux):
    """Box Least Squares: returns (period_days, strength) or (None, 0)."""
    t = np.asarray(t, float); flux = np.asarray(flux, float)
    span = t.max() - t.min()
    win = min(101, (len(flux) // 2) * 2 - 1)
    y = flux - savgol_filter(flux, win, 2)
    y = np.clip(y, None, 3 * np.std(y))
    periods = np.exp(np.linspace(np.log(max(0.2, span / 40)), np.log(span / 2), 3000))
    durations = [d for d in [0.05, 0.1, 0.2, 0.4, 0.8] if d < periods.min()] or [periods.min() / 3]
    bls = BoxLeastSquares(t, y).power(periods, durations)
    k = int(np.argmax(bls.power))
    return float(bls.period[k]), float(bls.depth_snr[k])


# ---------------------------------------------------------------- physics for the answer
def physics_for(label, t, flux, level_known=True):
    """Rough physics numbers for the predicted class (shown on the Result screen)."""
    t = np.asarray(t, float); flux = np.asarray(flux, float)
    days = float(t.max() - t.min())
    smooth = median_filter(flux, max(3, len(flux) // 200))
    base = float(np.median(flux))
    out = {"class": label}
    try:
        if label == "Planet":
            if level_known:
                depth = max(0.0, (base - float(smooth.min())) / base)
                ratio = float(np.sqrt(depth))
                out.update(depth_percent=100 * depth, radius_ratio=ratio, earth_radii=ratio * 109.1)
            else:
                out.update(note="This file's brightness is centred around zero, so the dip depth in % (and the planet size) can't be measured.")
            out.update(formula="depth = (R_planet / R_star)²")
            period, strength = find_orbit(t, flux)
            if period is not None and period < days / 2 and strength > 5:
                out.update(period_days=period, period_strength=strength)
        elif label == "Lensing" and not level_known:
            out.update(note="This file's brightness level is unknown, so the lensing fit can't be done.")
        elif label == "Lensing":
            p = fit_tE(t, flux / base)
            if p is not None:
                t0, tE, u0, b, fs = p
                peak = float(smooth.max() / base)                  # measured from the data, not the fit
                out.update(tE_days=float(tE), peak_magnification=peak, black_hole_candidate=bool(tE > 100))
                if 1e-3 < u0 < 2.9:                                # only when the fit did not hit a limit
                    out.update(u0=float(u0))
                out.update(
                           formula="A(u) = (u² + 2) / (u·√(u² + 4)),  u = √(u₀² + ((t − t₀)/tE)²)")
        elif label == "Asteroid":
            rot = rotation_period_hours(t, flux)
            out.update(rotation_hours=float(rot), lightcurve_period_hours=float(rot / 2))
            if level_known:
                out.update(amplitude_percent=100 * float((np.percentile(flux, 95) - np.percentile(flux, 5)) / base))
            out.update(
                       formula="rotation period = 2 × light-curve period (two bright sides per turn)")
        else:
            out.update(note="No physics measurement for this class.")
    except Exception as e:                               # physics is a bonus: never break the answer
        out.update(note=f"Could not measure physics for this curve ({type(e).__name__}).")
    return out
