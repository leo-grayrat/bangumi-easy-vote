"""Create unpublished WJX survey drafts with native image uploads and readback checks."""
import base64
import html
from html.parser import HTMLParser
from io import BytesIO
import json
import os
import re
import time
import urllib.parse
import uuid

from PIL import Image
import requests

import http_client
from local_store import RevisionConflict, revision
import questionnaire_store as questionnaire

ACTION_GET_SURVEY = "1000001"
ACTION_LIST_SURVEYS = "1000002"
ACTION_UPLOAD_FILE = "1000104"
ACTION_CREATE_SURVEY = "1000106"

DEFAULT_BASE_URL = "https://www.wjx.cn"
MAX_WJX_IMAGE_BYTES = 4 * 1024 * 1024
MAX_JSONL_BYTES = 1_000_000
MAX_API_RESPONSE_BYTES = 8 * 1024 * 1024
UPLOAD_TIMEOUT = (10, 45)
CREATE_TIMEOUT = (10, 120)
QUERY_TIMEOUT = (10, 25)

NATIVE_UPLOAD_FORMATS = {
    "PNG": (".png", "image/png"),
    "JPEG": (".jpg", "image/jpeg"),
    "GIF": (".gif", "image/gif"),
    "BMP": (".bmp", "image/bmp"),
    "WEBP": (".webp", "image/webp"),
}
ALLOWED_WJX_IMAGE_HOST = re.compile(
    r"^(?:[a-z0-9-]+\.)*(?:paperol\.cn|wjx\.cn|wjx\.com|wjx\.top|sojump\.com)$",
    re.I,
)
ALLOWED_FILL_PATH = re.compile(r"^/(?:vm|m|jq)/([A-Za-z0-9_-]+)\.aspx(?:[?#].*)?$")


class WjxStageError(ValueError):
    """Structured failure carrying stage and anime entry attribution."""

    def __init__(
        self,
        stage,
        message,
        *,
        entry_id="",
        ordinal=None,
        anime_title="",
        vid=None,
        edit_url="",
    ):
        super().__init__(message)
        self.stage = stage
        self.entry_id = entry_id
        self.ordinal = ordinal
        self.anime_title = anime_title
        self.vid = vid
        self.edit_url = edit_url

    def to_event(self):
        event = {"type": "error", "stage": self.stage, "message": str(self)}
        if self.entry_id:
            event["entryId"] = self.entry_id
        if self.ordinal is not None:
            event["ordinal"] = self.ordinal
        if self.anime_title:
            event["animeTitle"] = self.anime_title
        if self.vid is not None:
            event["vid"] = self.vid
        if self.edit_url:
            event["editUrl"] = self.edit_url
        return event


class _AmbiguousTransportError(RuntimeError):
    """Raised when an unsafe write request fails with an unknown server outcome."""


class _ImgParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.sources = []

    def handle_starttag(self, tag, attrs):
        if tag.lower() == "img":
            src = dict(attrs).get("src")
            if src is not None:
                self.sources.append(src)


