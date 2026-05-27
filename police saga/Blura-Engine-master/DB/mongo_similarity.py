from datetime import datetime, timedelta, timezone
from DB.mongo_connect import get_news_collection

_model = None

def _get_model():
    global _model
    if _model is None:
        from sentence_transformers import SentenceTransformer
        _model = SentenceTransformer('all-mpnet-base-v2')
    return _model

def check_duplicate(title: str, hours: int = 24, threshold: float = 0.78) -> bool:
    if not title:
        return False
    try:
        col = get_news_collection()
        cutoff = datetime.now(timezone.utc) - timedelta(hours=hours)
        recent = list(col.find(
            {'scraped_at': {'$gte': cutoff}},
            {'title': 1, 'title_english': 1}
        ).limit(200))
        if not recent:
            return False
        import numpy as np
        model = _get_model()
        titles = [r.get('title_english') or r.get('title', '') for r in recent]
        emb_new = model.encode([title], normalize_embeddings=True)
        emb_old = model.encode(titles, normalize_embeddings=True)
        sims = np.dot(emb_old, emb_new.T).flatten()
        return bool(sims.max() >= threshold)
    except Exception as e:
        print(f'[WARN] Similarity check failed: {e}')
        return False
