"""
respond.py — verified evidence -> an answer an officer can check.

Two writers, one rulebook:

  TEMPLATE  deterministic sentences built from evidence facts. Always
            available; used when no model is configured, when the model is
            down, and whenever the model's draft fails the claim check.
  LLM       optional synthesis over the SAME evidence (never raw database
            access). Its draft is claim-checked sentence by sentence:
              - every [E#] it cites must exist in the evidence list
              - every number it states must appear in the evidence facts
            A sentence failing either is removed and counted. If more than a
            third of the draft fails, the whole draft is discarded for the
            template: a mostly-wrong summary is worse than a plain one.

Numbers are never produced by the model: a count in the answer is the count
the database returned.
"""

from __future__ import annotations

import re
from typing import Callable, Dict, List, Optional, Tuple

from query_understanding.models import Intent, QueryPlan, TimeKind

from .models import (AssistantResponse, Citation, Evidence, ExecutionPlan,
                     VerificationReport)

PROMPT_VERSION = "respond@v2"   # v2: semantic guards - records are not incidents
_CITE = re.compile(r"\[(E\d+)\]")
_NUM = re.compile(r"(?<![\w.])[-+]?\d+(?:[.,]\d+)?%?")
_SENT = re.compile(r"(?<=[.!?])\s+|\n+")
_ENUM = re.compile(r"(?m)^\s*\d{1,3}[.)]\s+")


def _public_ev(ev: Evidence) -> dict:
    """What leaves the service. No tenant, no internal provenance."""
    return {"id": ev.evidence_id, "type": ev.source_type, "content": ev.content[:400],
            "facts": ev.facts, "url": ev.url, "timestamp": ev.timestamp,
            "districts": ev.districts, "confidence": ev.confidence, "tool": ev.tool.value}


def _numbers(evidence: List[Evidence]) -> set:
    out: set = set()

    def walk(v):
        if isinstance(v, bool):
            return
        if isinstance(v, (int, float)):
            out.add(float(v))
            out.add(float(abs(v)))
        elif isinstance(v, dict):
            for x in v.values():
                walk(x)
        elif isinstance(v, (list, tuple)):
            for x in v:
                walk(x)
        elif isinstance(v, str):
            for m in _NUM.findall(v):
                try:
                    out.add(float(m.rstrip("%").replace(",", "")))
                except ValueError:
                    pass
    for ev in evidence:
        walk(ev.facts)
        walk(ev.content)
    return out


def check_claims(text: str, evidence: List[Evidence], question: str = "") -> Tuple[str, int]:
    """(cleaned text, sentences removed)."""
    ids = {e.evidence_id for e in evidence}
    allowed_numbers = _numbers(evidence) | {float(n.rstrip("%").replace(",", ""))
                                            for n in _NUM.findall(question or "")}
    kept, removed = [], 0
    # A numbered list's "2." is layout, not a claim; it is removed before
    # numbers are checked. Numbers INSIDE the line are still checked.
    text = _ENUM.sub("", text or "")
    for sent in _SENT.split(text.strip()):
        cites = _CITE.findall(sent)
        if any(c not in ids for c in cites):
            removed += 1
            continue
        nums = []
        for n in _NUM.findall(_CITE.sub("", sent)):
            try:
                nums.append(float(n.rstrip("%").replace(",", "")))
            except ValueError:
                pass
        if any(n not in allowed_numbers for n in nums):
            removed += 1
            continue
        kept.append(sent)
    return " ".join(kept).strip(), removed


# --------------------------------------------------------------------------- #
# template
# --------------------------------------------------------------------------- #

def _records(evidence):
    return [e for e in evidence if e.source_type in ("record", "verdict")]


def _line(e: Evidence) -> str:
    f = e.facts
    who = f"@{f['handle']}" if f.get("handle") else (f.get("kind") or "record")
    when = (f.get("published_at") or e.timestamp or "")[:10]
    bits = [who, f.get("platform"), when]
    head = " · ".join(b for b in bits if b)
    extra = f" — labelled {', '.join(f['labels'])}" if f.get("labels") else ""
    return f"{head}: {e.content[:160].strip()}{extra} [{e.evidence_id}]"


_SCOPE_WORDS = {
    TimeKind.ALL_TIME: "all time",
    TimeKind.TODAY: "today",
    TimeKind.YESTERDAY: "yesterday",
    TimeKind.THIS_WEEK: "this week",
    TimeKind.LAST_WEEK: "last week",
    TimeKind.THIS_MONTH: "this month",
    TimeKind.LAST_MONTH: "last month",
    TimeKind.THIS_YEAR: "this year",
}
_SCOPE_UNITS = {
    TimeKind.LAST_N_HOURS: "hour",
    TimeKind.LAST_N_DAYS: "day",
    TimeKind.LAST_N_WEEKS: "week",
    TimeKind.LAST_N_MONTHS: "month",
}