def load_validated_project(root, project_id, expected_revision, plan):
    """Accept the frontend's expanded questions; validate shape and saved asset ownership."""
    project_id = questionnaire.valid_project_id(project_id)
    project = questionnaire.load_project(root, project_id)
    if project is None:
        raise ValueError("未找到已保存的本地问卷项目，请先保存项目。")
    if revision(project) != expected_revision:
        raise RevisionConflict("问卷已在其他页面修改，请刷新页面后重试。")
    template = project.get("questionTemplate") or {}
    qtype = template.get("type")
    if project.get("platform") != "wjx" or template.get("expansion") != "perAnime" or qtype not in ("single", "scale"):
        raise ValueError("带图草稿仅支持问卷星逐部单选题与量表题。")
    if not isinstance(plan, dict) or not isinstance(plan.get("title"), str) or not plan["title"].strip() or not isinstance(plan.get("description"), str):
        raise ValueError("问卷草稿信息无效。")
    questions = plan.get("questions")
    entries = project["entries"]
    if not isinstance(questions, list) or not questions or len(questions) != len(entries):
        raise ValueError("生成题目与已保存项目条目数量不一致。")
    for ordinal, (question, entry) in enumerate(zip(questions, entries), 1):
        if not isinstance(question, dict) or question.get("ordinal") != ordinal or question.get("entryId") != entry.get("id") or question.get("type") != qtype:
            raise ValueError(f"第 {ordinal} 题与已保存项目不一致。")
        asset_id = question.get("assetId")
        if not isinstance(asset_id, str) or asset_id != entry.get("selectedAssetId", "") or (asset_id and asset_id not in (entry.get("visualAssetId"), entry.get("infoCardAssetId"))):
            raise ValueError(f"第 {ordinal} 题配图与已保存项目不一致。")
        if not isinstance(question.get("prompt"), str) or not question["prompt"].strip() or not isinstance(question.get("animeTitle"), str):
            raise ValueError(f"第 {ordinal} 题题干无效。")
        if qtype == "single":
            options = question.get("options")
            if not isinstance(options, list) or len(options) < 2 or any(not isinstance(x, str) or not x.strip() for x in options):
                raise ValueError(f"第 {ordinal} 题选项无效。")
        else:
            scale = question.get("scale")
            if not isinstance(scale, dict) or type(scale.get("min")) is not int or type(scale.get("max")) is not int or not 2 <= scale["max"] - scale["min"] + 1 <= 100:
                raise ValueError(f"第 {ordinal} 题量表刻度无效。")
            if any(not isinstance(scale.get(k, ""), str) for k in ("minLabel", "maxLabel")):
                raise ValueError(f"第 {ordinal} 题量表标签无效。")
    return project_id, project, plan


def credential(value):
    raw = str(value or os.environ.get("WJX_API_KEY") or "").strip()
    raw = re.sub(r"^Bearer\s+", "", raw, flags=re.I).strip()
    if not raw:
        raise WjxStageError(
            "auth-preflight",
            "缺少问卷星 API Key，请在“问卷星带图草稿”中填写或配置环境变量 WJX_API_KEY。",
        )
    return raw


def _base_url():
    raw = str(os.environ.get("WJX_BASE_URL") or DEFAULT_BASE_URL).strip().rstrip("/")
    parsed = urllib.parse.urlsplit(raw)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return DEFAULT_BASE_URL
    return f"{parsed.scheme}://{parsed.netloc}"


def api_url():
    explicit = str(os.environ.get("WJX_API_URL") or "").strip()
    return explicit or f"{_base_url()}/openapi/default.aspx"


def edit_questionnaire_url(vid):
    explicit = str(os.environ.get("WJX_SURVEY_EDIT_URL") or "").strip()
    base = explicit or f"{_base_url()}/newwjx/design/editquestionnaire.aspx"
    separator = "&" if "?" in base else "?"
    return f"{base}{separator}activity={int(vid)}"


def _redact(message, token):
    text = str(message or "").strip()
    if token:
        text = text.replace(token, "[已隐藏]")
    text = re.sub(r"Bearer\s+\S+", "Bearer [已隐藏]", text, flags=re.I)
    return " ".join(text.split())[:200] or "未返回具体原因"


