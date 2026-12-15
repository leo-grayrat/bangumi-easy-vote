"""Unit tests for WJX survey draft creation, slot attribution, error stages and readback verification."""
from io import BytesIO
import json
import pathlib
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

from PIL import Image

# Allow running standalone even if optional retry helper is absent in minimal environments.
if "tenacity" not in sys.modules:
    try:
        import tenacity  # noqa: F401
    except ModuleNotFoundError:
        stub = types.ModuleType("tenacity")
        stub.retry = lambda *a, **kw: (lambda fn: fn)
        stub.retry_if_exception_type = lambda *a, **kw: None
        stub.stop_after_attempt = lambda *a, **kw: None
        stub.wait_fixed = lambda *a, **kw: None
        sys.modules["tenacity"] = stub

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / "server"))
from local_store import RevisionConflict
import questionnaire_store as questionnaire
import wjx_client as wjx


def make_png(color="red", size=(16, 12)):
    stream = BytesIO()
    Image.new("RGB", size, color).save(stream, format="PNG")
    return stream.getvalue()


class WjxClientTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = pathlib.Path(self.tmp.name)

    def _save_sample_project(self, project_id="season", *, qtype="single", options=None):
        visual_a = questionnaire.save_asset(self.root, project_id, "image/png", make_png("red"))
        card_b = questionnaire.save_asset(self.root, project_id, "image/png", make_png("blue"))
        card_c = questionnaire.save_asset(self.root, project_id, "image/png", make_png("green"))
        switched_card = questionnaire.save_asset(self.root, project_id, "image/png", make_png("yellow"))

        project = {
            "id": project_id,
            "version": 2,
            "title": "动画投票",
            "description": "请按实际观看感受评分。",
            "platform": "wjx",
            "questionTemplate": {
                "expansion": "perAnime",
                "prompt": "{index}. 请为《{title}》评分",
                "type": qtype,
                "options": options or ["1", "2", "3", "4", "5", "未观看"],
                "scale": {"min": 1, "max": 5, "minLabel": "很差", "maxLabel": "神作"},
            },
            "entries": [
                {
                    "id": "e-visual",
                    "title": "A & B <第一季>",
                    "visualAssetId": visual_a["id"],
                    "infoCardAssetId": card_b["id"],
                    "selectedAssetId": visual_a["id"],
                },
                {
                    "id": "e-card",
                    "title": "资料卡作品",
                    "visualAssetId": "",
                    "infoCardAssetId": card_c["id"],
                    "selectedAssetId": card_c["id"],
                },
                {
                    "id": "e-switched",
                    "title": "切换过图片的作品",
                    "visualAssetId": visual_a["id"],
                    "infoCardAssetId": switched_card["id"],
                    "selectedAssetId": switched_card["id"],
                },
            ],
        }
        rev = questionnaire.save_project(self.root, project_id, project, None)
        return project, rev, {
            "visual_a": visual_a["id"],
            "card_b": card_b["id"],
            "card_c": card_c["id"],
            "switched_card": switched_card["id"],
        }

    def _plan(self, project):
        template = project["questionTemplate"]
        return {
            "title": project["title"], "description": project["description"],
            "questions": [
                {"ordinal": i, "entryId": entry["id"], "animeTitle": entry["title"],
                 "prompt": template["prompt"].replace("{index}", str(i)).replace("{title}", entry["title"]),
                 "type": template["type"], "options": template["options"], "scale": template["scale"],
                 "assetId": entry.get("selectedAssetId", "")}
                for i, entry in enumerate(project["entries"], 1)
            ],
        }

    def test_single_choice_with_unwatched_and_slot_selection_verified_end_to_end(self):
        project, rev, assets = self._save_sample_project(qtype="single")
        _, _, plan = wjx.load_validated_project(self.root, "season", rev, self._plan(project))
        self.assertEqual(
            [q["assetId"] for q in plan["questions"]],
            [assets["visual_a"], assets["card_c"], assets["switched_card"]],
        )

        uploaded_files = []
        created_calls = []

        def fake_post(action, token, params=None, **kwargs):
            self.assertEqual(token, "test-secret")
            if action == wjx.ACTION_LIST_SURVEYS:
                return True, {"activitys": {}}, ""
            if action == wjx.ACTION_UPLOAD_FILE:
                uploaded_files.append(params["file_name"])
                idx = len(uploaded_files)
                return True, {"url": f"http://pubnew.paperol.cn/test/img-{idx}.png"}, ""
            if action == wjx.ACTION_CREATE_SURVEY:
                created_calls.append(params)
                return True, {"vid": 88001, "sid": "88001", "pc_path": "/vm/88001.aspx"}, ""
            if action == wjx.ACTION_GET_SURVEY:
                rows = [json.loads(line) for line in created_calls[0]["surveydatajson"].splitlines()]
                return (
                    True,
                    {
                        "vid": 88001,
                        "title": "动画投票",
                        "status": 0,
                        "description": "请按实际观看感受评分。",
                        "questions": [
                            {
                                "q_index": i,
                                "q_type": 3,
                                "q_subtype": 3,
                                "is_requir": True,
                                "q_title": row["title"],
                                "items": [{"item_title": opt} for opt in row["select"]],
                            }
                            for i, row in enumerate(rows[1:], start=1)
                        ],
                    },
                    "",
                )
            raise AssertionError(f"Unexpected action {action}")

        with patch("wjx_client.post_wjx_action", side_effect=fake_post):
            events = list(wjx.create_draft_events(self.root, "season", plan, "Bearer test-secret"))

        self.assertEqual(len(uploaded_files), 3)
        self.assertEqual(len(created_calls), 1)
        sent = created_calls[0]
        self.assertIs(sent["publish"], False)
        self.assertEqual(sent["atype"], 1)

        jsonl_rows = [json.loads(line) for line in sent["surveydatajson"].splitlines()]
        # Force atype=1 inside metadata line even when title contains "投票".
        self.assertEqual(
            jsonl_rows[0],
            {
                "qtype": "问卷基础信息",
                "title": "动画投票",
                "atype": 1,
                "introduction": "请按实际观看感受评分。",
            },
        )
        self.assertEqual(
            jsonl_rows[1]["title"],
            '1. 请为《A &amp; B &lt;第一季&gt;》评分<br><img src="https://pubnew.paperol.cn/test/img-1.png">',
        )
        self.assertEqual(jsonl_rows[1]["select"], ["1", "2", "3", "4", "5", "未观看"])

        final = events[-1]
        self.assertEqual(final["type"], "complete")
        self.assertEqual(final["result"]["vid"], 88001)
        self.assertEqual(final["result"]["status"], 0)
        self.assertEqual(
            final["result"]["editUrl"],
            "https://www.wjx.cn/newwjx/design/editquestionnaire.aspx?activity=88001",
        )
        # Numeric sid matching vid must NEVER be returned as a verified public fillUrl.
        self.assertIsNone(final["result"]["fillUrl"])

    def test_scale_questions_preserve_endpoint_labels_and_deduplicate_identical_images(self):
        shared = questionnaire.save_asset(self.root, "scaleproj", "image/png", make_png("purple"))
        project = {
            "id": "scaleproj",
            "version": 2,
            "title": "2026年10月新番完结调查",
            "description": "",
            "platform": "wjx",
            "questionTemplate": {
                "expansion": "perAnime",
                "prompt": "请为《{title}》打分",
                "type": "scale",
                "options": ["推荐", "不推荐"],
                "scale": {"min": 1, "max": 10, "minLabel": "极差", "maxLabel": "满分"},
            },
            "entries": [
                {"id": "1", "title": "作品甲", "visualAssetId": shared["id"], "selectedAssetId": shared["id"]},
                {"id": "2", "title": "作品乙", "visualAssetId": shared["id"], "selectedAssetId": shared["id"]},
            ],
        }
        rev = questionnaire.save_project(self.root, "scaleproj", project, None)
        _, _, plan = wjx.load_validated_project(self.root, "scaleproj", rev, self._plan(project))

        upload_calls = 0
        sent_rows = []

        def fake_post(action, token, params=None, **kwargs):
            nonlocal upload_calls, sent_rows
            if action == wjx.ACTION_LIST_SURVEYS:
                return True, {"activitys": {}}, ""
            if action == wjx.ACTION_UPLOAD_FILE:
                upload_calls += 1
                return True, "https://pubnew.paperol.cn/u/shared.png", ""
            if action == wjx.ACTION_CREATE_SURVEY:
                sent_rows = [json.loads(x) for x in params["surveydatajson"].splitlines()]
                return (
                    True,
                    {
                        "vid": 99002,
                        "sid": "k9XzP",
                        "activity_domain": "https://www.wjx.cn",
                        "pc_path": "/vm/k9XzP.aspx",
                    },
                    "",
                )
            if action == wjx.ACTION_GET_SURVEY:
                return (
                    True,
                    {
                        "vid": 99002,
                        "title": "2026年10月新番完结调查",
                        "status": 0,
                        "questions": [
                            {
                                "q_index": i,
                                "q_type": 3,
                                "q_subtype": 302,
                                "is_requir": True,
                                "min_value_text": "极差", "max_value_text": "满分",
                                "q_title": row["title"],
                                "items": [{"item_title": s} for s in row["select"]],
                            }
                            for i, row in enumerate(sent_rows[1:], start=1)
                        ],
                    },
                    "",
                )
            raise AssertionError(action)

        with patch("wjx_client.post_wjx_action", side_effect=fake_post):
            events = list(wjx.create_draft_events(self.root, "scaleproj", plan, "key"))

        self.assertEqual(upload_calls, 1)
        self.assertEqual(sent_rows[1]["qtype"], "量表题")
        self.assertEqual(sent_rows[1]["select"], [str(i) for i in range(1, 11)])
        self.assertEqual(sent_rows[1]["minvaluetext"], "极差")
        self.assertEqual(sent_rows[1]["maxvaluetext"], "满分")
        self.assertEqual(events[-1]["result"]["fillUrl"], "https://www.wjx.cn/vm/k9XzP.aspx")

    def test_single_image_upload_failure_aborts_before_creating_draft(self):
        project, rev, _ = self._save_sample_project(qtype="single")
        _, _, plan = wjx.load_validated_project(self.root, "season", rev, self._plan(project))

        create_called = False
        uploads = 0

        def fake_post(action, token, params=None, **kwargs):
            nonlocal create_called, uploads
            if action == wjx.ACTION_LIST_SURVEYS:
                return True, {"activitys": {}}, ""
            if action == wjx.ACTION_UPLOAD_FILE:
                uploads += 1
                if uploads == 2:
                    return False, None, "文件上传频率受限"
                return True, "https://pubnew.paperol.cn/ok.png", ""
            if action == wjx.ACTION_CREATE_SURVEY:
                create_called = True
                return True, {"vid": 1}, ""
            raise AssertionError(action)

        with patch("wjx_client.post_wjx_action", side_effect=fake_post):
            gen = wjx.create_draft_events(self.root, "season", plan, "key")
            with self.assertRaises(wjx.WjxStageError) as ctx:
                list(gen)

        self.assertFalse(create_called)
        self.assertEqual(ctx.exception.stage, "image-upload")
        self.assertEqual(ctx.exception.ordinal, 2)
        self.assertEqual(ctx.exception.entry_id, "e-card")
        self.assertEqual(ctx.exception.anime_title, "资料卡作品")

    def test_ambiguous_create_timeout_reconciles_against_existing_drafts_without_duplicate_write(self):
        project, rev, _ = self._save_sample_project(qtype="single")
        _, _, plan = wjx.load_validated_project(self.root, "season", rev, self._plan(project))

        list_calls = 0
        create_calls = 0
        captured_jsonl = []

        def fake_post(action, token, params=None, **kwargs):
            nonlocal list_calls, create_calls
            if action == wjx.ACTION_LIST_SURVEYS:
                list_calls += 1
                if list_calls == 1:
                    return True, {"activitys": {"70001": {"vid": 70001, "title": "动画投票", "status": 0}}}, ""
                return (
                    True,
                    {
                        "activitys": {
                            "70001": {"vid": 70001, "title": "动画投票", "status": 0},
                            "70099": {"vid": 70099, "title": "动画投票", "status": 0},
                        }
                    },
                    "",
                )
            if action == wjx.ACTION_UPLOAD_FILE:
                return True, "https://pubnew.paperol.cn/a.png", ""
            if action == wjx.ACTION_CREATE_SURVEY:
                create_calls += 1
                captured_jsonl.extend(json.loads(x) for x in params["surveydatajson"].splitlines())
                raise wjx._AmbiguousTransportError("请求问卷星接口超时或网络连接中断")
            if action == wjx.ACTION_GET_SURVEY:
                self.assertEqual(params["vid"], 70099)
                return (
                    True,
                    {
                        "vid": 70099,
                        "title": "动画投票",
                        "status": 0,
                        "questions": [
                            {
                                "q_index": i,
                                "q_type": 3,
                                "q_subtype": 3,
                                "is_requir": True,
                                "q_title": row["title"],
                                "items": [{"item_title": s} for s in row["select"]],
                            }
                            for i, row in enumerate(captured_jsonl[1:], start=1)
                        ],
                    },
                    "",
                )
            raise AssertionError(action)

        with patch("wjx_client.post_wjx_action", side_effect=fake_post):
            events = list(wjx.create_draft_events(self.root, "season", plan, "key"))

        self.assertEqual(create_calls, 1)
        self.assertEqual(events[-1]["result"]["vid"], 70099)

    def test_readback_mismatch_flags_missing_image_and_exposes_edit_url(self):
        project, rev, _ = self._save_sample_project(qtype="single")
        _, _, plan = wjx.load_validated_project(self.root, "season", rev, self._plan(project))

        def fake_post(action, token, params=None, **kwargs):
            if action == wjx.ACTION_LIST_SURVEYS:
                return True, {"activitys": {}}, ""
            if action == wjx.ACTION_UPLOAD_FILE:
                return True, "https://pubnew.paperol.cn/a.png", ""
            if action == wjx.ACTION_CREATE_SURVEY:
                return True, {"vid": 55501}, ""
            if action == wjx.ACTION_GET_SURVEY:
                opts = ["1", "2", "3", "4", "5", "未观看"]
                return (
                    True,
                    {
                        "vid": 55501,
                        "title": "动画投票",
                        "status": 0,
                        "questions": [
                            {
                                "q_index": 1,
                                "q_type": 3,
                                "q_subtype": 3,
                                "is_requir": True,
                                "q_title": "1. 请为《A &amp; B &lt;第一季&gt;》评分<br><img>",
                                "items": [{"item_title": s} for s in opts],
                            },
                            {
                                "q_index": 2,
                                "q_type": 3,
                                "q_subtype": 3,
                                "is_requir": True,
                                "q_title": '2. 请为《资料卡作品》评分<br><img src="https://pubnew.paperol.cn/a.png">',
                                "items": [{"item_title": s} for s in opts],
                            },
                            {
                                "q_index": 3,
                                "q_type": 3,
                                "q_subtype": 3,
                                "is_requir": True,
                                "q_title": '3. 请为《切换过图片的作品》评分<br><img src="https://pubnew.paperol.cn/a.png">',
                                "items": [{"item_title": s} for s in opts],
                            },
                        ],
                    },
                    "",
                )
            raise AssertionError(action)

        with patch("wjx_client.post_wjx_action", side_effect=fake_post):
            with self.assertRaises(wjx.WjxStageError) as ctx:
                list(wjx.create_draft_events(self.root, "season", plan, "key"))

        self.assertEqual(ctx.exception.stage, "readback-verify")
        self.assertEqual(ctx.exception.vid, 55501)
        self.assertEqual(ctx.exception.ordinal, 1)
        self.assertTrue(ctx.exception.edit_url.endswith("activity=55501"))

    def test_revision_conflict_and_missing_asset_rejected_before_network(self):
        project, rev, assets = self._save_sample_project(qtype="single")
        with self.assertRaises(RevisionConflict):
            wjx.load_validated_project(self.root, "season", "stale-revision", self._plan(project))

        _, _, plan = wjx.load_validated_project(self.root, "season", rev, self._plan(project))
        questionnaire.asset_path(self.root, "season", assets["card_c"]).unlink()
        with patch("wjx_client.post_wjx_action") as mocked_net:
            with self.assertRaises(wjx.WjxStageError) as ctx:
                list(wjx.create_draft_events(self.root, "season", plan, "key"))
        mocked_net.assert_not_called()
        self.assertEqual(ctx.exception.stage, "asset-prepare")
        self.assertEqual(ctx.exception.ordinal, 2)

    def test_readback_checks_prompt_required_labels_and_draft_status(self):
        plan = {"title":"测试", "description":"", "questions":[
            {"ordinal":1,"entryId":"a","animeTitle":"甲","prompt":"甲 & <一>","type":"scale",
             "assetId":"","scale":{"min":1,"max":2,"minLabel":"低","maxLabel":"高"}}]}
        rows, images, _ = wjx.build_survey_jsonl(plan,{})
        question = {"q_type":3,"q_subtype":302,"q_title":"<div>甲 &amp; &lt;一&gt;</div>",
                    "is_requir":True,"min_value_text":"低","max_value_text":"高",
                    "items":[{"item_title":"1"},{"item_title":"2"}]}
        detail = {"title":"测试","status":0,"questions":[question]}
        self.assertEqual(wjx.verify_created_draft(1,detail,plan,rows,images),0)
        for key, bad in (("q_title","乙"),("is_requir",False),("min_value_text","错"),("q_subtype",None)):
            with self.subTest(key=key):
                with self.assertRaises(wjx.WjxStageError):
                    wjx.verify_created_draft(1,{**detail,"questions":[{**question,key:bad}]},plan,rows,images)
        with self.assertRaises(wjx.WjxStageError):
            wjx.verify_created_draft(1,{**detail,"status":2},plan,rows,images)

    def test_unconfirmed_create_never_claims_retry_is_safe(self):
        with patch("wjx_client.list_matching_draft_records",return_value=(True,{},"")), patch("wjx_client.time.sleep"):
            with self.assertRaises(wjx.WjxStageError) as ctx:
                wjx._reconcile_ambiguous_create("key","测试",set(),"超时")
        self.assertIn("不要直接重复生成",str(ctx.exception))

    def test_plan_cannot_reference_another_entry_asset(self):
        project, rev, assets = self._save_sample_project()
        plan = self._plan(project)
        plan["questions"][0]["assetId"] = assets["card_c"]
        with self.assertRaisesRegex(ValueError,"配图"):
            wjx.load_validated_project(self.root,"season",rev,plan)


if __name__ == "__main__":
    unittest.main()
