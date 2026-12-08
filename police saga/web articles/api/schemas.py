"""
Pydantic response models for the News API. Deliberately article-only, no
sentiment/political-scoring fields anywhere.
"""

from datetime import datetime
from typing import List, Optional

from pydantic import BaseModel


class ArticleOut(BaseModel):
    id: str
    title: str
    content: str
    summary: str
    source: str
    source_id: str
    source_url: str
    language: str
    country: str
    state: str
    district: str
    location: str
    published_at: datetime
    image_url: str


class ArticleListResponse(BaseModel):
    count: int
    limit: int
    offset: int
    articles: List[ArticleOut]


class SourceOut(BaseModel):
    id: str
    name: str
    region: str
    country: str
    state: str
    language: str
    type: str
    base_url: str
    active: bool


class HealthResponse(BaseModel):
    status: str


# ── Tenant-scoped models (api/routes/internal.py) ──────────────────────────
# Separate from the models above: those describe the cache-only, un-tenanted
# /news/* API for its existing external consumer (SocEye) and are untouched.
# These back the Police-Saga-facing, MongoDB-backed, per-tenant /internal/*
# API instead — same article shape, but persisted (DB/mongo_insert.py) and
# always scoped to one tenant.

class TenantArticleOut(BaseModel):
    article_id: str
    title: str
    content: str = ''
    summary: str = ''
    source: str = ''
    source_id: str = ''
    source_url: str
    language: str = ''
    country: str = ''
    state: str = ''
    district: str = ''
    location: str = ''
    published_at: Optional[datetime] = None
    image_url: str = ''


class PaginationOut(BaseModel):
    page: int
    pages: int
    total: int
    limit: int


class TenantArticleListResponse(BaseModel):
    articles: List[TenantArticleOut]
    pagination: PaginationOut
    scrape_running: bool = False
    # True when the feed was narrowed to the tenant's configured keywords,
    # so the UI can label the result rather than look mysteriously short.
    keyword_filtered: bool = False


class TenantSourceOut(BaseModel):
    source_id: str
    source: str = ''
    country: str = ''
    language: str = ''
    state: str = ''
    count: int


class TenantSourceListResponse(BaseModel):
    # Sources are registry-backed (every active source, with this tenant's
    # article count); districts are detection-backed, so they only appear
    # once articles carrying them have been persisted.
    sources: List[TenantSourceOut]
    districts: List[str] = []


class TenantHealthResponse(BaseModel):
    status: str
    articles: int
    scrape_running: bool = False


class ScrapeTriggerResponse(BaseModel):
    message: str


# ── Keyword configuration (services/keywords_service.py) ───────────────────
# Article-only, like everything above: a keyword is a literal string an admin
# typed, never a score, a sentiment or a model output.

class KeywordOut(BaseModel):
    id: str
    value: str


class KeywordLanguageOut(BaseModel):
    language: str
    language_key: str
    enabled: bool = True
    count: int
    keywords: List[KeywordOut] = []
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None


class KeywordConfigResponse(BaseModel):
    languages: List[KeywordLanguageOut] = []
    total_keywords: int = 0


class KeywordCreateRequest(BaseModel):
    language: str
    keyword: str


class KeywordCreatedResponse(BaseModel):
    id: str
    value: str
    language: str


class LanguageCreateRequest(BaseModel):
    language: str


class LanguageRemovedResponse(BaseModel):
    language: str
    removed_keywords: int