def post_wjx_action(action, token, params=None, *, timeout=QUERY_TIMEOUT, retries=0):
    """Call WJX OpenAPI action via POST JSON without leaking credentials."""
    payload = {"action": str(action), **(params or {})}
    trace_id = uuid.uuid4().hex
    target = api_url()
    separator = "&" if "?" in target else "?"
    url = f"{target}{separator}traceid={trace_id}&action={urllib.parse.quote(str(action))}"
    body_bytes = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "Authorization": f"Bearer {token}",
        "X-WJX-Client": "bangumi-easy-vote",
    }

    attempt = 0
    while True:
        try:
            with http_client.session() as session:
                session.cookies.clear()
                prepared = session.prepare_request(
                    requests.Request("POST", url, data=body_bytes, headers=headers)
                )
                opts = http_client.options(prepared.url)
                opts["timeout"] = timeout
                adapter = session.get_adapter(prepared.url)
                with adapter.send(prepared, **opts) as response:
                    status = response.status_code
                    if status in http_client.RETRYABLE_STATUS and attempt < retries:
                        attempt += 1
                        time.sleep(0.35 * attempt)
                        continue
                    if 400 <= status < 500 and status != 429:
                        return False, None, f"HTTP {status}"
                    if not 200 <= status < 300:
                        raise _AmbiguousTransportError(f"问卷星服务响应异常（HTTP {status}）")
                    raw = b"".join(http_client.bounded_blocks(response, MAX_API_RESPONSE_BYTES))
        except (requests.Timeout, requests.ConnectionError) as error:
            if attempt < retries:
                attempt += 1
                time.sleep(0.35 * attempt)
                continue
            raise _AmbiguousTransportError("请求问卷星接口超时或网络连接中断") from error
        except (requests.RequestException, ValueError) as error:
            raise _AmbiguousTransportError("问卷星网络请求或响应读取失败") from error

        try:
            parsed = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            raise _AmbiguousTransportError("问卷星返回了无法解析的响应内容") from error

        if not isinstance(parsed, dict) or not isinstance(parsed.get("result"), bool):
            raise _AmbiguousTransportError("问卷星响应结构异常")

        if parsed["result"] is False:
            return False, None, _redact(parsed.get("errormsg"), token)
        return True, parsed.get("data"), ""


def prepare_upload_image(root, project_id, question):
    """Read entry's selected asset and ensure WJX-compatible format and <= 4 MB size."""
    asset_id = question["assetId"]
    ordinal = question["ordinal"]
    title = question["animeTitle"]
    entry_id = question["entryId"]
    try:
        path = questionnaire.asset_path(root, project_id, asset_id)
    except ValueError as error:
        raise WjxStageError(
            "asset-prepare",
            f"第 {ordinal} 题《{title}》的配图标识无效：{error}",
            entry_id=entry_id,
            ordinal=ordinal,
            anime_title=title,
        ) from None

    if not path.is_file():
        raise WjxStageError(
            "asset-prepare",
            f"第 {ordinal} 题《{title}》所选配图文件不存在，请在图片页重新获取或上传。",
            entry_id=entry_id,
            ordinal=ordinal,
            anime_title=title,
        )

    try:
        raw = path.read_bytes()
        with Image.open(BytesIO(raw)) as img:
            fmt = (img.format or "").upper()
            img.load()
            converted = img.copy()
    except (OSError, SyntaxError, Image.DecompressionBombError):
        raise WjxStageError(
            "asset-prepare",
            f"第 {ordinal} 题《{title}》的配图文件已损坏或无法解码。",
            entry_id=entry_id,
            ordinal=ordinal,
            anime_title=title,
        ) from None

    if fmt in NATIVE_UPLOAD_FORMATS and 0 < len(raw) <= MAX_WJX_IMAGE_BYTES:
        ext, _ = NATIVE_UPLOAD_FORMATS[fmt]
        return f"q{ordinal:02d}-{asset_id[:12]}{ext}", raw

    # Transcode unsupported formats (such as AVIF/ICO) or oversize images into <= 4 MB.
    candidates = []
    has_alpha = converted.mode in ("RGBA", "LA") or (
        converted.mode == "P" and "transparency" in converted.info
    )
    if has_alpha:
        buf = BytesIO()
        converted.save(buf, format="PNG", optimize=True)
        if buf.tell() <= MAX_WJX_IMAGE_BYTES:
            return f"q{ordinal:02d}-{asset_id[:12]}.png", buf.getvalue()

    rgb = converted.convert("RGBA") if has_alpha else converted.convert("RGB")
    if has_alpha:
        background = Image.new("RGB", rgb.size, (255, 255, 255))
        background.paste(rgb, mask=rgb.split()[3])
        rgb = background

    working = rgb
    for scale_limit in (None, 1920, 1440):
        if scale_limit is not None and max(working.size) > scale_limit:
            working = rgb.copy()
            working.thumbnail((scale_limit, scale_limit), Image.Resampling.LANCZOS)
        for quality in (90, 82, 72):
            buf = BytesIO()
            working.save(buf, format="JPEG", quality=quality, optimize=True)
            data = buf.getvalue()
            if len(data) <= MAX_WJX_IMAGE_BYTES:
                return f"q{ordinal:02d}-{asset_id[:12]}.jpg", data
            candidates.append(len(data))

    raise WjxStageError(
        "asset-prepare",
        f"第 {ordinal} 题《{title}》的配图过大，压缩后仍超过问卷星 4 MB 限制，请更换图片。",
        entry_id=entry_id,
        ordinal=ordinal,
        anime_title=title,
    )


