#!/usr/bin/env python3
"""Read-only audit of the palpo.org static site. Exit 1 on errors, 0 if only warnings."""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[2]

errors: list[str] = []
warnings: list[str] = []

def err(msg: str) -> None:
    errors.append(msg)

def warn(msg: str) -> None:
    warnings.append(msg)

ATTR_RE = re.compile(
    r"""(?:\s)(src|href|srcset|data-src|data-srcset|poster|data-pin-media|data-pin-url)\s*=\s*(['"])(.*?)\2""",
    re.I | re.S,
)
CSS_URL_RE = re.compile(r"url\((['\"]?)([^)'\"]+)\1\)")
LD_RE = re.compile(
    r'<script[^>]*type=["\']application/ld\+json["\'][^>]*>(.*?)</script>',
    re.I | re.S,
)

ATLAS_IDS = [
    "lower-back",
    "shoulders",
    "heavy-legs",
    "face-fluid",
    "mouse-hand",
    "shoulder-blade",
    "back-of-head",
    "voice",
    "cold-hands",
    "jaw",
    "breathing",
]
OBOI_IDS = [
    "oboi-guasha",
    "oboi-flakon",
    "oboi-pipetka",
    "oboi-sharf",
    "oboi-perchatki",
    "oboi-snezhinka",
    "oboi-iney",
    "oboi-kashemir",
    "oboi-latun",
    "oboi-surguch",
    "oboi-kruzhka",
]

# Fail only on pages where these anchors exist today.
PAGE_ANCHORS = {
    "index.html": ATLAS_IDS + ["u-stola", "ustola"],
    "en.html": ATLAS_IDS + ["u-stola", "ustola"],
    "zapiski.html": ["1842", "1843", "1845"],
    "atmosfera.html": ["tihie-kadry", "nablyudenie"] + OBOI_IDS,
    "humor.html": ["memy"],
}


def ids_in(text: str) -> set[str]:
    found = set(re.findall(r'\bid=["\']([^"\']+)["\']', text, re.I))
    found |= set(re.findall(r'<a[^>]+name=["\']([^"\']+)["\']', text, re.I))
    return found


def canonical(text: str) -> str | None:
    m = re.search(
        r'<link\b[^>]*rel=["\']canonical["\'][^>]*href=["\']([^"\']+)["\']',
        text,
        re.I,
    )
    if not m:
        m = re.search(
            r'<link\b[^>]*href=["\']([^"\']+)["\'][^>]*rel=["\']canonical["\']',
            text,
            re.I,
        )
    return m.group(1) if m else None


def meta_content(text: str, prop: str) -> str | None:
    m = re.search(
        rf'<meta\b[^>]*(?:property|name)=["\']{re.escape(prop)}["\'][^>]*>',
        text,
        re.I,
    )
    if not m:
        return None
    c = re.search(r'content=["\']([^"\']*)["\']', m.group(0), re.I)
    return c.group(1) if c else None


def hreflangs(text: str) -> list[tuple[str, str]]:
    items = re.findall(
        r'<link\b[^>]*hreflang=["\']([^"\']+)["\'][^>]*href=["\']([^"\']+)["\']',
        text,
        re.I,
    )
    items += [
        (b, a)
        for a, b in re.findall(
            r'<link\b[^>]*href=["\']([^"\']+)["\'][^>]*hreflang=["\']([^"\']+)["\']',
            text,
            re.I,
        )
    ]
    out = []
    seen = set()
    for lang, href in items:
        if lang.startswith("http") or lang.startswith("/") or lang.endswith(".html"):
            lang, href = href, lang
        key = (lang, href)
        if key not in seen:
            seen.add(key)
            out.append(key)
    return out


def page_from_url(url: str) -> str | None:
    if not url:
        return None
    path = url.replace("https://palpo.org", "").replace("http://palpo.org", "")
    path = path.split("#")[0].split("?")[0]
    if path in ("", "/"):
        return "index.html"
    path = path.lstrip("/")
    if path.endswith("/"):
        path = path[:-1]
    if path and not path.endswith(".html"):
        path = path + ".html"
    return path or None


existing_files = set()
for p in ROOT.rglob("*"):
    if p.is_file() and ".git" not in p.parts:
        existing_files.add(p.relative_to(ROOT).as_posix())

html_pages = sorted(
    p
    for p in ROOT.glob("*.html")
    if not p.name.startswith(("google", "yandex"))
)


def check_local(url: str, page: str, kind: str) -> None:
    raw = unquote((url or "").strip().split("#")[0].split("?")[0])
    if not raw or raw.startswith(
        ("http://", "https://", "mailto:", "tel:", "data:", "javascript:", "//", "#", "viber:", "tg:")
    ):
        return
    if " " in raw or len(raw) > 180:
        return
    raw = raw.lstrip("./")
    if raw.startswith("/"):
        raw = raw[1:]
    if not raw:
        return
    if raw not in existing_files and not (ROOT / raw).is_dir():
        err(f"{page}: broken local {kind}={raw}")


