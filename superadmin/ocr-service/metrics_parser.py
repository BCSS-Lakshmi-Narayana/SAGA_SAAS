"""
Turn OCR text boxes from a social screenshot into numeric metrics.

Two-pass strategy (uses PaddleOCR's box geometry, which plain OCR text can't):
  Pass 1 — number + label in the SAME box, e.g. "1,234 likes", "56 comments".
  Pass 2 — a label-only box ("Likes") matched to the SPATIALLY NEAREST number box,
           which is how Instagram/X action rows and YouTube stats are laid out.

Number normalisation handles both Western and Indian shorthand:
  1.2K -> 1200, 3.4M -> 3_400_000, 1.5L / 1.5 lakh -> 150_000, 2Cr -> 20_000_000,
  "1,23,456" / "1,234" -> plain ints, trailing "+" ("10K+") tolerated.
"""
import re

UNIT = {
    "k": 1e3, "m": 1e6, "b": 1e9,
    "l": 1e5, "lakh": 1e5, "lac": 1e5,
    "cr": 1e7, "crore": 1e7,
}

# Matched as WHOLE WORDS (see _label_match), so keywords are plurals that appear next
# to a COUNT — not singular button labels like "Like"/"Comment"/"View all…" which carry
# no number and would otherwise attach to the wrong figure.
LABELS = {
    "likes": ["likes"],
    "comments": ["comments", "replies"],
    "views": ["views", "plays"],
    "reach": ["reach", "impressions"],
    "shares": ["shares", "reposts", "retweets", "sends"],
    "followers": ["followers", "subscribers", "fans"],
}

PLATFORMS = [
    ("instagram", "Instagram"), ("instagr.am", "Instagram"),
    ("youtube", "YouTube"), ("youtu.be", "YouTube"),
    ("twitter", "Twitter"), ("x.com", "Twitter"),
    ("facebook", "Facebook"), ("fb.com", "Facebook"),
    ("linkedin", "LinkedIn"), ("tiktok", "TikTok"),
]

# Profile-header counters. Matched by EXACT label word only (so "posts" never fires on
# "reposts" and "following" never fires on "followers").
PROFILE_LABELS = {
    "posts": ["posts", "post"],
    "following": ["following"],
}

# Words that are never a username — chrome/buttons/bubbles that sit near the handle.
_NON_HANDLE = {
    "posts", "followers", "following", "post", "follow", "message", "edit", "profile",
    "share", "contact", "email", "call", "subscribe", "subscribers", "home", "search",
    "reels", "threads", "story", "highlights", "discover", "people", "see", "all",
    "add", "banners", "new", "today", "todays", "vibe", "roundup", "not", "committed",
    "commited", "with", "any", "verified",
}
# A handle-shaped token SEARCHED inside a box (the real handle is often wrapped in a
# lock icon + Threads glyph, e.g. "🔒 srinu_as_sin… ⌄", so a full-string match misses it).
_HANDLE_TOKEN = re.compile(r"[a-zA-Z][a-zA-Z0-9._]{2,29}")


def extract_username(boxes):
    """Best-effort @handle: prefer a top-of-header token that carries a '_' or '.'."""
    if not boxes:
        return ""
    cys = [b.get("cy", 0) for b in boxes]
    span = (max(cys) - min(cys)) or 1
    top_cut = min(cys) + 0.30 * span   # header band = top ~30% of the detected text

    candidates = []
    for b in boxes:
        for tok in _HANDLE_TOKEN.findall((b.get("text") or "")):
            handle = tok.strip(".")
            # The padlock/private icon before a handle often OCRs as a stray leading
            # capital ("Osrinu_as_sin"). IG handles are lowercase, so a single leading
            # uppercase letter in front of a real (underscore/dot) handle is that icon.
            if len(handle) > 1 and handle[0].isupper() and handle[1].islower() and ("_" in handle or "." in handle):
                handle = handle[1:]
            low = handle.lower()
            if not handle or low in _NON_HANDLE or not any(c.isalpha() for c in handle):
                continue
            in_top = b.get("cy", 1e9) <= top_cut
            has_sep = ("_" in handle) or ("." in handle)
            # Rank: header band first, then real-looking handles (with a separator),
            # then whichever sits highest on the screen.
            candidates.append((0 if in_top else 1, 0 if has_sep else 1, b.get("cy", 1e9), handle))
    if not candidates:
        return ""
    candidates.sort()
    return candidates[0][3]


