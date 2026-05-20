from typing import List, Optional, Dict, Any
from pydantic import BaseModel, Field


class CustomKeyword(BaseModel):
    category: str = Field(..., description="violence | protest | communal | political")
    keyword: str = Field(..., description="Keyword to add")


class AnalyzeRequest(BaseModel):
    text: str = Field(..., min_length=1, description="Text content to analyze")
    context_text: Optional[str] = Field(None, description="Surrounding context (thread, conversation)")
    engagement_score: Optional[float] = Field(None, ge=0.0, le=1.0, description="Engagement level (0-1)")
    custom_keywords: Optional[List[CustomKeyword]] = Field(None, description="Manual keywords by category")