def _walk_values(value):
    yield value
    if isinstance(value, dict):
        for child in value.values():
            yield from _walk_values(child)
    elif isinstance(value, list):
        for child in value:
            yield from _walk_values(child)


def extract_uploaded_image_url(uploaded_data):
    for item in _walk_values(uploaded_data):
        if not isinstance(item, str) or not item.startswith(("https://", "http://", "//")):
            continue
        address = urllib.parse.urljoin("https://www.wjx.cn/", item.strip())
        parsed = urllib.parse.urlsplit(address)
        host = (parsed.hostname or "").lower()
        if host and not parsed.username and not parsed.password and ALLOWED_WJX_IMAGE_HOST.match(host):
            return parsed._replace(scheme="https").geturl()
    return None


def _extract_numeric_vid(value):
    if isinstance(value, int) and not isinstance(value, bool) and value > 0:
        return value
    if isinstance(value, str) and re.fullmatch(r"[1-9][0-9]*", value.strip()):
        return int(value.strip())
    for item in _walk_values(value):
        if not isinstance(item, dict):
            continue
        for key in ("vid", "activity", "activityid", "activity_id", "id"):
            raw = item.get(key)
            if isinstance(raw, int) and not isinstance(raw, bool) and raw > 0:
                return raw
            if isinstance(raw, str) and re.fullmatch(r"[1-9][0-9]*", raw.strip()):
                return int(raw.strip())
    return None


def _extract_survey_records(listing_data):
    records = {}
    for item in _walk_values(listing_data):
        if not isinstance(item, dict):
            continue
        vid = None
        for key in ("vid", "activity", "activityid", "activity_id"):
            raw = item.get(key)
            if isinstance(raw, int) and not isinstance(raw, bool) and raw > 0:
                vid = raw
                break
            if isinstance(raw, str) and re.fullmatch(r"[1-9][0-9]*", raw.strip()):
                vid = int(raw.strip())
                break
        title = item.get("title") or item.get("name") or item.get("activityname")
        if vid and isinstance(title, str):
            records[vid] = item
    return records


def list_matching_draft_records(token, expected_title):
    ok, data, error = post_wjx_action(
        ACTION_LIST_SURVEYS,
        token,
        {"page_index": 1, "page_size": 100, "status": 0, "name_like": expected_title},
        timeout=QUERY_TIMEOUT,
        retries=1,
    )
    if not ok:
        return False, {}, error
    records = {
        vid: row
        for vid, row in _extract_survey_records(data).items()
        if (row.get("title") or row.get("name") or row.get("activityname")) == expected_title
        and str(row.get("status")) == "0"
    }
    return True, records, ""


def extract_verified_fill_url(vid, *sources):
    """Build fill preview URL only when server provides a verified non-numeric short sid."""
    vid_text = str(vid)
    for source in sources:
        for item in _walk_values(source):
            if not isinstance(item, dict):
                continue
            direct = str(item.get("fill_url") or "").strip()
            if direct.startswith(("https://", "http://")):
                parsed_direct = urllib.parse.urlsplit(direct)
                match_direct = ALLOWED_FILL_PATH.match(parsed_direct.path)
                if match_direct and not match_direct.group(1).isdigit() and match_direct.group(1) != vid_text:
                    return direct
            sid = str(item.get("sid") or "").strip()
            domain = str(item.get("activity_domain") or "").strip()
            path = str(item.get("pc_path") or item.get("mobile_path") or "").strip()
            if not sid or sid.isdigit() or sid == vid_text:
                continue
            if not domain.startswith(("https://", "http://")) or not path:
                continue
            match = ALLOWED_FILL_PATH.match(path)
            if match and match.group(1) == sid:
                return urllib.parse.urljoin(domain.rstrip("/") + "/", path.lstrip("/"))
    return None


