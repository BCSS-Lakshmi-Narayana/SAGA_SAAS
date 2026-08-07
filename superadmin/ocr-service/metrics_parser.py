"""
Turn OCR text boxes from a social-profile / post screenshot into structured data.

Handles the THREE different profile layouts seen on mobile:
  • Instagram — stats stacked in COLUMNS: the number on one line, the label
    ("posts"/"followers"/"following") on the line below. Parsed by box geometry.
  • Facebook / X — stats written INLINE, number BEFORE the label on one line, e.g.
    "1.6K followers · 14 following · 51 posts" (FB) or "1 Following" / "1 Follower"
    (X, note the singular). Parsed by a number→label adjacency regex.
Post screenshots (likes/comments/views/reach/shares) are parsed the same way they
always were.

Number normalisation handles Western + Indian shorthand:
  1.2K -> 1200, 3.4M -> 3_400_000, 1.5L / 1.5 lakh -> 150_000, 2Cr -> 20_000_000,
  "1,23,456" / "1,234" -> plain ints, trailing "+" ("10K+") tolerated.
"""
import re

UNIT = {
    "k": 1e3, "m": 1e6, "b": 1e9,
    "l": 1e5, "lakh": 1e5, "lac": 1e5,
    "cr": 1e7, "crore": 1e7,
}

# POST-engagement metrics only. followers/following/posts are PROFILE stats handled
# separately (inline for FB/X, geometry for IG) so the inline "first number" never
# gets mis-attached to the wrong label.
LABELS = {
    "likes": ["likes"],
    "comments": ["comments", "replies"],
    "views": ["views", "plays"],
    "reach": ["reach", "impressions"],
    "shares": ["shares", "reposts", "retweets", "sends"],
}

PLATFORMS = [
    ("instagram", "Instagram"), ("instagr.am", "Instagram"),
    ("youtube", "YouTube"), ("youtu.be", "YouTube"),
    ("twitter", "Twitter"), ("x.com", "Twitter"),
    ("facebook", "Facebook"), ("fb.com", "Facebook"),
    ("linkedin", "LinkedIn"), ("tiktok", "TikTok"),
]

# Profile-stat keywords (plural AND singular — X shows "1 Follower" / "1 Following").
PROFILE_STAT_KW = {
    "posts": ["posts", "post"],
    "followers": ["followers", "follower", "subscribers", "subscriber", "fans"],
    "following": ["following"],
}

_WORD_RE = re.compile(r"[a-z]+")

# ── number parsing ────────────────────────────────────────────────────────────
# Unit is optional and must NOT run into a following letter (so the "l" in "likes"
# isn't read as lakh). Longest units first so "crore"/"lakh" beat "cr"/"l".
_UNIT_RE = r"(?:(crore|cr|lakh|lac|l|k|m|b)(?![a-z\d]))?"
_NUM_ONLY = re.compile(r"^\s*([\d][\d,\.]*)\s*" + _UNIT_RE + r"\+?\s*$", re.I)
_NUM_IN_TEXT = re.compile(r"([\d][\d,\.]*)\s*" + _UNIT_RE + r"\+?", re.I)


def _to_number(num_str, unit):
    cleaned = num_str.replace(",", "")
    try:
        val = float(cleaned)
    except ValueError:
        return None
    if unit:
        val *= UNIT.get(unit.lower(), 1)
    return int(round(val))


def to_number(token):
    """Whole token is a number ('12.3K', '1,234', '2Cr'). Returns int or None."""
    m = _NUM_ONLY.match(token or "")
    if not m:
        return None
    return _to_number(m.group(1), m.group(2))


def number_in_text(text):
    """First number embedded in mixed text ('1,234 likes' -> 1234)."""
    m = _NUM_IN_TEXT.search(text or "")
    if not m or not re.search(r"\d", m.group(1)):
        return None
    return _to_number(m.group(1), m.group(2))


def _label_match(text_low, keywords):
    """True if any keyword appears as a WHOLE WORD in the text."""
    words = set(_WORD_RE.findall(text_low))
    return any(k in words for k in keywords)


# ── inline profile stats (Facebook / X) ───────────────────────────────────────
# "<number><unit?> <stat-word>" on one line: "1.6K followers", "14 following",
# "51 posts", "1 Follower". Singular + plural. Number ALWAYS precedes the label.
_INLINE_STAT = re.compile(
    r"(\d[\d,\.]*)\s*(crore|cr|lakh|lac|[lkmb])?\s*"
    r"(followers?|subscribers?|fans|following|posts?)\b",
    re.I,
)


def _stat_key(label_low):
    if label_low.startswith("follower") or label_low.startswith("subscriber") or label_low == "fans":
        return "followers"
    if label_low == "following":
        return "following"
    if label_low.startswith("post"):
        return "posts"
    return None


