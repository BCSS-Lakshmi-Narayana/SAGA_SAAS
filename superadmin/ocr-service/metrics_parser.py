"""
Turn OCR text boxes from a social screenshot into structured profile / post data.

Public contract (app.py depends on it, unchanged):
    parse_metrics(boxes) -> (metrics, platform, username, display_name, bio)
    metrics keys: likes comments views reach shares followers following posts

GOVERNING RULE — emit a value ONLY when the image genuinely evidences it.
An omitted field costs the creator ten seconds of typing. A WRONG field is a
fabricated number that pre-fills their submission, flows into the client's campaign
results and informs a payout. Silence is always the correct failure mode: never
guess, never approximate, never reuse a figure, never inherit one.

HOW A NUMBER BECOMES A METRIC — it has to be that label's OWN number:

  1. SAME BOX (strongest evidence).  The line is split into number / word atoms and
     each label binds to the number ADJACENT to it in that token stream:
         "1,234 likes"                              -> likes 1234
         "1.6K followers · 14 following · 51 posts" -> three distinct values
         "1 Following  1 Follower"                  -> singular, still two values
         "Reach 2,150"                              -> label-before-number tables
     Which side the numbers sit on is decided PER LINE by majority vote, so both
     conventions parse without knowing the platform.

  2. ADJACENT BOX.  The number sits directly above/below the label (column layouts)
     or immediately beside it on the same line (inline layouts split by the OCR).
     Which vertical/horizontal convention the image uses is again decided by vote,
     so "count above label" and "count below label" both work.
     Every threshold is a multiple of the boxes' OWN height/width — never a pixel
     constant — so a 720px phone screenshot and a 2400px desktop one parse to
     exactly the same result.

  A label with no qualifying number nearby yields NOTHING. A number box is consumed
  by at most one label (closest label wins), so one figure can never be reported as
  two different metrics.

Nothing above is keyed off the detected platform: `platform` is a reported hint only,
and a layout the product has never seen still parses.

Number normalisation handles Western + Indian shorthand:
  1.2K -> 1200, 3.4M -> 3_400_000, 1.5L / 1.5 lakh -> 150_000, 2Cr -> 20_000_000,
  "1,23,456" / "1,234" -> plain ints, trailing "+" ("10K+") tolerated.
"""
import math
import re

UNIT = {
    "k": 1e3, "m": 1e6, "b": 1e9,
    "l": 1e5, "lakh": 1e5, "lac": 1e5,
    "cr": 1e7, "crore": 1e7,
}

PLATFORMS = [
    ("instagram", "Instagram"), ("instagr.am", "Instagram"),
    ("youtube", "YouTube"), ("youtu.be", "YouTube"),
    ("twitter", "Twitter"), ("x.com", "Twitter"),
    ("facebook", "Facebook"), ("fb.com", "Facebook"),
    ("linkedin", "LinkedIn"), ("tiktok", "TikTok"),
]

# ── label vocabulary ──────────────────────────────────────────────────────────
# (metric, words safe as a STANDALONE label box, words trusted only INLINE)
# A word is "inline only" when it doubles as a button caption — "Like", "Comment",
# "Share", "Post", "View" are buttons that carry no count, so they may never reach
# out and adopt a neighbouring number; they are trusted solely when a number is
# bound to them on the same line ("1 like"). "Follower"/"Subscriber" are never
# buttons (the button says "Follow"/"Subscribe"), so their singulars are safe.
_METRIC_VOCAB = (
    ("likes",     ("likes",),                                    ("like",)),
    ("comments",  ("comments", "replies"),                       ("comment", "reply")),
    ("views",     ("views", "plays"),                            ("view", "play")),
    ("reach",     ("reach", "reached", "impressions"),           ("impression",)),
    ("shares",    ("shares", "reposts", "retweets", "sends"),
                  ("share", "repost", "retweet", "send")),
    ("followers", ("followers", "follower", "subscribers", "subscriber", "fans", "fan"), ()),
    ("following", ("following",),                                ()),
    ("posts",     ("posts",),                                    ("post",)),
)

METRIC_KEYS = tuple(m for m, _, _ in _METRIC_VOCAB)

