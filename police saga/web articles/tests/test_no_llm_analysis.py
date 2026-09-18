"""
Web Articles is SCRAPE + NORMALIZE + STORE + RETRIEVE. It is not an analysis
pipeline: no sentiment scoring, no LLM classification, no summarization, no
call into Police Saga's AnalysisService.

These are guard tests, not behaviour tests — nothing here is expected to fail
today. They exist so that if someone later wires an LLM into the ingestion
path, the suite says so immediately instead of the dependency arriving
silently along with an Ollama URL that the service then can't start without.

The source scan works on the parsed AST rather than raw text on purpose:
api/schemas.py's own docstring says it holds no sentiment fields, and a
substring search would flag that sentence as a violation. Imports and
identifiers are what matter; prose about not doing something is not doing it.
"""

import ast
import os
import sys
from pathlib import Path

import pytest

PACKAGE_ROOT = Path(__file__).resolve().parent.parent

# Directories that make up the running service. tests/ is excluded — this file
# necessarily names every one of these.
SOURCE_DIRS = ('api', 'services', 'scraper', 'processing', 'DB')
TOP_LEVEL_FILES = ('main.py', 'background_worker.py')

# Import roots that can only mean "an LLM or an ML sentiment model is involved".
FORBIDDEN_IMPORT_ROOTS = {
    'openai', 'anthropic', 'ollama', 'cohere', 'mistralai', 'vllm',
    'llama_cpp', 'langchain', 'langchain_openai', 'langchain_community',
    'transformers', 'sentence_transformers', 'huggingface_hub', 'torch',
    'vertexai', 'google', 'genai', 'textblob', 'vaderSentiment', 'nltk',
    'flair', 'spacy',
}

# Names that would mean an analysis service is being invoked, whatever the
# transport underneath it.
FORBIDDEN_IDENTIFIERS = {
    'AnalysisService', 'analysis_service', 'analyze_sentiment',
    'sentiment_analysis', 'get_sentiment', 'score_sentiment',
    'classify_article', 'classify_with_llm', 'summarize_with_llm',
    'ChatCompletion', 'chat_completion', 'llm_client', 'call_llm',
}

# Endpoints/ports that give an LLM call away even when it is made with plain
# `requests` and so has no telltale import at all.
FORBIDDEN_LITERALS = (
    'api.openai.com', 'api.anthropic.com', 'generativelanguage.googleapis.com',
    '/api/generate', '/v1/chat/completions', ':11434', 'localhost:11434',
)


def source_files():
    files = [PACKAGE_ROOT / name for name in TOP_LEVEL_FILES]
    for directory in SOURCE_DIRS:
        files.extend(sorted((PACKAGE_ROOT / directory).rglob('*.py')))
    return [f for f in files if f.exists() and '__pycache__' not in f.parts]


def parsed_sources():
    for path in source_files():
        yield path, ast.parse(path.read_text(encoding='utf-8'), filename=str(path))


def test_the_scan_actually_finds_the_service_source():
    """A scan that silently matched nothing would pass every test below."""
    names = {f.name for f in source_files()}
    assert {'news_service.py', 'persistence.py', 'internal.py', 'mongo_connect.py'} <= names


# ── No LLM anywhere in the service ───────────────────────────────────────────

def test_no_llm_or_ml_sentiment_imports():
    offenders = []
    for path, tree in parsed_sources():
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                roots = [alias.name.split('.')[0] for alias in node.names]
            elif isinstance(node, ast.ImportFrom):
                roots = [(node.module or '').split('.')[0]]
            else:
                continue
            for root in roots:
                if root in FORBIDDEN_IMPORT_ROOTS:
                    offenders.append(f'{path.relative_to(PACKAGE_ROOT)}:{node.lineno} imports {root}')
    assert not offenders, 'LLM/ML imports in the Web Articles service: ' + '; '.join(offenders)


