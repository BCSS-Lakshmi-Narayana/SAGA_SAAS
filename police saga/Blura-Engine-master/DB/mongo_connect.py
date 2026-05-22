import os
from pathlib import Path
from dotenv import load_dotenv
from pymongo import MongoClient

load_dotenv(dotenv_path=Path(__file__).resolve().parent.parent / '.env.police')

_client = None

def get_db():
    global _client
    if _client is None:
        uri = os.getenv('MONGODB_URI', 'mongodb://202.53.76.102:27017')
        _client = MongoClient(uri, serverSelectionTimeoutMS=5000)
    return _client[os.getenv('DB_NAME', 'test')]

def get_news_collection():
    return get_db()['police_newsarticles']