# Word -> metric, for a box that is a label ON ITS OWN (no digits in it).
_STANDALONE_LABEL = {w: m for m, safe, _ in _METRIC_VOCAB for w in safe}
# Word -> metric, for a word with a number bound to it on the same line.
_INLINE_LABEL = dict(_STANDALONE_LABEL)
_INLINE_LABEL.update({w: m for m, _, extra in _METRIC_VOCAB for w in extra})

# Profile-header counters, used to locate the stats row when splitting name/bio.
_STAT_WORDS = {w for w, m in _STANDALONE_LABEL.items()
               if m in ("followers", "following", "posts")}

# ── geometry thresholds ───────────────────────────────────────────────────────
# ALL of these are ratios applied to the participating boxes' own width/height, so
# the same layout parses identically at any pixel scale. No absolute constants.
_COL_OVERLAP = 0.35   # x-overlap needed to be "the same column", vs the narrower box
_COL_GAP = 1.5        # vertical gap allowed between count and label, vs the taller box
_ROW_OVERLAP = 0.5    # y-overlap that means "the same line", vs the shorter box
_ROW_GAP = 2.0        # horizontal gap allowed between count and label, vs taller box

# A social count above this is not a social count (phone numbers, ids, OCR noise).
_MAX_PLAUSIBLE = 10 ** 11


# ── number normalisation (unchanged — the suite pins this behaviour) ──────────
# The unit is optional and, when present, must NOT be followed by another letter —
# otherwise the "l" in "loves" or the "c" in "comments" is mistaken for lakh/crore.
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


def _plausible(value):
    """A metric we are willing to publish.

    0 is dropped on purpose: downstream reads a MISSING key as "not detected" and a
    0 as a real measurement, and a zero far more often comes from an OCR misread
    (a stray 'O', a clipped digit) than from a genuinely empty counter. Blank costs
    the creator one keystroke; a fabricated 0 corrupts the campaign roll-up.
    """
    return isinstance(value, int) and 0 < value <= _MAX_PLAUSIBLE


# ── tokenising a line into number / word atoms ───────────────────────────────
# One atom is either a number (with optional K/M/B/lakh/crore unit and trailing +)
# or a run of letters. Separators (spaces, "·", "|", ",", "-") are invisible, which
# is what lets "1.6K followers · 14 following" read as six adjacent atoms.
_ATOM_RE = re.compile(
    r"(?P<num>\d[\d,.]*)\s*(?P<unit>crore|cr|lakh|lac|[lkmb])?(?![A-Za-z0-9])\+?"
    r"|(?P<word>[A-Za-z]+)",
    re.I,
)
# Digit runs that are never a count. They become BLOCKING atoms: unusable as a
# value, and still standing between a label and any number further along the line.
_NON_COUNT_SPANS = (
    re.compile(r"\d{1,2}:\d{2}(?::\d{2})?"),   # clock  9:41 / 12:45:03
    re.compile(r"\d\s*%"),                     # battery / percentage
    re.compile(r"\d+\s*[/\\]\s*\d+"),          # dates, fractions, "3/4"
    # A long UNGROUPED digit run is an identifier — a phone number, an order id, an
    # account number — never a rendered count. Real counts arrive grouped
    # ("16,204,928,392") or abbreviated ("16B"), both of which stay usable here.
    re.compile(r"(?<![\d,.])\d{10,}(?![\d,.])"),
)


class _Atom:
    __slots__ = ("kind", "value", "word")

    def __init__(self, kind, value=None, word=None):
        self.kind = kind          # "n" usable number | "w" word | "x" blocking junk
        self.value = value
        self.word = word


def _atoms(text):
    text = text or ""
    blocked = [(m.start(), m.end()) for rx in _NON_COUNT_SPANS for m in rx.finditer(text)]
    out = []
    for m in _ATOM_RE.finditer(text):
        if m.group("word"):
            out.append(_Atom("w", word=m.group("word").lower()))
            continue
        value = _to_number(m.group("num"), m.group("unit"))
        s, e = m.start(), m.end()
        if value is None or any(s < be and bs < e for bs, be in blocked):
            out.append(_Atom("x"))
        else:
            out.append(_Atom("n", value=value))
    return out