def extract_inline_stats(boxes, metrics):
    """FB/X inline stats. Each number is bound to the label it sits next to, so
    '1.6K followers · 14 following · 51 posts' yields the three distinct values."""
    for b in boxes:
        for num, unit, label in _INLINE_STAT.findall(b.get("text") or ""):
            val = _to_number(num, unit)
            if val is None:
                continue
            key = _stat_key(label.lower())
            if key and key not in metrics:
                metrics[key] = val


# ── Instagram column stats (geometry) ─────────────────────────────────────────
def assign_profile_trio(boxes, metrics):
    """Column-accurate posts/followers/following for Instagram, where the number sits
    ABOVE its label. Each label takes the number in ITS OWN column (unique), so a
    missed digit leaves that stat blank instead of stealing another column's number.
    Only fills stats not already set by the inline (FB/X) pass."""
    stats = ("posts", "followers", "following")
    label_box = {}
    for b in boxes:
        t = (b.get("text") or "").strip()
        # An IG stat label is a SHORT, digit-free word ("followers"); this skips the
        # long FB/X inline line, which contains digits.
        if any(ch.isdigit() for ch in t) or len(t) > 14:
            continue
        words = set(_WORD_RE.findall(t.lower()))
        for s in stats:
            if s not in label_box and any(kw in words for kw in PROFILE_STAT_KW[s]):
                label_box[s] = b
    if not label_box:
        return

    numbers = [(to_number(b["text"]), b) for b in boxes]
    numbers = [(n, b) for (n, b) in numbers if n is not None]

    for s, lb in label_box.items():
        if s in metrics:                       # inline already captured it — keep that
            continue
        best, best_key = None, None
        for n, nb in numbers:
            if nb["cy"] > lb["cy"]:            # the count sits ABOVE its label
                continue
            owner = min(label_box, key=lambda k: abs(label_box[k]["cx"] - nb["cx"]))
            if owner != s:                     # this number belongs to another column
                continue
            key = (abs(nb["cx"] - lb["cx"]), lb["cy"] - nb["cy"])
            if best_key is None or key < best_key:
                best_key, best = key, n
        if best is not None:
            metrics[s] = best


# ── username ──────────────────────────────────────────────────────────────────
_NON_HANDLE = {
    "posts", "followers", "following", "post", "follow", "message", "edit", "profile",
    "share", "contact", "email", "call", "subscribe", "subscribers", "home", "search",
    "reels", "threads", "story", "highlights", "discover", "people", "see", "all",
    "add", "banners", "new", "today", "todays", "vibe", "roundup", "not", "committed",
    "commited", "with", "any", "verified", "get", "setup", "dashboard", "create",
}
_HANDLE_TOKEN = re.compile(r"[a-zA-Z][a-zA-Z0-9._]{2,29}")
_AT_HANDLE = re.compile(r"@([A-Za-z0-9._]{2,30})")


def extract_username(boxes):
    """@handle wins (X/Twitter/Threads). Otherwise the IG-style handle (underscore/dot)
    nearest the top of the header."""
    if not boxes:
        return ""

    # 1) Explicit "@handle" — unambiguous.
    at_c = []
    for b in boxes:
        for m in _AT_HANDLE.finditer(b.get("text") or ""):
            h = m.group(1).strip(".")
            if h and h.lower() not in _NON_HANDLE and any(c.isalpha() for c in h):
                at_c.append((b.get("cy", 1e9), h))
    if at_c:
        at_c.sort()
        return at_c[0][1]

    # 2) Fallback: IG shows the handle without an "@", only in the header band. A plain
    #    Capitalised word ("Bhaskar") is a display-name, NOT a handle — reject it, so a
    #    handle-less profile (Facebook) returns "" instead of stealing a name word.
    cys = [b.get("cy", 0) for b in boxes]
    top_cut = min(cys) + 0.30 * ((max(cys) - min(cys)) or 1)
    candidates = []
    for b in boxes:
        if b.get("cy", 1e9) > top_cut:
            continue
        for tok in _HANDLE_TOKEN.findall(b.get("text") or ""):
            handle = tok.strip(".")
            # A padlock icon before a handle often OCRs as a stray leading capital
            # ("Osrinu_as_sin"); IG handles are lowercase, so drop it.
            if len(handle) > 1 and handle[0].isupper() and handle[1].islower() and ("_" in handle or "." in handle):
                handle = handle[1:]
            low = handle.lower()
            if not handle or low in _NON_HANDLE or not any(c.isalpha() for c in handle):
                continue
            has_sep = ("_" in handle) or ("." in handle)
            has_digit = any(c.isdigit() for c in handle)
            is_proper_name = handle[0].isupper() and handle[1:].islower() and not has_sep and not has_digit
            if is_proper_name:                    # "Bhaskar" / "Tirupati" — a name, not a handle
                continue
            candidates.append((0 if has_sep else 1, b.get("cy", 1e9), handle))
    if not candidates:
        return ""
    candidates.sort()
    return candidates[0][2]