def build_question_html_title(prompt_text, image_url=""):
    escaped_prompt = html.escape(prompt_text, quote=False)
    if not image_url:
        return escaped_prompt
    escaped_url = html.escape(image_url, quote=True)
    return f'{escaped_prompt}<br><img src="{escaped_url}">'


def build_survey_jsonl(plan, uploaded_by_asset):
    metadata = {
        "qtype": "问卷基础信息",
        "title": plan["title"],
        "atype": 1,
    }
    if plan["description"]:
        metadata["introduction"] = plan["description"]

    rows = [metadata]
    expected_images = []
    for question in plan["questions"]:
        asset_id = question["assetId"]
        image_url = uploaded_by_asset.get(asset_id, "") if asset_id else ""
        expected_images.append(image_url)
        q_title = build_question_html_title(question["prompt"], image_url)
        if question["type"] == "single":
            rows.append(
                {
                    "qtype": "单选",
                    "title": q_title,
                    "select": list(question["options"]),
                    "requir": True,
                }
            )
        else:
            row = {
                "qtype": "量表题",
                "title": q_title,
                "select": [
                    str(score)
                    for score in range(question["scale"]["min"], question["scale"]["max"] + 1)
                ],
                "requir": True,
            }
            if question["scale"].get("minLabel"):
                row["minvaluetext"] = question["scale"]["minLabel"]
            if question["scale"].get("maxLabel"):
                row["maxvaluetext"] = question["scale"]["maxLabel"]
            rows.append(row)

    jsonl_text = "\n".join(json.dumps(row, ensure_ascii=False) for row in rows)
    if len(jsonl_text.encode("utf-8")) > MAX_JSONL_BYTES:
        raise WjxStageError("survey-create", "生成的问卷数据超过问卷星 1 MB 上限，请缩减题目数量。")
    return rows, expected_images, jsonl_text


class _TitleParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []

    def handle_data(self, data):
        self.parts.append(data)

    def handle_starttag(self, tag, attrs):
        if tag in ("br", "p", "div"):
            self.parts.append(" ")

    def handle_endtag(self, tag):
        if tag in ("p", "div"):
            self.parts.append(" ")


def _extract_img_sources(html_fragment):
    parser = _ImgParser()
    parser.feed(str(html_fragment or ""))
    return parser.sources