def test_no_analysis_service_or_sentiment_identifiers():
    offenders = []
    for path, tree in parsed_sources():
        for node in ast.walk(tree):
            name = None
            if isinstance(node, ast.Name):
                name = node.id
            elif isinstance(node, ast.Attribute):
                name = node.attr
            elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                name = node.name
            if name in FORBIDDEN_IDENTIFIERS:
                offenders.append(f'{path.relative_to(PACKAGE_ROOT)}:{node.lineno} references {name}')
    assert not offenders, 'analysis/sentiment references: ' + '; '.join(offenders)


def test_no_llm_endpoints_in_string_literals():
    """Catches an LLM call made with plain `requests`, which leaves no import
    behind to find."""
    offenders = []
    for path, tree in parsed_sources():
        for node in ast.walk(tree):
            if not isinstance(node, ast.Constant) or not isinstance(node.value, str):
                continue
            for literal in FORBIDDEN_LITERALS:
                if literal in node.value:
                    offenders.append(f'{path.relative_to(PACKAGE_ROOT)}:{node.lineno} contains {literal}')
    assert not offenders, 'LLM endpoints referenced: ' + '; '.join(offenders)


def test_requirements_declare_no_llm_dependency():
    requirements = (PACKAGE_ROOT / 'requirements.txt').read_text(encoding='utf-8').lower()
    for package in ('openai', 'anthropic', 'ollama', 'langchain', 'transformers',
                    'torch', 'cohere', 'mistralai', 'vllm', 'textblob',
                    'vadersentiment', 'nltk'):
        assert package not in requirements, f'{package} is declared in requirements.txt'


def test_env_example_asks_for_no_llm_configuration():
    example = (PACKAGE_ROOT / '.env.web_articles.example').read_text(encoding='utf-8')
    for key in ('OLLAMA_URL', 'OLLAMA_HOST', 'OLLAMA_MODEL', 'OPENAI_API_KEY',
                'GEMINI_API_KEY', 'ANTHROPIC_API_KEY', 'LLM_MODEL', 'LLM_URL'):
        assert key not in example, f'{key} is documented as Web Articles configuration'


# ── The scrape itself performs no analysis ───────────────────────────────────

def test_a_scrape_imports_no_llm_module(monkeypatch):
    """End to end over the real _run_tenant_scrape(), with only the network
    and MongoDB stubbed out: whatever it pulls in, none of it is an LLM."""
    from api.routes import internal
    from services import cache, news_service, persistence
    from DB import mongo_connect, mongo_insert

    monkeypatch.setattr(news_service, 'refresh_all_sources', lambda: 1)
    monkeypatch.setattr(mongo_insert, 'ensure_indexes', lambda tenant_id=None: None)
    monkeypatch.setattr(persistence, 'upsert_article', lambda doc, tenant_id=None: None)
    monkeypatch.setattr(mongo_connect, 'describe_target', lambda tenant_id=None: {
        'tenant_id': tenant_id, 'slug': 'slug', 'db_mode': 'per-tenant',
        'db_name': 'police_tenant_slug', 'collection': mongo_connect.ARTICLES_COLLECTION,
    })
    monkeypatch.setattr(cache, 'all_cached_articles', lambda: [
        {'id': 'a', 'title': 'T', 'content': 'C', 'source_id': 's'},
    ])

    before = set(sys.modules)
    internal._run_tenant_scrape('tenant-a')
    newly_imported = {name.split('.')[0] for name in set(sys.modules) - before}

    assert not (newly_imported & FORBIDDEN_IMPORT_ROOTS), (
        f'the scrape imported {newly_imported & FORBIDDEN_IMPORT_ROOTS}'
    )