def _line_pairs(text):
    """[(metric, value)] for labels that own a number on THIS line.

    A label binds to the number immediately beside it, tolerating at most one
    intervening plain word ("2,150 accounts reached"). The side is chosen by
    majority vote over the line's labels, so "1,234 likes" and "Reach 2,150" both
    work, and "…· 51 posts" can never hand 51 to the label before it. Every atom is
    consumed once, so a single number between two labels feeds only one of them.
    """
    atoms = _atoms(text)
    n = len(atoms)

    def neighbour(i, step):
        j = i + step
        if not 0 <= j < n:
            return None
        if atoms[j].kind == "n":
            return j
        # Skip ONE ordinary word ("accounts", "total") — never a label, never junk.
        if atoms[j].kind == "w" and atoms[j].word not in _INLINE_LABEL:
            k = j + step
            if 0 <= k < n and atoms[k].kind == "n":
                return k
        return None

    labels = [(i, _INLINE_LABEL[a.word])
              for i, a in enumerate(atoms) if a.kind == "w" and a.word in _INLINE_LABEL]
    if not labels:
        return []

    before = sum(1 for i, _ in labels if neighbour(i, -1) is not None)
    after = sum(1 for i, _ in labels if neighbour(i, +1) is not None)
    # Ties go to number-before-label, overwhelmingly the dominant convention.
    order = (-1, 1) if before >= after else (1, -1)

    used, pairs = set(), []
    for step in order:
        for i, metric in labels:
            if i in used:
                continue
            j = neighbour(i, step)
            if j is None or j in used:
                continue
            used.add(i)
            used.add(j)
            pairs.append((metric, atoms[j].value))
    return pairs


# ── box geometry ─────────────────────────────────────────────────────────────
class _Box:
    __slots__ = ("text", "low", "words", "cx", "cy", "x0", "y0", "x1", "y1", "w", "h",
                 "has_digit")

    def __init__(self, text, cx, cy, x0, y0, x1, y1):
        self.text = text
        self.low = text.lower()
        self.words = set(_WORD_RE.findall(self.low))
        self.cx, self.cy = cx, cy
        self.x0, self.y0, self.x1, self.y1 = x0, y0, x1, y1
        self.w = max(x1 - x0, 1e-6)
        self.h = max(y1 - y0, 1e-6)
        self.has_digit = any(ch.isdigit() for ch in text)


def _prepare(boxes):
    """Normalise app.py's box dicts, tolerating missing corner coordinates."""
    boxes = [b for b in (boxes or []) if isinstance(b, dict)]
    if not boxes:
        return []

    heights = [b["y1"] - b["y0"] for b in boxes
               if b.get("y0") is not None and b.get("y1") is not None
               and b["y1"] > b["y0"]]
    if heights:
        fallback_h = sum(heights) / len(heights)
    else:
        cys = [b.get("cy") or 0.0 for b in boxes]
        fallback_h = max((max(cys) - min(cys)) * 0.02, 1.0)

    prepared = []
    for b in boxes:
        text = b.get("text") or ""
        x0, y0, x1, y1 = b.get("x0"), b.get("y0"), b.get("x1"), b.get("y1")
        cx, cy = b.get("cx"), b.get("cy")
        if cx is None:
            cx = (x0 + x1) / 2.0 if x0 is not None and x1 is not None else 0.0
        if cy is None:
            cy = (y0 + y1) / 2.0 if y0 is not None and y1 is not None else 0.0
        if y0 is None or y1 is None or y1 <= y0:
            y0, y1 = cy - fallback_h / 2.0, cy + fallback_h / 2.0
        if x0 is None or x1 is None or x1 <= x0:
            half = max(len(text), 1) * fallback_h * 0.3
            x0, x1 = cx - half, cx + half
        prepared.append(_Box(text, float(cx), float(cy),
                             float(x0), float(y0), float(x1), float(y1)))
    return prepared


def _relation(label, num):
    """How `num` sits relative to `label`: (side, normalised distance) or None.

    Sides are mutually exclusive: boxes that share a line can only be beside each
    other, boxes that do not can only be above/below. Both the alignment test and
    the gap ceiling are expressed as fractions of the boxes' own size, which is what
    makes the answer identical on a 720px and a 2400px rendering of one layout.
    """
    tall = max(label.h, num.h)
    thin = min(label.h, num.h)
    dist = math.hypot(num.cx - label.cx, num.cy - label.cy) / tall

    if min(label.y1, num.y1) - max(label.y0, num.y0) > _ROW_OVERLAP * thin:
        if num.cx < label.cx:
            side, gap = "left", label.x0 - num.x1
        else:
            side, gap = "right", num.x0 - label.x1
        return (side, dist) if gap <= _ROW_GAP * tall else None

    if min(label.x1, num.x1) - max(label.x0, num.x0) >= _COL_OVERLAP * min(label.w, num.w):
        if num.cy < label.cy:
            side, gap = "above", label.y0 - num.y1
        else:
            side, gap = "below", num.y0 - label.y1
        return (side, dist) if gap <= _COL_GAP * tall else None

    return None