def _scope(plan: QueryPlan) -> Optional[str]:
    """The period an answer covers, in plain words.

    A count is read as the whole truth unless the window is stated, and the
    window is often one the question never named -- "recent" becomes seven
    days, a follow-up inherits last turn's month. Returns None when the range
    cannot be described, so nothing misleading is printed.
    """
    tr = plan.time_range
    if tr.kind in _SCOPE_WORDS:
        return _SCOPE_WORDS[tr.kind]
    if tr.kind in _SCOPE_UNITS and tr.n:
        unit = _SCOPE_UNITS[tr.kind]
        return f"the last {tr.n} {unit}" if tr.n == 1 else f"the last {tr.n} {unit}s"
    day = "%d %b %Y"
    if tr.kind is TimeKind.CUSTOM_RANGE and tr.start and tr.end:
        return f"{tr.start.strftime(day)} to {tr.end.strftime(day)}"
    if tr.kind is TimeKind.SINCE and tr.start:
        return f"since {tr.start.strftime(day)}"
    if tr.kind is TimeKind.AFTER and tr.start:
        return f"after {tr.start.strftime(day)}"
    if tr.kind is TimeKind.BEFORE and tr.end:
        return f"before {tr.end.strftime(day)}"
    return None


#: What each kind of request is called in a multi-part answer. Derived from
#: the sub-question's INTENT, never from its words: echoing "what are people
#: saying" back as a line of the answer reads as a claim the evidence does not
#: make, and the claim checker was right to strike it.
_SECTION_LABEL = {
    Intent.AGGREGATION: "Count",
    Intent.LOOKUP: "Matching records",
    Intent.FILTERED_SEARCH: "Matching activity",
    Intent.SITUATION_ANALYSIS: "What is being discussed",
    Intent.TREND_ANALYSIS: "Change over time",
    Intent.COMPARISON: "Side by side",
    Intent.CLASSIFICATION: "Classification",
    Intent.UNKNOWN_CONCEPT: "Matching activity",
}


def _heading(sub) -> str:
    """A short label for one request inside a multi-part answer."""
    if getattr(sub, "group_by", None):
        return "Distribution"
    return _SECTION_LABEL.get(getattr(sub, "intent", None), "Findings")


def _describe(plan: QueryPlan, evidence: List[Evidence], report: VerificationReport,
              scope: str, say_examined: bool = True) -> List[str]:
    """The measured sentences for ONE request's evidence.

    `say_examined` is off for a section of a multi-part answer: how many
    records were read is a fact about the ANSWER, and stating it per section
    produced a per-section number that nothing in the evidence supports.
    """
    parts: List[str] = []
    total = next((e for e in evidence if e.source_type == "aggregate" and "total" in e.facts), None)
    trend = next((e for e in evidence if e.source_type == "trend"), None)
    cmp_ = next((e for e in evidence if e.source_type == "comparison"), None)
    counts = next((e for e in evidence if e.source_type == "aggregate" and "counts" in e.facts), None)
    sit = next((e for e in evidence if e.source_type == "situation"), None)
    scope = _scope(plan)
    if report.sufficiency == "empty":
        where = f" in {scope}" if scope else " in the requested period"
        return (f"No matching records were found within your scope{where}"
                + (f" [{total.evidence_id}]." if total else "."))
    # How many records were actually read, as opposed to how many matched. A
    # population printed next to nine posts reads as though all of them were
    # examined, which is the difference between a count and an investigation.
    examined = len(_records(evidence))
    if sit:
        parts += [f"{o} [{sit.evidence_id}]" for o in sit.facts.get("observations", [])]
        matched = (total.facts.get("total") if total else None)
        if examined and say_examined:
            of_pop = (f" of {matched} matching" if isinstance(matched, int)
                      and matched > examined else "")
            parts.append(f"{examined} record(s){of_pop} were examined as evidence"
                         f"{'; the most relevant are listed below.' if examined else '.'}")
    elif total:
        suffix = f" — {scope}" if scope else ""
        n = total.facts["total"]
        parts.append(f"{n} matching record(s){suffix} [{total.evidence_id}].")
        if examined and say_examined and isinstance(n, int) and n > examined:
            parts.append(f"{examined} of them examined as evidence below.")
    for e in evidence:
        if e.source_type == "aggregate" and "rows" in e.facts and not sit:
            rows = e.facts["rows"][:5]
            if rows:
                key = "value" if "value" in rows[0] else "bucket"
                parts.append(f"By {e.facts['group_by']}: " + ", ".join(
                    f"{r[key]} ({r['count']})" for r in rows) + f" [{e.evidence_id}].")
    if trend and not sit:
        f = trend.facts
        pct = "no percentage change can be stated (none in the previous window)" \
            if f.get("change_pct") is None else f"{f['change_pct']:+}%"
        parts.append(f"{f['current']} in the last {f['days']} day(s) against {f['previous']} in "
                     f"the {f['days']} before — {f['direction']}, {pct} [{trend.evidence_id}].")
    if cmp_:
        sides = cmp_.facts["sides"]
        parts.append(" vs ".join(f"{s['label']}: {s['count']}" for s in sides)
                     + f" [{cmp_.evidence_id}].")
    if counts:
        c = counts.facts.get("counts") or {}
        if c:
            parts.append("Of " + str(counts.facts.get("checked") or 0) + " record(s) checked: "
                         + ", ".join(f"{k} {v}" for k, v in c.items())
                         + f" [{counts.evidence_id}].")
        if counts.facts.get("verified") is False:
            parts.append("The AI judge was unavailable; the records below are closest by search "
                         "and are NOT verified.")
    return parts


