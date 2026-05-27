from pymongo import UpdateOne
from DB.mongo_connect import get_news_collection

def upsert_article(doc: dict):
    col = get_news_collection()
    col.create_index('source_url', unique=True, background=True)
    col.create_index('published_date', background=True)
    col.update_one(
        {'source_url': doc['source_url']},
        {'$set': doc},
        upsert=True,
    )