def _sole_label(box):
    """The metric a digit-free box names, if it names exactly one.

    A box naming two metrics ("Likes Comments") is ambiguous, so it names none.
    A box containing digits is never a standalone label — its own number, or the
    junk that produced the digits, is handled on the line itself.
    """
    if box.has_digit:
        return None
    found = {_STANDALONE_LABEL[w] for w in box.words if w in _STANDALONE_LABEL}
    return found.pop() if len(found) == 1 else None


def _pure_number(box):
    """The value of a box that is NOTHING but one number ('1,234', '24.5K', '48+')."""
    atoms = _atoms(box.text)
    if len(atoms) == 1 and atoms[0].kind == "n":
        return atoms[0].value
    return None


def _read_same_box(prepared, metrics):
    """Pass 1 — label and its number on one line, in one box."""
    for box in sorted(prepared, key=lambda b: (b.cy, b.cx, b.text)):
        for metric, value in _line_pairs(box.text):
            if metric not in metrics and _plausible(value):
                metrics[metric] = value


def _read_adjacent(prepared, metrics):
    """Pass 2 — a standalone label takes the number geometrically anchored to it.

    Candidates are ranked by size-normalised distance and assigned greedily, so a
    number contested by two labels goes to the CLOSEST one and is then spent; the
    loser stays blank rather than reporting a figure that is not its own.
    """
    labels, numbers = [], []
    for box in prepared:
        value = _pure_number(box)
        if value is not None:
            numbers.append((value, box))
            continue
        metric = _sole_label(box)
        if metric is not None:
            labels.append((metric, box))
    if not labels or not numbers:
        return

    cands = []
    for metric, lb in labels:
        for value, nb in numbers:
            rel = _relation(lb, nb)
            if rel is not None:
                cands.append((rel[0], rel[1], metric, lb, nb, value))
    if not cands:
        return

    # Decide the image's own convention on each axis by how many DISTINCT labels it
    # explains, so "count above label" and "count below label" layouts both parse
    # and a stacked list is never read upside down. Ties go to the common form.
    def votes(side):
        return len({id(c[3]) for c in cands if c[0] == side})

    keep = {"above" if votes("above") >= votes("below") else "below",
            "left" if votes("left") >= votes("right") else "right"}

    cands = [c for c in cands if c[0] in keep]
    cands.sort(key=lambda c: (round(c[1], 6),
                              0 if c[0] in ("above", "below") else 1,
                              c[3].cy, c[3].cx, c[4].cy, c[4].cx, c[2]))

    spent_numbers, spent_labels = set(), set()
    for _side, _distance, metric, lb, nb, value in cands:
        if metric in metrics or id(lb) in spent_labels or id(nb) in spent_numbers:
            continue
        if not _plausible(value):
            continue
        metrics[metric] = value
        spent_labels.add(id(lb))
        spent_numbers.add(id(nb))


def _detect_platform(prepared):
    """A reported hint only — no parsing decision anywhere depends on it."""
    all_low = " ".join(b.low for b in prepared)
    for key, name in PLATFORMS:
        if key in all_low:
            return name
    return ""


def parse_metrics(boxes):
    prepared = _prepare(boxes)
    platform = _detect_platform(prepared)

    metrics = {}
    _read_same_box(prepared, metrics)   # strongest evidence first
    _read_adjacent(prepared, metrics)   # then geometry, only where nothing was found

    username = extract_username(boxes)
    display_name, bio = extract_name_bio(boxes, username)
    return metrics, platform, username, display_name, bio