# 1) JSON-LD parse + 2) anchors + 3) broken locals + 4) google fonts + 5) og:url == canonical
page_hreflang: dict[str, list[tuple[str, str]]] = {}

for page in html_pages:
    text = page.read_text(encoding="utf-8")
    name = page.name

    for i, block in enumerate(LD_RE.findall(text), 1):
        raw = block.strip()
        raw = re.sub(r"^\s*<!--\s*|\s*-->\s*$", "", raw)
        try:
            json.loads(raw)
        except Exception as exc:
            err(f"{name}: JSON-LD block {i} does not parse: {exc}")

    if name in PAGE_ANCHORS:
        found = ids_in(text)
        for aid in PAGE_ANCHORS[name]:
            if aid not in found:
                err(f"{name}: missing eternal anchor #{aid}")
        if name == "atmosfera.html":
            oboi = [i for i in found if i.startswith("oboi-")]
            if len(oboi) < len(OBOI_IDS):
                err(
                    f"{name}: #oboi-* count is {len(oboi)}, expected at least {len(OBOI_IDS)}"
                )

    seen_locals: set[str] = set()
    for m in ATTR_RE.finditer(text):
        attr, val = m.group(1).lower(), m.group(3)
        urls = []
        if "srcset" in attr:
            for part in re.split(r"\s*,\s*", val):
                u = part.strip().split()[0] if part.strip() else ""
                if u:
                    urls.append(u)
        else:
            urls.append(val)
        for u in urls:
            key = attr + ":" + u
            if key in seen_locals:
                continue
            seen_locals.add(key)
            check_local(u, name, attr)
    for m in CSS_URL_RE.finditer(text):
        check_local(m.group(2), name, "css-url")

    if "fonts.googleapis.com" in text:
        err(f"{name}: contains fonts.googleapis.com")

    can = canonical(text)
    og = meta_content(text, "og:url")
    if can and og and can.rstrip("/") != og.rstrip("/"):
        # Keep exact match including trailing slash: index uses https://palpo.org/
        if can != og:
            err(f"{name}: og:url ({og}) != canonical ({can})")

    page_hreflang[name] = hreflangs(text)


# 6) hreflang pairs reciprocal
# Map URL -> page file we have locally
for name, links in page_hreflang.items():
    for lang, href in links:
        if lang == "x-default":
            continue
        target = page_from_url(href)
        if not target or not (ROOT / target).exists():
            # external or missing file
            if target and target.endswith(".html"):
                err(f"{name}: hreflang {lang} points to missing {href}")
            continue
        if target == name:
            continue
        back = page_hreflang.get(target, [])
        # target should point back to this page (any lang, typically the opposite)
        this_url_options = set()
        if name == "index.html":
            this_url_options.update({"https://palpo.org/", "https://palpo.org", "https://palpo.org/index.html"})
        else:
            this_url_options.add(f"https://palpo.org/{name}")
        back_hrefs = {h for _, h in back}
        if back and not (this_url_options & back_hrefs):
            err(
                f"{name}: hreflang {lang}->{href} is not reciprocated by {target}"
            )


# 7) warn on heavy media (existing and new); do not fail
for p in ROOT.rglob("*"):
    if not p.is_file() or ".git" in p.parts:
        continue
    rel = p.relative_to(ROOT).as_posix()
    size = p.stat().st_size
    low = rel.lower()
    if low.endswith(".png") and size > 300 * 1024:
        warn(f"{rel}: PNG {size/1024:.1f} KB > 300 KB")
    if re.search(r"\.(jpe?g|webp)$", low) and size > 1024 * 1024:
        warn(f"{rel}: {p.suffix} {size/1024:.1f} KB > 1 MB")


# 8) fail on forbidden filename fragments
FORBIDDEN = re.compile(r"\(1\)|\(2\)|BYLO|КОД_", re.I)
for p in ROOT.rglob("*"):
    if not p.is_file() or ".git" in p.parts:
        continue
    rel = p.relative_to(ROOT).as_posix()
    if FORBIDDEN.search(p.name) or FORBIDDEN.search(rel):
        err(f"forbidden filename: {rel}")


print(f"Checked {len(html_pages)} HTML pages under {ROOT}")
if warnings:
    print(f"WARNINGS ({len(warnings)}):")
    for w in warnings:
        print("  W:", w)
if errors:
    print(f"ERRORS ({len(errors)}):")
    for e in errors:
        print("  E:", e)
    sys.exit(1)

print("OK" + (f" with {len(warnings)} warning(s)" if warnings else ""))
sys.exit(0)
