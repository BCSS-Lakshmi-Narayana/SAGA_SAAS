from __future__ import annotations

from typing import Dict, List, Tuple
from transformers import pipeline

INTENT_LABELS = [
    "Violence",
    "Protest Mobilization",
    "Communal Hatred",
    "Political Incitement",
    "Neutral",
]


class IntentClassifier:
    def __init__(
        self,
        model_name: str = "joeddav/xlm-roberta-large-xnli",
    ) -> None:
        # Multilingual zero-shot classifier (supports English, Hindi, Telugu)
        self.classifier = pipeline("zero-shot-classification", model=model_name)

    def classify(self, text: str) -> Dict[str, float | str | List[Dict[str, float]]]:
        result = self.classifier(text, INTENT_LABELS, hypothesis_template="This text expresses {}.")
        labels = result.get("labels", [])
        scores = result.get("scores", [])

        if not scores:
            return {"intent": "Neutral", "confidence": 0.0, "distribution": []}

        best_idx = scores.index(max(scores))
        return {
            "intent": labels[best_idx],
            "confidence": round(float(scores[best_idx]), 3),
            "distribution": [
                {"label": labels[i], "score": round(float(scores[i]), 3)}
                for i in range(len(labels))
            ],
        }