# ── username ─────────────────────────────────────────────────────────────────
# Words that are never a username — chrome/buttons/bubbles that sit near the handle.
# Every metric caption is in here too: on a cropped engagement panel the topmost
# line is something like "1,234 likes", and "likes" must never become a handle.
_NON_HANDLE = {
    "posts", "followers", "following", "post", "follow", "message", "edit", "profile",
    "share", "contact", "email", "call", "subscribe", "subscribers", "home", "search",
    "reels", "threads", "story", "highlights", "discover", "people", "see", "all",
    "add", "banners", "new", "today", "todays", "vibe", "roundup", "not", "committed",
    "commited", "with", "any", "verified", "get", "setup", "dashboard", "create",
} | set(_INLINE_LABEL)
_HANDLE_TOKEN = re.compile(r"[A-Za-z][A-Za-z0-9._]{1,29}")
# "@handle", but not the domain half of an e-mail: the char before @ must not be
# part of a local part.
_AT_HANDLE = re.compile(r"(?<![A-Za-z0-9._-])@([A-Za-z0-9._]{2,30})")

# A URL, domain or file path must NEVER be returned as a handle — and the parser
# actively expects URL text to be present, because that is how platform is detected.
_URL_MARK = re.compile(r"https?://|www\.", re.I)
_DOMAIN_TOKEN = re.compile(
    r"[A-Za-z0-9][A-Za-z0-9._-]*\."
    r"(?:com|net|org|io|co|in|me|app|tv|gg|xyz|be|am|uk|us|info|biz|dev|live|link|"
    r"site|online|store|club|fm|ly|to|cc|ai|so|sh|news|blog|page|edu|gov|"
    r"png|jpe?g|gif|webp|heic|mp4|mov|pdf|html?)"
    r"(?![A-Za-z0-9])", re.I)
_PATH_TOKEN = re.compile(r"[~.]?/[^\s/]+/")


def _is_urlish(text):
    text = text or ""
    return bool(_URL_MARK.search(text) or _DOMAIN_TOKEN.search(text)
                or _PATH_TOKEN.search(text))


def extract_username(boxes):
    """The creator's @handle, or "" when the image does not defensibly show one.

    An explicit "@handle" always wins. Otherwise Instagram-style bare handles are
    read from the header band, but only from a box holding a SINGLE word — a handle
    is one token, so "Bhaskar Rao" and "Add to story" are excluded — and never from
    a URL, a domain or a file path.
    """
    prepared = _prepare(boxes)
    if not prepared:
        return ""

    def usable(handle):
        handle = handle.strip(".")
        if not handle or len(handle) < 3:
            return ""
        if handle.lower() in _NON_HANDLE or not any(c.isalpha() for c in handle):
            return ""
        if _DOMAIN_TOKEN.search(handle):
            return ""
        return handle

    # 1) Explicit "@handle" — unambiguous, wins outright.
    at_hits = []
    for b in prepared:
        for m in _AT_HANDLE.finditer(b.text):
            handle = usable(m.group(1))
            if handle:
                at_hits.append((b.cy, b.cx, handle))
    if at_hits:
        at_hits.sort()
        return at_hits[0][2]

    # 2) Bare handle from the header band (top ~30% of the detected text).
    cys = [b.cy for b in prepared]
    top_cut = min(cys) + 0.30 * ((max(cys) - min(cys)) or 1)

    candidates = []
    for b in prepared:
        if b.cy > top_cut or _is_urlish(b.text):
            continue
        tokens = [t for t in _HANDLE_TOKEN.findall(b.text) if len(t.strip(".")) >= 3]
        if len(tokens) != 1:            # a handle is ONE token, alone in its box
            continue
        handle = tokens[0].strip(".")
        # Digits OUTSIDE the token mean the line is a counter or a timestamp that
        # happens to carry one word ("1,234 likes", "9:41 Home") — not a handle line.
        if any(ch.isdigit() for ch in b.text.replace(tokens[0], "", 1)):
            continue
        # A padlock/private icon before a handle often OCRs as a stray leading capital
        # ("Osrinu_as_sin"); IG handles are lowercase, so drop that one letter.
        if (len(handle) > 1 and handle[0].isupper() and handle[1].islower()
                and ("_" in handle or "." in handle)):
            handle = handle[1:]
        handle = usable(handle)
        if not handle:
            continue
        has_sep = ("_" in handle) or ("." in handle) or any(c.isdigit() for c in handle)
        # "Bhaskar" / "Tirupati" is a display name, not a handle.
        if not has_sep and handle[0].isupper() and handle[1:].islower():
            continue
        candidates.append((0 if has_sep else 1, b.cy, b.cx, handle))
    if not candidates:
        return ""
    candidates.sort()
    return candidates[0][3]


