"""Discover public stylesheet/font dependencies without changing author CSS."""
import cssselect2
import tinycss2
from urllib.parse import urljoin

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
