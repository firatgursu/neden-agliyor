"""Grouped cross-validation of cry-reason classifiers on Donate-a-Cry features.

usage: python tools/evaluate.py feats.jsonl model_out.json

Groups = app-install uuid, so one baby's clips never sit in both train and test.
Reports balanced accuracy (chance = 0.20 for 5 classes), per-class recall and
hungry-vs-rest AUC, then exports the chosen model for the browser.
"""
import json
import sys
import warnings

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import balanced_accuracy_score, confusion_matrix, roc_auc_score, recall_score
from sklearn.model_selection import StratifiedGroupKFold
from sklearn.naive_bayes import GaussianNB
from sklearn.neighbors import KNeighborsClassifier
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

warnings.filterwarnings("ignore")

rows = [json.loads(l) for l in open(sys.argv[1])]
rows = [r for r in rows if r["ok"]]
LABELS = ["hungry", "tired", "belly_pain", "burping", "discomfort"]
BASE = [k for k in rows[0]["features"] if not k.startswith("mfcc")]
MFCC = [k for k in rows[0]["features"] if k.startswith("mfcc")]
LOG = {"unit_dur_mean", "unit_dur_max", "pause_mean", "f0_med", "f0_p10", "f0_p90", "flatness", "centroid", "rolloff"}


def matrix(keys):
    X = np.array([[r["features"][k] for k in keys] for r in rows], dtype=float)
    for j, k in enumerate(keys):
        if k in LOG:
            X[:, j] = np.log(np.maximum(X[:, j], 1e-6))
    return X


y = np.array([LABELS.index(r["label"]) for r in rows])
g = np.array([r["group"] for r in rows])
print("n =", len(y), {l: int((y == i).sum()) for i, l in enumerate(LABELS)}, "groups =", len(set(g)))


def cv(model_fn, X, repeats=10):
    bas, aucs, recs = [], [], []
    cm = np.zeros((5, 5), int)
    for seed in range(repeats):
        skf = StratifiedGroupKFold(n_splits=5, shuffle=True, random_state=seed)
        pred = np.zeros(len(y), int)
        proba = np.zeros((len(y), 5))
        for tr, te in skf.split(X, y, g):
            m = model_fn()
            m.fit(X[tr], y[tr])
            p = m.predict_proba(X[te])
            full = np.zeros((len(te), 5))
            full[:, m.classes_] = p
            proba[te] = full
            pred[te] = full.argmax(1)
        bas.append(balanced_accuracy_score(y, pred))
        aucs.append(roc_auc_score(y == 0, proba[:, 0]))
        recs.append(recall_score(y, pred, average=None, labels=range(5)))
        cm += confusion_matrix(y, pred, labels=range(5))
    return np.mean(bas), np.std(bas), np.mean(aucs), np.mean(recs, 0), cm


def balanced_nb():
    return GaussianNB(priors=np.full(5, 0.2))


candidates = {}
for name, keys in [("base", BASE), ("base+mfcc", BASE + MFCC)]:
    X = matrix(keys)
    for C in [0.003, 0.01, 0.03, 0.1, 0.3]:
        fn = lambda C=C: make_pipeline(StandardScaler(), LogisticRegression(C=C, class_weight="balanced", max_iter=5000))
        candidates[f"LR C={C} {name}"] = (fn, keys)
    candidates[f"GaussNB {name}"] = (lambda: make_pipeline(StandardScaler(), balanced_nb()), keys)
    candidates[f"kNN15 {name}"] = (lambda: make_pipeline(StandardScaler(), KNeighborsClassifier(15, weights="distance")), keys)

results = {}
for name, (fn, keys) in candidates.items():
    ba, sd, auc, rec, cm = cv(fn, matrix(keys))
    results[name] = (ba, sd, auc, rec, cm, fn, keys)
    print(f"{name:26s} balAcc {ba:.3f}±{sd:.3f}  AUC(hungry) {auc:.3f}  recall " +
          " ".join(f"{l[:5]}={r:.2f}" for l, r in zip(LABELS, rec)))

# label-shuffle baseline: same pipeline, labels permuted within the data
rng = np.random.default_rng(0)
y_true = y.copy()
perm_scores = []
best_name = max(results, key=lambda k: results[k][0])
fn, keys = results[best_name][5], results[best_name][6]
for i in range(20):
    y = rng.permutation(y_true)
    perm_scores.append(cv(fn, matrix(keys), repeats=1)[0])
y = y_true
print(f"\nbest: {best_name}  balAcc {results[best_name][0]:.3f}")
print(f"label-shuffle baseline for best model: {np.mean(perm_scores):.3f} (max {np.max(perm_scores):.3f} over 20 shuffles)")
print("confusion (rows=true, cols=pred, summed over repeats):")
print("            " + " ".join(f"{l[:6]:>7s}" for l in LABELS))
for i, l in enumerate(LABELS):
    print(f"{l:11s} " + " ".join(f"{v:7d}" for v in results[best_name][4][i]))

# The reason classifiers score at chance under grouped CV, so none is exported.
# What ships is the corpus distribution of the features the app uses:
#  - z-scores for the pain-like / fussy cry flags (pitch + share of silence,
#    the two cues the ChatterBaby study found for pain vs fussy cries)
#  - standardisation for the per-baby nearest-neighbour model.
PERSONAL = ["f0_med", "f0_p90", "f0_range_st", "voiced_frac", "unit_dur_mean", "pause_mean",
            "rhythm", "centroid", "flatness", "slope_mean", "db_std", "harm"]
def values(k):
    """Same transform the app applies: pause capped at 2 s (no log, 0 = no pause), else log for skewed keys."""
    raw = np.array([r["features"][k] for r in rows], dtype=float)
    if k == "pause_mean":
        return np.minimum(raw, 2.0)
    return np.log(np.maximum(raw, 1e-6)) if k in LOG else raw


ref = {}
for k in sorted(set(PERSONAL)):
    v = values(k)
    ref[k] = {"mean": round(float(np.mean(v)), 5), "sd": round(float(np.std(v)), 5),
              "log": k in LOG and k != "pause_mean", "cap": 2.0 if k == "pause_mean" else None}


def z(k):
    return (values(k) - ref[k]["mean"]) / ref[k]["sd"]


pitch = 0.5 * z("f0_med") + 0.5 * z("f0_p90")
pain = pitch + z("voiced_frac") - 0.5 * z("pause_mean")
fussy = -pitch - z("voiced_frac") + 0.5 * z("pause_mean")
flags = {"pain_threshold": round(float(np.percentile(pain, 93)), 3),
         "fussy_threshold": round(float(np.percentile(fussy, 85)), 3)}
print("pain flag rate by label:", {l: round(float((pain[y == i] > flags["pain_threshold"]).mean()), 3) for i, l in enumerate(LABELS)})
print("fussy flag rate by label:", {l: round(float((fussy[y == i] > flags["fussy_threshold"]).mean()), 3) for i, l in enumerate(LABELS)})
best_lr = max((k for k in results if k.startswith("LR")), key=lambda k: results[k][0])
model = {
    "source": "Donate-a-Cry corpus (cleaned, 8 kHz)",
    "personal_features": PERSONAL,
    "ref": ref,
    "flags": flags,
    "evaluation": {"n": int(len(y)), "groups": int(len(set(g))), "chance": 0.2,
                   "best_reason_model": best_lr,
                   "balanced_accuracy": round(results[best_lr][0], 3),
                   "shuffle_baseline": round(float(np.mean(perm_scores)), 3)},
}
json.dump(model, open(sys.argv[2], "w"), indent=1)
print(f"\nexported reference stats -> {sys.argv[2]}")