def test_a_scrape_runs_with_every_llm_env_var_unset(monkeypatch):
    """Web Articles must not acquire an LLM configuration dependency: a
    missing OLLAMA_URL or API key is not its problem and must not stop it."""
    from api.routes import internal
    from services import cache, news_service, persistence
    from DB import mongo_connect, mongo_insert

    for key in ('OLLAMA_URL', 'OLLAMA_HOST', 'OLLAMA_MODEL', 'OPENAI_API_KEY',
                'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'LLM_MODEL', 'LLM_URL'):
        monkeypatch.delenv(key, raising=False)

    persisted = []
    monkeypatch.setattr(news_service, 'refresh_all_sources', lambda: 1)
    monkeypatch.setattr(mongo_insert, 'ensure_indexes', lambda tenant_id=None: None)
    monkeypatch.setattr(persistence, 'upsert_article',
                        lambda doc, tenant_id=None: persisted.append(doc))
    monkeypatch.setattr(mongo_connect, 'describe_target', lambda tenant_id=None: {
        'tenant_id': tenant_id, 'slug': 'slug', 'db_mode': 'shared',
        'db_name': 'saga-super-admin', 'collection': mongo_connect.ARTICLES_COLLECTION,
    })
    monkeypatch.setattr(cache, 'all_cached_articles', lambda: [
        {'id': 'a', 'title': 'T', 'content': 'C', 'source_id': 's'},
    ])

    internal._run_tenant_scrape('tenant-a')  # must not raise

    assert len(persisted) == 1, 'persistence still ran with no LLM configuration present'


def test_normalized_articles_carry_no_analysis_fields(fixture_registry, monkeypatch):
    from services import news_service

    monkeypatch.setattr(
        news_service, 'fetch_article_page',
        lambda url: {'title': 'T', 'description': 'D', 'content': 'Body.',
                     'image': '', 'published': None, 'is_listing': False},
    )
    source = fixture_registry.get_source('test_telangana_telugu')
    article = news_service._normalize_article(
        {'url': 'https://example-telangana.test/a', 'title': 'T'}, source,
    )

    for field in ('sentiment', 'sentiment_score', 'political_sentiment', 'bias',
                  'llm_score', 'classification', 'topics', 'ai_summary', 'analysis'):
        assert field not in article, f'{field} is produced by the normalizer'


@pytest.mark.parametrize('model_name', ['ArticleOut', 'TenantArticleOut'])
def test_article_response_models_expose_no_analysis_fields(model_name):
    from api import schemas

    fields = set(getattr(schemas, model_name).model_fields)
    for field in ('sentiment', 'sentiment_score', 'political_sentiment', 'bias',
                  'llm_score', 'classification', 'topics', 'ai_summary', 'analysis'):
        assert field not in fields, f'{model_name} exposes {field}'


def test_persistence_writes_the_scraped_document_unanalysed(monkeypatch):
    """Whatever reaches Mongo is what the scraper produced — nothing is
    enriched on the way through."""
    from services import persistence

    written = []
    monkeypatch.setattr(persistence, 'upsert_article',
                        lambda doc, tenant_id=None: written.append(doc))

    article = {'id': 'a', 'title': 'T', 'content': 'C', 'source_id': 's'}
    persistence.persist_articles([article], tenant_id='tenant-a')

    assert written == [article]


def test_no_llm_module_is_resident_after_importing_the_service():
    """Importing the app must not drag an LLM runtime into the process."""
    import api.main  # noqa: F401  (the import IS the assertion's subject)

    resident = {name.split('.')[0] for name in sys.modules}
    unexpected = resident & {'openai', 'anthropic', 'ollama', 'transformers',
                             'torch', 'langchain', 'vllm', 'cohere', 'mistralai'}
    assert not unexpected, f'LLM runtime loaded by the service: {unexpected}'


def test_no_ollama_configuration_is_read_from_the_environment(monkeypatch):
    """Belt and braces: even with Ollama configured in the environment, the
    service has no code that would look at it."""
    monkeypatch.setenv('OLLAMA_URL', 'http://localhost:11434')
    monkeypatch.setenv('OLLAMA_MODEL', 'llama3')

    read_keys = []
    real_getenv = os.getenv

    def spying_getenv(key, default=None):
        read_keys.append(key)
        return real_getenv(key, default)

    monkeypatch.setattr(os, 'getenv', spying_getenv)

    from services import persistence
    monkeypatch.setattr(persistence, 'upsert_article', lambda doc, tenant_id=None: None)
    persistence.persist_articles([{'id': 'a'}], tenant_id='tenant-a')

    assert not [k for k in read_keys if 'OLLAMA' in k or 'LLM' in k]