def assign_profile_trio(boxes, metrics):
    """Column-accurate posts/followers/following.

    These three sit in a horizontal row (number on top, label below). Matching each
    label to the number in ITS OWN COLUMN — assigned uniquely so one number is never
    reused — is far more reliable than nearest-overall, which mis-assigned '155' to
    both posts and followers when the small 'posts' digit was hard to read.
    """
    stats = ("posts", "followers", "following")
    label_box = {}
    for b in boxes:
        words = set(_WORD_RE.findall(b["text"].lower()))
        for s in stats:
            if s in words and s not in label_box:
                label_box[s] = b
    if not label_box:
        return

    # This is a profile header → the trio pass is authoritative. Drop anything the
    # generic nearest-number pass guessed for these, so a missed digit stays blank.
    for s in stats:
        metrics.pop(s, None)

    numbers = [(to_number(b["text"]), b) for b in boxes]
    numbers = [(n, b) for (n, b) in numbers if n is not None]

    # A number belongs to the label whose column (cx) it is CLOSEST to. So "155",
    # sitting over "followers", can never be handed to "posts" — if the small "posts"
    # digit wasn't detected, posts is simply left unset rather than filled wrongly.
    for s in label_box:
        lb = label_box[s]
        best, best_key = None, None
        for n, nb in numbers:
            if nb["cy"] > lb["cy"]:                      # count sits ABOVE its label
                continue
            owner = min(label_box, key=lambda k: abs(label_box[k]["cx"] - nb["cx"]))
            if owner != s:                                # this number belongs to another column
                continue
            key = (abs(nb["cx"] - lb["cx"]), lb["cy"] - nb["cy"])
            if best_key is None or key < best_key:
                best_key, best = key, n
        if best is not None:
            metrics[s] = best

# The unit is optional and, when present, must NOT be followed by another letter —
# otherwise the "l" in "likes" or "c" in "comments" gets mistaken for lakh/crore.
# Longest units first so "crore"/"lakh" win over "cr"/"l".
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
    if not m:
        return None
    # Guard against matching a bare '.' or version-like noise.
    if not re.search(r"\d", m.group(1)):
        return None
    return _to_number(m.group(1), m.group(2))


_WORD_RE = re.compile(r"[a-z]+")


def _label_match(text_low, keywords):
    """True if any keyword appears as a WHOLE WORD in the text."""
    words = set(_WORD_RE.findall(text_low))
    return any(k in words for k in keywords)


def parse_metrics(boxes):
    platform = ""
    all_low = " ".join(b["text"].lower() for b in boxes)
    for key, name in PLATFORMS:
        if key in all_low:
            platform = name
            break

    metrics = {}
    all_labels = {**LABELS, **PROFILE_LABELS}  # post metrics + profile counters

    # Pass 1 — number and label together in one box ("1,234 likes", "5 posts").
    for b in boxes:
        low = b["text"].lower()
        for metric, kw in all_labels.items():
            if metric in metrics:
                continue
            if _label_match(low, kw):
                n = number_in_text(b["text"])
                if n is not None:
                    metrics[metric] = n

    # Pass 2 — label-only box -> nearest pure-number box by centroid distance. This is
    # how Instagram lays out the header (number on one line, "followers" on the next).
    number_boxes = [(to_number(b["text"]), b) for b in boxes]
    number_boxes = [(n, b) for (n, b) in number_boxes if n is not None]

    for b in boxes:
        low = b["text"].lower().strip()
        for metric, kw in all_labels.items():
            if metric in metrics:
                continue
            if _label_match(low, kw):
                best, best_d = None, float("inf")
                for n, nb in number_boxes:
                    d = (nb["cx"] - b["cx"]) ** 2 + (nb["cy"] - b["cy"]) ** 2
                    if d < best_d:
                        best_d, best = d, n
                if best is not None:
                    metrics[metric] = best

    # Override posts/followers/following with column-accurate, unique assignment —
    # this is the layout-aware pass that fixes the "posts = 155" mix-up.
    assign_profile_trio(boxes, metrics)

    username = extract_username(boxes)
    display_name, bio = extract_name_bio(boxes, username)
    return metrics, platform, username, display_name, bio