def verify_created_draft(vid, detail_data, plan, rows, expected_images):
    edit_url = edit_questionnaire_url(vid)
    if not isinstance(detail_data, dict):
        raise WjxStageError(
            "readback-verify",
            f"草稿 #{vid} 读回数据格式异常，请打开问卷星后台核对。",
            vid=vid,
            edit_url=edit_url,
        )

    actual_title = str(detail_data.get("title") or "").strip()
    if actual_title != plan["title"]:
        raise WjxStageError(
            "readback-verify",
            f"草稿 #{vid} 读回标题与提交不一致（实际：{actual_title}）。",
            vid=vid,
            edit_url=edit_url,
        )

    raw_status = detail_data.get("status")
    status_int = int(raw_status) if str(raw_status).isdigit() else -1
    if status_int != 0:
        raise WjxStageError(
            "readback-verify",
            f"草稿 #{vid} 状态异常（status={raw_status}），预期为未发布状态。",
            vid=vid,
            edit_url=edit_url,
        )

    raw_questions = detail_data.get("questions")
    if not isinstance(raw_questions, list):
        raise WjxStageError(
            "readback-verify",
            f"草稿 #{vid} 未读回题目列表，请打开问卷星后台核对。",
            vid=vid,
            edit_url=edit_url,
        )

    # Filter out non-question scaffolding (q_type 1=page cut, 2=paragraph) if present.
    actual_questions = [
        q for q in raw_questions if isinstance(q, dict) and q.get("q_type") not in (1, 2)
    ]
    expected_rows = rows[1:]
    if len(actual_questions) != len(expected_rows):
        raise WjxStageError(
            "readback-verify",
            f"草稿 #{vid} 读回题数不匹配：预期 {len(expected_rows)} 题，实际读回 {len(actual_questions)} 题。",
            vid=vid,
            edit_url=edit_url,
        )

    for index, (question, expected_row, actual_q, expected_img) in enumerate(
        zip(plan["questions"], expected_rows, actual_questions, expected_images),
        start=1,
    ):
        anime_title = question["animeTitle"]
        entry_id = question["entryId"]
        q_type = actual_q.get("q_type")
        q_subtype = actual_q.get("q_subtype")
        expected_subtype = 3 if expected_row["qtype"] == "单选" else 302
        if str(q_type) != "3":
            raise WjxStageError(
                "readback-verify",
                f"草稿 #{vid} 第 {index} 题《{anime_title}》读回题型代码不匹配（q_type={q_type}）。",
                entry_id=entry_id,
                ordinal=index,
                anime_title=anime_title,
                vid=vid,
                edit_url=edit_url,
            )
        if str(q_subtype) != str(expected_subtype):
            raise WjxStageError(
                "readback-verify",
                f"草稿 #{vid} 第 {index} 题《{anime_title}》读回子题型不匹配（q_subtype={q_subtype}）。",
                entry_id=entry_id,
                ordinal=index,
                anime_title=anime_title,
                vid=vid,
                edit_url=edit_url,
            )

        items = actual_q.get("items")
        if not isinstance(items, list):
            raise WjxStageError(
                "readback-verify",
                f"草稿 #{vid} 第 {index} 题《{anime_title}》未读回选项明细。",
                entry_id=entry_id,
                ordinal=index,
                anime_title=anime_title,
                vid=vid,
                edit_url=edit_url,
            )
        actual_options = [str(item.get("item_title") or "") for item in items if isinstance(item, dict)]
        if actual_options != expected_row["select"]:
            raise WjxStageError(
                "readback-verify",
                f"草稿 #{vid} 第 {index} 题《{anime_title}》读回选项或顺序与模板不一致。",
                entry_id=entry_id,
                ordinal=index,
                anime_title=anime_title,
                vid=vid,
                edit_url=edit_url,
            )

        parser = _TitleParser()
        parser.feed(str(actual_q.get("q_title") or ""))
        def normalized(text):
            return " ".join(text.split())
        if normalized("".join(parser.parts)) != normalized(question["prompt"]):
            raise WjxStageError("readback-verify", f"草稿 #{vid} 第 {index} 题《{anime_title}》题干或顺序不一致。",
                                entry_id=entry_id, ordinal=index, anime_title=anime_title, vid=vid, edit_url=edit_url)
        if actual_q.get("is_requir") is not True:
            raise WjxStageError("readback-verify", f"草稿 #{vid} 第 {index} 题必答设置未能核实。",
                                entry_id=entry_id, ordinal=index, anime_title=anime_title, vid=vid, edit_url=edit_url)
        for submitted, returned in (("minvaluetext","min_value_text"), ("maxvaluetext","max_value_text")):
            if submitted in expected_row and normalized(str(actual_q.get(returned) or "")) != normalized(expected_row[submitted]):
                raise WjxStageError("readback-verify", f"草稿 #{vid} 第 {index} 题量表端点标签不一致或未返回。",
                                    entry_id=entry_id, ordinal=index, anime_title=anime_title, vid=vid, edit_url=edit_url)
        actual_imgs = _extract_img_sources(actual_q.get("q_title") or "")
        if expected_img:
            if actual_imgs != [expected_img]:
                raise WjxStageError(
                    "readback-verify",
                    f"草稿 #{vid} 第 {index} 题《{anime_title}》题干配图未能原样读回或发生错配。",
                    entry_id=entry_id,
                    ordinal=index,
                    anime_title=anime_title,
                    vid=vid,
                    edit_url=edit_url,
                )
        elif actual_imgs:
            raise WjxStageError(
                "readback-verify",
                f"草稿 #{vid} 第 {index} 题《{anime_title}》未设置配图却读回了图片标签。",
                entry_id=entry_id,
                ordinal=index,
                anime_title=anime_title,
                vid=vid,
                edit_url=edit_url,
            )

    return status_int


