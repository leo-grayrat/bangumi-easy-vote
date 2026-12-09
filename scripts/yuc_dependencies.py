"""Select YUC's card resources; leave author CSS interpretation to WeasyPrint."""
from urllib.parse import urljoin, urlsplit
from email.message import Message
import re

import tinycss2
from weasyprint.css.media_queries import evaluate_media_query, parse_media_query

UI_LIBRARIES = {
    "/lib/font-awesome/css/font-awesome.min.css",
    "/lib/fancybox/source/jquery.fancybox.min.css",
}

def stylesheet_urls(doc):
    return list(dict.fromkeys(node.get("href") for node in doc.xpath("//link[@href]")
                             if node.get("href","").strip()
                             and "stylesheet" in (node.get("rel") or "").lower().split()
                             and "alternate" not in (node.get("rel") or "").lower().split()
                             and node.get("type","text/css").split(";",1)[0].strip()=="text/css"
                             and evaluate_media_query([m.strip() for m in
                                 (node.get("media","").strip() or "all").split(",")],"screen")))

def media_type(content_type):
    return content_type.split(";",1)[0].strip().lower()

def css_encoding(content_type):
    message = Message()
    message["Content-Type"] = content_type or "text/css"
    return message.get_param("charset")

def select_stylesheets(doc, pairs):
    """Recognize the observed YUC template, not arbitrary CSS selector semantics.

    Keep both UI libraries if another stylesheet or unfamiliar markup is present.
    All retained sheets are downloaded from their original URLs.
    """
    addresses = stylesheet_urls(doc)
    def known(address):
        u = urlsplit(address)
        return ((u.hostname == "yuc.wiki" and (u.path == "/css/main.css" or u.path in UI_LIBRARIES))
                or (u.hostname == "fonts.loli.net" and u.path == "/css"))
    if not pairs or not all(map(known,addresses)):
        return set()
    # Restrict skipping to the observed markup and absence of UI library hooks.
    for pair in pairs:
        for node in pair.iter():
            if not isinstance(node.tag,str):
                continue
            if node.tag not in {"div","img","table","tbody","thead","tfoot","tr","td","th","p","br","a","font","span"}:
                return set()
            if any(re.search(r"(^|[\s_-])(fa|fancybox)([\s_-]|$)",v,re.I)
                   or "fontawesome" in v.casefold() or "font awesome" in v.casefold()
                   for k,v in node.attrib.items() if k in {"class","id","style","rel"} or k.startswith("data-")):
                return set()
            if any(k.startswith("data-fancybox") for k in node.attrib):
                return set()
    for node in doc.xpath("//style"):
        if re.search(r"font[\s_-]*awesome|\.fa(?:\W|$)|fancybox|@import",node.text or "",re.I):
            return set()
    skipped = {address for address in addresses if urlsplit(address).hostname == "yuc.wiki"
               and urlsplit(address).path in UI_LIBRARIES}
    for node in doc.xpath("//link[@href]"):
        if node.get("href") in skipped:
            node.drop_tree()
    return skipped

def font_urls(sheets):
    """Prefetch the first supported URL of each face in the retained stylesheets.

    No selector analysis; WeasyPrint handles imports, fallback and the cascade.
    """
    result = []
    def inspect(rules,base):
        for rule in rules:
            if rule.type != "at-rule" or rule.content is None:
                continue
            if rule.lower_at_keyword == "media":
                media = parse_media_query(rule.prelude)
                if media is None or not evaluate_media_query(media,"screen"):
                    continue
            if rule.lower_at_keyword in ("media","supports","layer","container"):
                inspect(tinycss2.parse_rule_list(rule.content,skip_whitespace=True,skip_comments=True),base)
            if rule.lower_at_keyword != "font-face":
                continue
            for d in tinycss2.parse_declaration_list(rule.content,skip_whitespace=True,skip_comments=True):
                if d.type != "declaration" or d.lower_name != "src":
                    continue
                groups = [[]]
                for t in d.value:
                    if t.type == "literal" and t.value == ",":
                        groups.append([])
                    else:
                        groups[-1].append(t)
                for group in groups:
                    formats = [tinycss2.serialize(t.arguments).strip().strip("'\"").lower()
                               for t in group if t.type=="function" and t.lower_name=="format"]
                    if formats and formats[0] not in ("woff","woff2","truetype","opentype"):
                        continue
                    values = [t.value if t.type=="url" else tinycss2.serialize(t.arguments).strip().strip("'\"")
                              for t in group if t.type=="url" or (t.type=="function" and t.lower_name=="url")]
                    if values and not values[0].startswith("data:"):
                        result.append(urljoin(base,values[0]))
                        break
    for body,base,encoding in sheets:
        inspect(tinycss2.parse_stylesheet_bytes(body,protocol_encoding=encoding,
                    skip_comments=True,skip_whitespace=True)[0],base)
    return list(dict.fromkeys(result))
