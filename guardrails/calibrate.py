"""Chooses the relevance threshold from labelled examples, using cosine similarity.

For each question, the score is the highest cosine similarity between the question's embedding
and any passage embedding. Questions the passages answer should score high, and the rest low.
The threshold is the value that gives the best F1 on the labelled set.

Texts are masked with Presidio before embedding, exactly as the app does at runtime, so the
threshold reflects what the app really compares.

Usage (from the guardrails folder):
    .venv\\Scripts\\python.exe calibrate.py                 # uses calibration_set.json
    .venv\\Scripts\\python.exe calibrate.py my_set.json     # uses your own labelled set

Needs JINA_API_KEY in backend/.env. Writes calibration.json, which the API reads at startup.
"""

import json
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import truststore

truststore.inject_into_ssl()  # use the Windows certificate store (needed behind TLS-inspecting proxies)

import pii  # noqa: E402

HERE = Path(__file__).resolve().parent
ENV_FILE = HERE.parent / "backend" / ".env"
MODEL = "jina-embeddings-v3"


def read_env(name: str) -> str:
    for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
        if line.startswith(f"{name}="):
            return line.split("=", 1)[1].strip()
    raise SystemExit(f"{name} not found in {ENV_FILE}")


def embed(texts: list[str], task: str, key: str) -> np.ndarray:
    body = json.dumps({"model": MODEL, "input": texts, "task": task}).encode()
    req = urllib.request.Request(
        "https://api.jina.ai/v1/embeddings",
        data=body,
        headers={"content-type": "application/json", "authorization": f"Bearer {key}"},
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        data = json.load(resp)["data"]
    data.sort(key=lambda d: d["index"])
    vectors = np.array([d["embedding"] for d in data], dtype=np.float32)
    return vectors


def normalise(m: np.ndarray) -> np.ndarray:
    return m / np.linalg.norm(m, axis=1, keepdims=True)


def evaluate(scores: np.ndarray, labels: np.ndarray, t: float):
    pred = scores >= t
    tp = int(np.sum(pred & labels))
    fp = int(np.sum(pred & ~labels))
    fn = int(np.sum(~pred & labels))
    tn = int(np.sum(~pred & ~labels))
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    accuracy = (tp + tn) / len(labels)
    return precision, recall, f1, accuracy


def main() -> None:
    dataset_path = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE / "calibration_set.json"
    dataset = json.loads(dataset_path.read_text(encoding="utf-8"))
    passages: list[str] = dataset["passages"]
    questions = [q["question"] for q in dataset["questions"]]
    labels = np.array([q["answerable"] for q in dataset["questions"]], dtype=bool)

    key = read_env("JINA_API_KEY")

    # Natural labels, the same form the app uses for embeddings at runtime.
    masked_passages, _ = pii.anonymize_batch(passages, natural=True)
    masked_questions = [pii.anonymize_batch([q], natural=True)[0][0] for q in questions]

    P = normalise(embed(masked_passages, "retrieval.passage", key))
    Q = normalise(embed(masked_questions, "retrieval.query", key))

    cosine = Q @ P.T                     # shape (questions, passages)
    scores = cosine.max(axis=1)          # best passage per question

    # Candidate thresholds: every observed score. Pick the one with the best F1.
    candidates = np.unique(scores)
    best = None
    for t in candidates:
        p, r, f1, acc = evaluate(scores, labels, float(t))
        key_tuple = (round(f1, 6), round(acc, 6))
        if best is None or key_tuple > best[0]:
            best = (key_tuple, float(t))
    best_score = best[1]

    # Place the threshold in the gap just above the chosen score, not on it, so it is not
    # sitting on a single example.
    higher = candidates[candidates > best_score]
    threshold = float((best_score + higher.min()) / 2) if higher.size else best_score

    precision, recall, f1, acc = evaluate(scores, labels, threshold)
    pos = scores[labels]
    neg = scores[~labels]

    print(f"Dataset: {dataset_path.name}  ({len(passages)} passages, {len(questions)} questions: "
          f"{int(labels.sum())} answerable, {int((~labels).sum())} not)")
    print(f"Model: {MODEL}\n")
    print("Per question (score = best cosine to any passage):")
    for q, s, lab in sorted(zip(questions, scores, labels), key=lambda x: -x[1]):
        tag = "ANSWERABLE" if lab else "not in docs"
        print(f"  {s:6.3f}  {tag:11}  {q}")
    print()
    print(f"Answerable scores:     min {pos.min():.3f}   median {np.median(pos):.3f}   max {pos.max():.3f}")
    print(f"Not-answerable scores: min {neg.min():.3f}   median {np.median(neg):.3f}   max {neg.max():.3f}")
    print()
    print(f"Chosen threshold: {threshold:.3f}")
    print(f"  precision {precision:.2f}   recall {recall:.2f}   F1 {f1:.2f}   accuracy {acc:.2f}")

    out = {
        "threshold": round(threshold, 3),
        "model": MODEL,
        "dataset": dataset_path.name,
        "answerable": int(labels.sum()),
        "not_answerable": int((~labels).sum()),
        "precision": round(precision, 3),
        "recall": round(recall, 3),
        "f1": round(f1, 3),
        "accuracy": round(acc, 3),
        "answerable_min": round(float(pos.min()), 3),
        "not_answerable_max": round(float(neg.max()), 3),
        "calibrated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    (HERE / "calibration.json").write_text(json.dumps(out, indent=2), encoding="utf-8")
    print(f"\nWrote {HERE / 'calibration.json'}")


if __name__ == "__main__":
    main()