def _reconcile_ambiguous_create(token, title, before_vids, transport_note):
    """Check account drafts via 1000002 before letting user retry an uncertain 1000106 write."""
    for attempt in range(2):
        if attempt > 0:
            time.sleep(1.0)
        try:
            ok, after_records, _ = list_matching_draft_records(token, title)
        except _AmbiguousTransportError:
            ok, after_records = False, {}
        if not ok:
            continue
        new_vids = sorted(set(after_records) - set(before_vids))
        if len(new_vids) == 1:
            vid = new_vids[0]
            return vid, after_records[vid]
        if len(new_vids) > 1:
            raise WjxStageError(
                "ambiguous-create",
                f"{transport_note}；后台同时出现了多份同名草稿，请先在问卷星后台确认后再决定是否重试。",
            )
    raise WjxStageError(
        "ambiguous-create",
        f"{transport_note}；尚无法确认草稿是否已创建，请先在问卷星后台检查《{title}》，不要直接重复生成。",
    )


def create_draft_events(root, project_id, plan, raw_credential):
    """Yield NDJSON progress dicts for image upload, survey creation and readback verification."""
    token = credential(raw_credential)
    questions = plan["questions"]
    image_questions = [q for q in questions if q["assetId"]]

    # Check local paths before any remote request, then decode and upload one image at a time.
    asset_ids = set()
    for question in image_questions:
        asset_id = question["assetId"]
        if asset_id not in asset_ids:
            path = questionnaire.asset_path(root, project_id, asset_id)
            if not path.is_file():
                raise WjxStageError("asset-prepare", f'第 {question["ordinal"]} 题《{question["animeTitle"]}》所选配图文件不存在。',
                                    entry_id=question["entryId"], ordinal=question["ordinal"], anime_title=question["animeTitle"])
            asset_ids.add(asset_id)

    # 2. Pre-flight auth check + snapshot existing same-title drafts (fast fail on bad API key).
    try:
        ok, before_records, auth_error = list_matching_draft_records(token, plan["title"])
    except _AmbiguousTransportError as error:
        raise WjxStageError("auth-preflight", f"连接问卷星开放接口失败：{error}。") from None
    if not ok:
        raise WjxStageError("auth-preflight", f"问卷星鉴权或列表预检失败：{auth_error}。")
    before_vids = set(before_records)

    yield {
        "type": "preflight",
        "totalQuestions": len(questions),
        "imageCount": len(image_questions),
        "uniqueImageCount": len(asset_ids),
    }

    # 3. Upload images sequentially via 1000104 (deduplicating identical asset hashes).
    uploaded_by_asset = {}
    total_images = len(image_questions)
    for img_index, question in enumerate(image_questions, start=1):
        asset_id = question["assetId"]
        ordinal = question["ordinal"]
        anime_title = question["animeTitle"]
        entry_id = question["entryId"]
        yield {
            "type": "upload-start",
            "index": img_index,
            "total": total_images,
            "ordinal": ordinal,
            "entryId": entry_id,
            "animeTitle": anime_title,
        }
        if asset_id not in uploaded_by_asset:
            file_name, file_bytes = prepare_upload_image(root, project_id, question)
            encoded = base64.b64encode(file_bytes).decode("ascii")
            try:
                ok, uploaded_data, upload_error = post_wjx_action(
                    ACTION_UPLOAD_FILE,
                    token,
                    {"file_name": file_name, "file": encoded},
                    timeout=UPLOAD_TIMEOUT,
                    retries=0,
                )
            except _AmbiguousTransportError as error:
                raise WjxStageError(
                    "image-upload",
                    f"第 {ordinal} 题《{anime_title}》配图上传中断：{error}（未创建草稿）。",
                    entry_id=entry_id,
                    ordinal=ordinal,
                    anime_title=anime_title,
                ) from None
            if not ok:
                raise WjxStageError(
                    "image-upload",
                    f"第 {ordinal} 题《{anime_title}》配图上传被拒绝：{upload_error}（未创建草稿）。",
                    entry_id=entry_id,
                    ordinal=ordinal,
                    anime_title=anime_title,
                )
            uploaded_url = extract_uploaded_image_url(uploaded_data)
            if not uploaded_url:
                raise WjxStageError(
                    "image-upload",
                    f"第 {ordinal} 题《{anime_title}》上传后未返回有效的问卷星图片地址（未创建草稿）。",
                    entry_id=entry_id,
                    ordinal=ordinal,
                    anime_title=anime_title,
                )
            uploaded_by_asset[asset_id] = uploaded_url

        yield {
            "type": "upload-ok",
            "index": img_index,
            "total": total_images,
            "ordinal": ordinal,
            "entryId": entry_id,
            "animeTitle": anime_title,
        }

    # 4. Assemble JSONL and call 1000106 once with publish=False.
    rows, expected_images, jsonl_text = build_survey_jsonl(plan, uploaded_by_asset)
    yield {"type": "creating", "totalQuestions": len(questions)}

    created_data = None
    matched_record = None
    vid = None
    try:
        ok, created_data, create_error = post_wjx_action(
            ACTION_CREATE_SURVEY,
            token,
            {
                "title": plan["title"],
                "atype": 1,
                "desc": plan["description"],
                "publish": False,
                "surveydatajson": jsonl_text,
            },
            timeout=CREATE_TIMEOUT,
            retries=0,
        )
    except _AmbiguousTransportError as error:
        vid, matched_record = _reconcile_ambiguous_create(
            token, plan["title"], before_vids, str(error)
        )
    else:
        if not ok:
            raise WjxStageError(
                "survey-create",
                f"问卷星未能创建草稿：{create_error}（后台未生成草稿，修正后可重试）。",
            )
        vid = _extract_numeric_vid(created_data)
        if not vid:
            vid, matched_record = _reconcile_ambiguous_create(
                token,
                plan["title"],
                before_vids,
                "问卷星已返回创建成功，但响应中未直接包含问卷编号",
            )

    edit_url = edit_questionnaire_url(vid)
    yield {"type": "verifying", "vid": vid, "editUrl": edit_url}

    # 5. Read back full survey via 1000001 and verify count, order, options and image URLs.
    try:
        ok, detail_data, detail_error = post_wjx_action(
            ACTION_GET_SURVEY,
            token,
            {"vid": vid, "get_questions": True, "get_items": True},
            timeout=QUERY_TIMEOUT,
            retries=1,
        )
    except _AmbiguousTransportError as error:
        raise WjxStageError(
            "readback-verify",
            f"草稿 #{vid} 已提交，但读回校验请求失败：{error}。请打开问卷星后台核对题目与配图。",
            vid=vid,
            edit_url=edit_url,
        ) from None
    if not ok:
        raise WjxStageError(
            "readback-verify",
            f"草稿 #{vid} 已创建，但读取问卷详情失败：{detail_error}。请打开问卷星后台核对。",
            vid=vid,
            edit_url=edit_url,
        )

    status_int = verify_created_draft(vid, detail_data, plan, rows, expected_images)
    fill_url = extract_verified_fill_url(vid, created_data, matched_record, detail_data)

    yield {
        "type": "complete",
        "result": {
            "vid": vid,
            "title": plan["title"],
            "status": status_int,
            "questionCount": len(questions),
            "imageCount": len(image_questions),
            "uniqueImageCount": len(uploaded_by_asset),
            "editUrl": edit_url,
            "fillUrl": fill_url,
        },
    }