def template(plan: QueryPlan, evidence: List[Evidence], report: VerificationReport) -> str:
    scope = _scope(plan)
    total0 = next((e for e in evidence
                   if e.source_type == "aggregate" and "total" in e.facts), None)
    if report.sufficiency == "empty":
        where = f" in {scope}" if scope else " in the requested period"
        return (f"No matching records were found within your scope{where}"
                + (f" [{total0.evidence_id}]." if total0 else "."))

    parts: List[str] = []
    subs = list(getattr(plan, "sub_questions", None) or [])
    if plan.intent is Intent.MULTI_PART and subs:
        # Each request keeps its own section. Merging two answers into one
        # paragraph loses which figure answered which question, and the
        # officer asked two things precisely because they are two things.
        # Steps are compiled with a q<index>. prefix, so the evidence for
        # each request is identifiable without guessing.
        for sub in subs:
            own = [e for e in evidence
                   if str(getattr(e, "step_id", "") or "").startswith(f"q{sub.index}.")]
            said = _describe(plan, own, report, scope, say_examined=False) if own else []
            if said:
                parts.append(_heading(sub))
                parts += said
        if parts:
            # Stated once, for the answer as a whole.
            shown = len(_records(evidence))
            if shown:
                parts.append(f"{shown} record(s) were examined as evidence; "
                             "the most relevant are listed below.")
    if not parts:
        parts = _describe(plan, evidence, report, scope)
    recs = _records(evidence)[:10]
    if recs:
        parts.append("\n".join(f"{i + 1}. {_line(e)}" for i, e in enumerate(recs)))
    return "\n".join(parts) if parts else "The results could not be summarised."


# --------------------------------------------------------------------------- #
# the response
# --------------------------------------------------------------------------- #

# The model reads counts and labels and reaches for the dramatic reading: a
# volume of posts becomes a wave of incidents, a monitoring district becomes a
# crime scene, "murder" as a topic becomes a murder. Each line below blocks one
# of those inferences, because an officer acting on the wrong one acts on a
# situation that does not exist.
_SYNTHESIS_PROMPT = """You are the AI Assistant, writing for a police officer.

WHAT THE EVIDENCE IS — read before writing:
- A "record" is one monitored social-media post. A record count counts POSTS,
  never incidents, victims, arrests or events.
- risk_level=high is a classifier's label on the text of a post. It is not
  proof that anything happened.
- A district is the monitoring scope a post was captured under. It is NOT
  evidence that the post describes something happening in that district.
- A topic count is how many posts mention a theme. It is not a count of
  distinct incidents or situations.
- A trend is a change in the volume of posts, not a change in real events.

RULES:
1. Ground every statement in the evidence below and cite it like [E3].
2. Copy numbers exactly from the evidence. Never compute or estimate one.
3. Never call a place an issue, a problem or a risk. A place is where content
   was monitored, not the subject of the answer.
4. Do not say a serious incident is occurring unless specific evidence
   describes one. High volume, a high-risk label, a rising trend, and topics
   such as murder, women_safety or protest are NOT that evidence.
5. Keep these apart: (a) observed content activity, (b) recurring themes,
   (c) distinct situations, (d) what a specific post states.
6. If the evidence establishes only activity and themes, say exactly that.
7. Describe a distinct situation only where specific posts support it, and
   cite them. If none are identifiable, say the evidence shows recurring
   themes rather than confirmed situations. Never manufacture situations.
8. If the matching content is broad, national or off-topic, state that as a
   limitation instead of treating every record as a local incident.
9. Never invent a location, cause, victim, actor, timeline or relationship.
10. No speculation about intent or guilt.

PHRASING — prefer the precise form:
  "The monitored Hyderabad scope contains 3,087 high-risk matching records in
   the last 7 days [E1]."
  "The largest observed topic groups are murder, women's safety and land [E5]."
  "This indicates increased high-risk content activity; the record volume is
   not a count of distinct incidents [E7]."

Write 3-6 sentences. Plain, precise, no filler.

"""


