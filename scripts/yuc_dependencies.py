"""Discover public stylesheet/font dependencies without changing author CSS."""
import re
import cssselect2
import tinycss2
from urllib.parse import urljoin, urlsplit

def stylesheet_urls(doc):
    return list(dict.fromkeys(node.get("href") for node in doc.xpath("//link[@href]")
                             if "stylesheet" in (node.get("rel") or "").lower().split()
                             and "alternate" not in (node.get("rel") or "").lower().split()))

def font_urls(sheets, document):
    """Prefetch fonts referenced by matching rules. Never remove source rules.

    The renderer remains responsible for the cascade and for any dependencies
    not predicted here (e.g. variables, imports, pseudo-elements).
    """
    wrappers = list(cssselect2.ElementWrapper.from_html_root(document).iter_subtree())
    used = set()
    faces = []
    uncertain = False

    def declarations(tokens):
        return tinycss2.parse_declaration_list(tokens, skip_whitespace=True, skip_comments=True)

    def inspect(rules, base):
        nonlocal uncertain
        for rule in rules:
            if rule.type == "qualified-rule":
                decls = [d for d in declarations(rule.content)
                         if d.type == "declaration" and d.lower_name in ("font","font-family")]
                if not decls:
                    continue
                try:
                    selectors = cssselect2.compile_selector_list(rule.prelude)
                    matched = any(s.test(w) for s in selectors for w in wrappers)
                except cssselect2.SelectorError:
                    matched = True
                if matched:
                    for d in decls:
                        value = tinycss2.serialize(d.value).lower()
                        used.add(value)
                        uncertain |= "var(" in value
            elif rule.type == "at-rule" and rule.content is not None:
                if rule.lower_at_keyword == "font-face":
                    d = {x.lower_name:x.value for x in declarations(rule.content) if x.type=="declaration"}
                    if "font-family" not in d or "src" not in d:
                        continue
                    family = tinycss2.serialize(d["font-family"]).strip().strip("'\"").lower()
                    faces.append((family,d["src"],base))
                elif rule.lower_at_keyword in ("media","supports","layer","container"):
                    inspect(tinycss2.parse_rule_list(rule.content,skip_whitespace=True,skip_comments=True),base)

    for body, base in sheets:
        rules = tinycss2.parse_stylesheet_bytes(body,skip_comments=True,skip_whitespace=True)[0]
        inspect(rules,base)
    for node in document.xpath("//*[@style]"):
        value = node.get("style","").lower()
        if "font" in value:
            used.add(value)
            uncertain |= "var(" in value
    result = []
    for family, tokens, base in faces:
        if not uncertain and not any(family in value for value in used):
            continue
        # Choose the first supported source, matching the usual @font-face
        # fallback order. Actual rendering still handles remaining alternatives.
        groups = [[]]
        for token in tokens:
            if token.type == "literal" and token.value == ",":
                groups.append([])
            else:
                groups[-1].append(token)
        for group in groups:
            formats = [tinycss2.serialize(t.arguments).strip().strip("'\"").lower()
                       for t in group if t.type=="function" and t.lower_name=="format"]
            if formats and formats[0] not in ("woff","woff2","truetype","opentype"):
                continue
            for t in group:
                value = t.value if t.type=="url" else (
                    tinycss2.serialize(t.arguments).strip().strip("'\"")
                    if t.type=="function" and t.lower_name=="url" else None)
                if value and not value.startswith("data:"):
                    result.append(urljoin(base,value))
                    break
            else:
                continue
            break
    return list(dict.fromkeys(result))

def optional_stylesheet(url):
    path = urlsplit(url).path.lower()
    return "/font-awesome/" in path or "/fancybox/" in path

def unused_optional_stylesheets(sheets, documents):
    """Drop only known optional UI libraries proven irrelevant to every batch.

    Keep all ordinary author stylesheets. Unknown rules, imports and selector
    syntax are conservative fallbacks, not reasons to remove a rule.
    """
    wrappers = [w for doc in documents
                for w in cssselect2.ElementWrapper.from_html_root(doc).iter_subtree()]
    parsed = {url:tinycss2.parse_stylesheet_bytes(body,skip_comments=True,skip_whitespace=True)[0]
              for url,body in sheets.items()}

    def matched(rule):
        selector = tinycss2.serialize(rule.prelude)
        # WeasyPrint cannot render WebKit scrollbar pseudo-elements; test
        # their originating element anyway, so a relevant rule keeps the sheet.
        selector = re.sub(r"::-webkit-scrollbar(?:-track|-thumb)?\b", "", selector)
        try:
            return any(s.test(w) for s in cssselect2.compile_selector_list(selector) for w in wrappers)
        except cssselect2.SelectorError:
            return True

    def unused(rules, names):
        for rule in rules:
            if rule.type == "qualified-rule":
                if matched(rule):
                    return False
            elif rule.type == "at-rule" and rule.content is not None:
                kind = rule.lower_at_keyword
                if kind == "font-face":
                    family = [d for d in tinycss2.parse_declaration_list(rule.content)
                              if d.type=="declaration" and d.lower_name=="font-family"]
                    if len(family)!=1:
                        return False
                    names.add(tinycss2.serialize(family[0].value).strip().strip("'\"").casefold())
                elif kind in ("keyframes","-webkit-keyframes","-moz-keyframes","-o-keyframes"):
                    names.add(tinycss2.serialize(rule.prelude).strip().strip("'\"").casefold())
                elif kind in ("media","supports"):
                    if not unused(tinycss2.parse_rule_list(rule.content,skip_comments=True,skip_whitespace=True),names):
                        return False
                else:
                    return False
            else:
                return False
        return True

    def referenced(rules,names):
        for rule in rules:
            if rule.type=="qualified-rule":
                content=tinycss2.serialize(rule.content).casefold()
                if any(name in content for name in names) and matched(rule):
                    return True
                # Variables can hide a global dependency.
                if "--" in content and any(name in content for name in names):
                    return True
            elif rule.type=="at-rule":
                kind=rule.lower_at_keyword
                if kind=="import":
                    return True
                if rule.content is not None:
                    if kind in ("media","supports","layer","container"):
                        if referenced(tinycss2.parse_rule_list(rule.content,skip_comments=True,skip_whitespace=True),names):
                            return True
                    elif any(name in tinycss2.serialize(rule.content).casefold() for name in names):
                        return True
            elif rule.type=="error":
                return True
        return False

    skipped=set()
    for address,rules in parsed.items():
        if not optional_stylesheet(address):
            continue
        names=set()
        if not unused(rules,names):
            continue
        if names and any(referenced(other,names) for url,other in parsed.items() if url!=address):
            continue
        if names and any(any(name in (node.get("style") or "").casefold() for name in names)
                         for doc in documents for node in doc.xpath("//*[@style]")):
            continue
        skipped.add(address)
    return skipped