# ── display name + bio ───────────────────────────────────────────────────────
# Action-button words that mark the BOTTOM of the name/bio region on a profile.
_BUTTON_WORDS = {
    "edit", "share", "message", "contact", "follow", "following", "promotions",
    "insights", "email", "call", "directions", "book", "subscribe", "subscribed",
    "discover", "people", "dashboard", "create", "setup", "profile", "channel",
    "website", "whatsapp", "shop", "menu", "more",
}
# Status-bar / chrome noise that can appear above the handle.
_CHROME_WORDS = {"kb", "mb", "lte", "volte", "wifi", "am", "pm"}
# Distinctive story-ring / banner / note-bubble words. If ANY appears in a line, that
# line is chrome, not a name or bio (e.g. "First note of the week", "+ Add banners").
_JUNK_WORDS = {
    "note", "notes", "week", "vibe", "banners", "banner", "highlights", "story",
    "reels", "new", "add", "suggested", "mutual", "mutuals",
}

_WORD_RE = re.compile(r"[a-z]+")


def extract_name_bio(boxes, username):
    """Split the profile's display name and bio.

    Every clean line of the header is kept in reading order and the FIRST one is
    the display name — the name always opens the block, whatever follows it.
    (Taking the line nearest the stats row instead swaps name and bio the moment a
    bio runs to two lines.) Everything after it is the bio; when the block holds a
    single line the bio is simply empty, which is preferred over a speculative split.

    The header window is normally handle-line → first action button, but products
    disagree about where those sit: Android Instagram puts the buttons ABOVE the
    name, YouTube puts the handle BELOW it. So the window is widened one step at a
    time and the first arrangement that yields any prose at all is used.
    """
    prepared = _prepare(boxes)
    if not prepared:
        return "", ""
    uname = (username or "").lower()

    def is_stat_line(b):
        return bool(b.words & _STAT_WORDS)

    # Top anchor = the handle line, so the status bar above it is excluded. Without a
    # handle nothing is cut: on a cropped screenshot the name may be the very first line.
    top = float("-inf")
    if uname:
        owners = [b.cy for b in prepared if uname in b.low and not _is_urlish(b.text)]
        if owners:
            top = min(owners)

    # Bottom anchor = the first action button below the anchor. A stats row is never a
    # button, even though "following" is also a button caption.
    btns = [b.cy for b in prepared
            if b.cy > top and (b.words & _BUTTON_WORDS) and not is_stat_line(b)]
    bottom = min(btns) if btns else float("inf")

    def is_clean(b):
        text = b.text.strip()
        if len(re.findall(r"[A-Za-z]", text)) < 2:   # kills "3:29", "93%", "+", emoji
            return False
        if "@" in text or _is_urlish(text):
            return False
        if uname and uname in b.low:
            return False
        if to_number(text) is not None:
            return False
        if not b.words or (b.words & _JUNK_WORDS) or is_stat_line(b):
            return False
        # A line made only of chrome — buttons, status bar, or bare metric captions
        # ("Likes", "Reach") — is furniture, not something the creator wrote.
        if b.words <= (_BUTTON_WORDS | _CHROME_WORDS | set(_STANDALONE_LABEL)):
            return False
        # A number sitting with a metric word is a counter, not prose: "View all 88
        # comments", "1,204 likes". Prose keeps its numbers away from those words.
        if b.has_digit and (b.words & set(_INLINE_LABEL)):
            return False
        return True

    def collect(lo, hi):
        return sorted((b.cy, b.cx, b.text.strip())
                      for b in prepared if lo < b.cy < hi and is_clean(b))

    # Widen the window one step at a time: products disagree about whether the
    # buttons sit above the name (Android Instagram) or the handle sits below it
    # (YouTube), and a cropped screenshot may show neither.
    lines = (collect(top, bottom) or collect(top, float("inf"))
             or collect(float("-inf"), bottom) or collect(float("-inf"), float("inf")))
    if not lines:
        return "", ""

    stat_cys = [b.cy for b in prepared if is_stat_line(b)]
    if stat_cys:
        stats_cy = min(stat_cys)
        above = [t for cy, _cx, t in lines if cy < stats_cy]
        below = [t for cy, _cx, t in lines if cy > stats_cy]
        block = (above + below) if above else below
    else:
        block = [t for _cy, _cx, t in lines]

    if not block:
        return "", ""
    return block[0], " ".join(block[1:]).strip()