def _prompt(question: str, evidence: List[Evidence]) -> str:
    # Analysis first, records second. The situation summary is appended after
    # verification so it sorts last, and a flat head-30 slice would drop the
    # aggregate, trend and situation facts in favour of thirty posts -- leaving
    # the model to describe a situation it was never shown.
    analysis = [e for e in evidence if e.source_type != "record"]
    records = [e for e in evidence if e.source_type == "record"]
    rows = []
    for e in (analysis + records)[:30]:
        rows.append(f"[{e.evidence_id}] {e.source_type}: {e.content[:300]} | facts: "
                    f"{ {k: v for k, v in e.facts.items() if k not in ('rows',)} }")
    return (_SYNTHESIS_PROMPT
            + f"QUESTION: {question}\n\nEVIDENCE:\n" + "\n".join(rows) + "\n\nANSWER:")


def build(*, request_id: str, qplan: QueryPlan, eplan: ExecutionPlan, evidence: List[Evidence],
          report: VerificationReport, degraded: bool, limitations: List[str],
          generate: Optional[Callable] = None, synthesize: bool = False) -> AssistantResponse:
    # How many records were actually read is a fact about this evidence set, so
    # it is recorded as one. Stating it without backing would make the answer
    # carry a number no evidence holds, and the claim check would be right to
    # strip it. Counted after verification, so removed records are not counted.
    examined = len(_records(evidence))
    if examined:
        for e in evidence:
            if e.source_type == "aggregate" and "total" in e.facts:
                e.facts.setdefault("examined", examined)
    text = template(qplan, evidence, report)
    generated_by, interpretation, removed = "template", None, 0
    if synthesize and generate and evidence and report.sufficiency != "empty":
        try:
            draft = generate(_prompt(qplan.raw_query, evidence), max_tokens=400, temperature=0.1)
            cleaned, removed = check_claims(draft or "", evidence, qplan.raw_query)
            total_sents = max(1, len(_SENT.split((draft or "").strip())))
            if cleaned and removed <= total_sents / 3:
                interpretation, generated_by = cleaned, "llm"
        except Exception:
            removed = 0
    status = {"empty": "empty", "partial": "partial", "insufficient": "partial"}.get(
        report.sufficiency, "answered")
    if degraded and status == "answered":
        status = "partial"
    facts = []
    for e in evidence:
        if e.source_type in ("aggregate", "trend", "comparison"):
            facts.append({"evidence_id": e.evidence_id, "type": e.source_type,
                          **{k: v for k, v in e.facts.items() if k != "rows"},
                          **({"rows": e.facts["rows"][:10]} if "rows" in e.facts else {})})
    analysis = {}
    for e in evidence:
        if e.source_type == "situation":
            analysis["situation"] = e.facts
    cited = {c for c in _CITE.findall(text + " " + (interpretation or ""))}
    citations = [Citation(evidence_id=e.evidence_id,
                          label=(e.facts.get("handle") or e.facts.get("kind") or e.source_type),
                          url=e.url) for e in evidence if e.evidence_id in cited]
    lim = list(dict.fromkeys(limitations + [i.detail for i in report.issues
                                            if i.severity == "warning"]))
    if report.evidence_removed:
        lim.append(f"{len(report.evidence_removed)} retrieved item(s) were excluded by "
                   f"verification (outside scope, filters or period, or duplicates).")
    conf = 0.9 if status == "answered" else 0.6 if status == "partial" else 0.8
    return AssistantResponse(
        request_id=request_id, status=status, answer=text, facts=facts, analysis=analysis,
        interpretation=interpretation, limitations=lim,
        evidence=[_public_ev(e) for e in evidence], citations=citations,
        confidence=conf, degraded=degraded, generated_by=generated_by,
        unsupported_claims_removed=removed)


def simple(request_id: str, status: str, answer: str, *, limitations=None,
           clarification=None) -> AssistantResponse:
    return AssistantResponse(request_id=request_id, status=status, answer=answer,
                             limitations=list(limitations or []), clarification=clarification,
                             confidence=0.0 if status in ("denied", "error") else 0.5)
