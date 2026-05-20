from __future__ import annotations

from typing import Dict, List, Tuple
import math
import re

from sentence_transformers import SentenceTransformer


class SemanticMatcher:
    def __init__(
        self,
        keywords: Dict[str, List[str]],
        model_name: str = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2",
        threshold: float = 0.40,
    ) -> None:
        self.keywords = keywords
        self.model = SentenceTransformer(model_name)
        self.threshold = threshold
        self._keyword_vectors: Dict[str, List[float]] = {}

    def _embed(self, text: str) -> List[float]:
        return self.model.encode(text, normalize_embeddings=True).tolist()

    def _cosine(self, a: List[float], b: List[float]) -> float:
        if not a or not b or len(a) != len(b):
            return 0.0
        dot = sum(x * y for x, y in zip(a, b))
        norm_a = math.sqrt(sum(x * x for x in a))
        norm_b = math.sqrt(sum(y * y for y in b))
        if norm_a == 0 or norm_b == 0:
            return 0.0
        return dot / (norm_a * norm_b)

    def _keyword_vector(self, keyword: str) -> List[float]:
        key = f"kw::{keyword}"
        if key not in self._keyword_vectors:
            self._keyword_vectors[key] = self._embed(keyword)
        return self._keyword_vectors[key]

    def semantic_match(
        self,
        text: str,
        keywords_override: Dict[str, List[str]] | None = None,
    ) -> Dict[str, Dict[str, float]]:
        # Split text into chunks (sentences/phrases) for better matching
        # Simple splitting by punctuation to avoid full-text dilution
        sentences = [s.strip() for s in text.replace('!', '.').replace('?', '.').split('.') if len(s.strip()) > 5]
        
        # If text is short, just use it as is
        if not sentences:
            sentences = [text]

        # Embed all chunks
        text_vecs = [self._embed(s) for s in sentences]

        matches: Dict[str, Dict[str, float]] = {}

        keyword_dict = keywords_override or self.keywords
        for category, keywords in keyword_dict.items():
            best_kw = ""
            best_score = 0.0
            
            for kw in keywords:
                # Cache keyword vector
                kw_vec = self._keyword_vector(kw)
                
                # Compare against all chunks of the text
                for t_vec in text_vecs:
                    score = self._cosine(t_vec, kw_vec)
                    
                    # Boost score if exact word match exists (hybrid)
                    # Use regex boundary check to avoid substring matches (e.g. harm in pharmacy)
                    if re.search(r"\b" + re.escape(kw.lower()) + r"\b", text.lower()):
                        # Only boost if it's a true word match
                        # Don't force 1.0 immediately, maybe blend it or verify intent?
                        # For now, keeping original logic but with strict boundaries
                        score = max(score, 1.0)
                        
                    if score > best_score:
                        best_score = score
                        best_kw = kw

            if best_score >= self.threshold:
                matches[category] = {"keyword": best_kw, "score": round(best_score, 3)}

        return matches