# Action-button words that mark the BOTTOM of the name/bio region on a profile.
_BUTTON_WORDS = {
    "edit", "share", "message", "contact", "follow", "following", "promotions",
    "insights", "email", "call", "directions", "book", "subscribe", "subscribed",
    "discover", "people",
}
# Status-bar / chrome noise that can appear above the handle.
_CHROME_WORDS = {"kb", "mb", "lte", "volte", "wifi", "am", "pm"}
# Distinctive story-ring / banner / note-bubble words. If ANY appears in a line, that
# line is chrome, not a name or bio (e.g. "First note of the week", "+ Add banners").
_JUNK_WORDS = {
    "note", "notes", "week", "vibe", "banners", "banner", "highlights", "story",
    "reels", "new", "add",
}


def extract_name_bio(boxes, username):
    """Split the profile's display name and bio.

    Instagram places the display name in DIFFERENT spots by platform: on Android it is
    BELOW the stats row, on iOS it is ABOVE it (next to the avatar). So the search window
    is the whole header — from the username line down to the first action button — with
    the stats row, status bar, story ring and banner/note bubbles filtered out. The first
    surviving line is the display name; the rest is the bio. Emojis are dropped by OCR.
    Returns (display_name, bio)."""
    if not boxes:
        return "", ""

    stat_words = {"posts", "followers", "following"}
    uname = (username or "").lower()

    # Top anchor = the username line (so the status bar above it is excluded).
    top = min(b.get("cy", 0) for b in boxes)
    if uname:
        for b in boxes:
            if uname in b.get("text", "").lower():
                top = b.get("cy", top)
                break

    # Bottom anchor = the first action button below the anchor. A pure stats-label box
    # ("following") is NOT a button, even though "following" is also a button word —
    # otherwise the stats row itself would end the region before the name/bio.
    btn_cys = []
    for b in boxes:
        if b.get("cy", -1) <= top:
            continue
        words = set(_WORD_RE.findall(b["text"].lower()))
        if (words & _BUTTON_WORDS) and not (words <= stat_words):
            btn_cys.append(b["cy"])
    buttons_top = min(btn_cys) if btn_cys else float("inf")

    region = []
    for b in boxes:
        cy = b.get("cy", -1)
        if not (top < cy < buttons_top):
            continue
        t = (b.get("text") or "").strip()
        if not t or to_number(t) is not None:
            continue
        low = t.lower()
        if uname and uname in low:
            continue
        # Need real words — kills "+", "3:29", "93%", bare emoji remnants.
        if len(re.findall(r"[a-zA-Z]", t)) < 2:
            continue
        words = set(_WORD_RE.findall(low))
        if words & _JUNK_WORDS:                                    # story ring / banners / notes
            continue
        if words and words <= (_BUTTON_WORDS | _CHROME_WORDS | stat_words):  # pure button/stat row
            continue
        region.append((cy, t))

    region.sort(key=lambda r: r[0])
    lines = [t for _, t in region]
    if not lines:
        return "", ""
    # First surviving line = display name; the remaining lines = bio.
    return lines[0], " ".join(lines[1:]).strip()