# ── display name + bio ────────────────────────────────────────────────────────
_BUTTON_WORDS = {
    "edit", "share", "message", "contact", "follow", "following", "promotions",
    "insights", "email", "call", "directions", "book", "subscribe", "subscribed",
    "discover", "people", "dashboard", "create", "setup",
}
_CHROME_WORDS = {"kb", "mb", "lte", "volte", "wifi", "am", "pm"}
# Story ring / banners / compose prompts / section headers / X chrome — never a
# name or bio line.
_JUNK_WORDS = {
    "note", "notes", "week", "vibe", "banners", "banner", "highlights", "story",
    "reels", "new", "add", "drop", "thought", "joined", "get", "verified", "who",
    "suggested", "set", "up", "personal", "details", "education", "friends",
    "marketplace", "notifications", "home", "photos", "events", "see", "more",
    "mutual", "mutuals", "things", "common",
}
_STAT_WORDS = {"posts", "followers", "following", "follower", "subscribers"}


def extract_name_bio(boxes, username):
    """Display name + bio, layout-aware across IG / FB / X.

    The name sits ABOVE the stats on Facebook/X and iOS-Instagram, but BELOW them on
    Android-Instagram — so we look at every clean text line in the header (status bar,
    handle, stats, buttons, story ring and section headers removed) and take the one
    closest above the stats as the name (falling back to the first line below when
    nothing is above). Remaining clean lines become the bio. Emojis are dropped by OCR.
    Returns (display_name, bio)."""
    if not boxes:
        return "", ""
    uname = (username or "").lower()

    def is_stat_box(b):
        if _INLINE_STAT.search(b.get("text") or ""):
            return True
        return bool(set(_WORD_RE.findall(b["text"].lower())) & _STAT_WORDS)

    stat_cys = [b["cy"] for b in boxes if is_stat_box(b)]
    stats_cy = min(stat_cys) if stat_cys else None

    # Bottom of the name/bio region = the first real action button. A stats box is never
    # a button — even though FB's inline "…14 following…" contains the word "following".
    btn_cys = []
    for b in boxes:
        if is_stat_box(b):
            continue
        words = set(_WORD_RE.findall(b["text"].lower()))
        if (words & _BUTTON_WORDS) and not (words <= _STAT_WORDS):
            btn_cys.append(b["cy"])
    buttons_top = min(btn_cys) if btn_cys else float("inf")

    def is_clean(b):
        t = (b.get("text") or "").strip()
        if len(re.findall(r"[a-zA-Z]", t)) < 2:          # need letters (kills time/%/+)
            return False
        if "@" in t:
            return False
        low = t.lower()
        if uname and uname in low:
            return False
        if _INLINE_STAT.search(t) or to_number(t) is not None:
            return False
        words = set(_WORD_RE.findall(low))
        if not words or (words & (_JUNK_WORDS | _CHROME_WORDS)):
            return False
        if words <= (_BUTTON_WORDS | _STAT_WORDS):
            return False
        return True

    clean = sorted((b["cy"], (b.get("text") or "").strip()) for b in boxes if is_clean(b))
    if not clean:
        return "", ""

    # Display name.
    name = ""
    if stats_cy is not None:
        above = [t for cy, t in clean if cy < stats_cy]
        below = [t for cy, t in clean if cy > stats_cy]
        name = above[-1] if above else (below[0] if below else "")
    else:
        name = clean[0][1]

    # Bio = the remaining clean lines above the buttons (in reading order).
    bio = " ".join(t for cy, t in clean if t != name and cy < buttons_top).strip()
    return name, bio


# ── orchestration ─────────────────────────────────────────────────────────────
def parse_metrics(boxes):
    platform = ""
    all_low = " ".join(b["text"].lower() for b in boxes)
    for key, name in PLATFORMS:
        if key in all_low:
            platform = name
            break

    metrics = {}

    # 1) Facebook / X inline profile stats (number precedes the label).
    extract_inline_stats(boxes, metrics)

    # 2) Post-engagement metrics (likes/comments/views/reach/shares).
    #    Pass A: number + label in one box. Pass B: label box -> nearest number box.
    for b in boxes:
        low = b["text"].lower()
        for metric, kw in LABELS.items():
            if metric not in metrics and _label_match(low, kw):
                n = number_in_text(b["text"])
                if n is not None:
                    metrics[metric] = n
    number_boxes = [(to_number(b["text"]), b) for b in boxes]
    number_boxes = [(n, b) for (n, b) in number_boxes if n is not None]
    for b in boxes:
        low = b["text"].lower().strip()
        for metric, kw in LABELS.items():
            if metric in metrics or not _label_match(low, kw):
                continue
            best, best_d = None, float("inf")
            for n, nb in number_boxes:
                d = (nb["cx"] - b["cx"]) ** 2 + (nb["cy"] - b["cy"]) ** 2
                if d < best_d:
                    best_d, best = d, n
            if best is not None:
                metrics[metric] = best

    # 3) Instagram column stats (geometry) — fills any profile stat not already set.
    assign_profile_trio(boxes, metrics)

    username = extract_username(boxes)
    display_name, bio = extract_name_bio(boxes, username)
    return metrics, platform, username, display_name, bio
