import os
from pymongo import MongoClient
from dotenv import load_dotenv

load_dotenv(dotenv_path=os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '.env.political'))

MONGODB_URI = os.getenv('MONGODB_URI', 'mongodb://localhost:27017')
DB_NAME     = os.getenv('DB_NAME', 'test')
# Per-tenant mode: articles and keywords live in the tenant's DB (DB_NAME, e.g.
# state_tenant_jsp) while the `tenants` registry lives in the backend's DB_NAME.
# Unset = one shared DB for both (the old layout).
REGISTRY_DB_NAME = os.getenv('REGISTRY_DB_NAME', '') or DB_NAME

_client = None

def get_db():
    global _client
    if _client is None:
        _client = MongoClient(MONGODB_URI, serverSelectionTimeoutMS=5000)
    return _client[DB_NAME]

def get_registry_db():
    get_db()
    return _client[REGISTRY_DB_NAME]

def get_news_collection():
    return get_db()['newsarticles']
