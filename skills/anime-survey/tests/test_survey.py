import copy
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import survey_stats as stats
import comment_stats as comments
import distribution
import bangumi


class SurveyTests(unittest.TestCase):
    def setUp(self):
        self.data = stats.read_json(ROOT / "examples" / "survey.json")

    def test_stats(self):
        result = stats.summarize(self.data)
        a,b,c = result["works"]
        self.assertEqual((a["score"],a["stdDev"],a["voters"]), (6,1,2))
        self.assertEqual((b["score"],b["stdDev"]), (6.5,1.5))
        self.assertEqual((c["score"],c["stdDev"]), (9,0))
        self.assertEqual((a["favoritePoints"],a["top5Count"],c["favoritePoints"]), (9,2,5))
        p1,p2,p3 = result["respondents"]
        self.assertEqual(p1["coverage"],1)
        self.assertAlmostEqual(p1["modalShare"],2/3)
        self.assertEqual(p1["modalScores"],[5])
        self.assertEqual(p1["meanSignedDeviation"],-2.5)
        self.assertEqual(p2["meanAbsoluteDeviation"],2.5)
        self.assertIsNone(p3["mean"])
        self.assertIsNone(p3["meanAbsoluteDeviation"])
        self.assertEqual(sum(a["histogram"].values()),a["voters"])

    def test_explicit_exclusion(self):
        original = copy.deepcopy(self.data)
        result = stats.sensitivity(self.data,[{"respondentId":"p1","score":5}])
        self.assertEqual(len(result["after"]["excludedRatings"]),2)
        self.assertEqual([w["score"] for w in result["after"]["works"]],[7,8,9])
        self.assertEqual(result["before"]["favoriteCount"],result["after"]["favoriteCount"])
        self.assertEqual(self.data,original)
        with self.assertRaises(ValueError):
            stats.summarize(self.data,[{"respondentId":"p1","score":1}])
        low = stats.low_vote_sources(self.data,6,5)
        self.assertEqual(len(low["records"]),2)
        self.assertEqual(low["respondents"][0]["id"],"p1")

    def test_bad_inputs(self):
        for row in ({"respondentId":"p1","workId":"a","score":5},
                    {"respondentId":"p2","workId":"c","score":5},
                    {"respondentId":"p3","workId":"a","score":85}):
            d = copy.deepcopy(self.data)
            d["ratings"].append(row)
            with self.assertRaises(ValueError):
                stats.summarize(d)
        self.data["favorites"].append({"respondentId":"p1","workId":"b","rank":1})
        with self.assertRaises(ValueError):
            stats.summarize(self.data)

    def test_comments(self):
        result = comments.analyze(self.data)
        self.assertEqual(result["opportunities"],4)
        self.assertEqual(result["categories"]["true"]["count"],1)
        self.assertEqual(result["summaries"]["wide"]["cells"],2)
        self.assertEqual(result["summaries"]["wide"]["characters"],4)
        self.assertEqual(result["summaries"]["true"]["medianLength"],2)
        self.assertAlmostEqual(result["summaries"]["true"]["participantRate"],1/3)
        self.assertEqual(result["questions"][0]["viewersByRating"],2)
        self.assertEqual(result["questions"][0]["true"]["viewerWritingRate"],.5)
        self.assertTrue(result["classificationComplete"])
        del self.data["comments"][0]["category"]
        self.assertFalse(comments.analyze(self.data)["classificationComplete"])
        self.data["comments"].pop()
        with self.assertRaises(ValueError):
            comments.analyze(self.data)

    def test_inspect_csv(self):
        with tempfile.TemporaryDirectory() as tmp:
            file = Path(tmp)/"sample.csv"
            file.write_text("备注,\n题目,排名\n5,85\n5,1\n,85\n",encoding="utf-8-sig")
            result = stats.inspect_table(file,2)["sheets"][0]
            self.assertEqual(result["nonemptyDataRows"],3)
            self.assertEqual(result["columns"][0]["types"],{"str":2,"blank":1})
            self.assertEqual(result["columns"][1]["topValues"][0],{"type":"str","value":"85","count":2})

    def test_inspect_excel(self):
        try:
            from openpyxl import Workbook
        except ImportError:
            self.skipTest("openpyxl is optional outside CI")
        with tempfile.TemporaryDirectory() as tmp:
            file = Path(tmp)/"sample.xlsx"
            wb = Workbook()
            ws = wb.active
            ws.append(["评分","排序"])
            ws.append([5,85])
            ws.append(["5",1])
            ws.append([None,85])
            wb.save(file)
            wb.close()
            result = stats.inspect_table(file)["sheets"][0]
            self.assertEqual(result["columns"][0]["types"],{"int":1,"str":1,"blank":1})
            self.assertEqual(result["columns"][1]["topValues"][0],{"type":"int","value":"85","count":2})

    def test_distribution(self):
        rows = [{"id":"a","title":"A","score":8,"bgmScore":7,"voters":8},
                {"id":"b","title":"B","score":4,"bgmScore":6,"voters":8},
                {"id":"c","title":"C","score":7,"bgmScore":None,"voters":8}]
        r = distribution.analyze(rows,"score","bgmScore",8,[1])
        self.assertEqual(r["summary"]["deltaMean"],-.5)
        self.assertEqual(r["summary"]["leftSD"],2)
        self.assertEqual(r["gaps"][0]["gap"],3)
        self.assertEqual(r["tails"]["1"]["high"]["deltaMean"],1)
        self.assertEqual(r["omitted"][0]["id"],"c")


class BangumiTests(unittest.TestCase):
    def test_batch_and_checks(self):
        c = {str(k):0 for k in range(1,11)}
        c["1"]=1
        c["9"]=1
        source = {"id":1,"type":2,"rating":{"count":c,"score":5,"total":2}}
        self.assertTrue(bangumi.check_subject(source)["internallyConsistent"])
        self.assertEqual(bangumi.histogram_stats(c),(2,5,4))
        bad = copy.deepcopy(source)
        bad["rating"]["total"]=3
        self.assertFalse(bangumi.check_subject(bad)["internallyConsistent"])
        with tempfile.TemporaryDirectory() as tmp, patch.object(bangumi,"fetch_with_retry",return_value=source) as fetch:
            directory = Path(tmp)/"snapshot"
            r = bangumi.batch([{"id":"a","subjectId":1},{"id":"b","subjectId":1}],directory,0)
            self.assertEqual(fetch.call_count,1)
            self.assertFalse(r["freshnessVerified"])
            self.assertTrue((directory/"subject-1.json").exists())
            self.assertEqual(json.loads((directory/"report.json").read_text())["works"][0]["status"],"ok")

    def test_failure_recorded(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(bangumi,"fetch_with_retry",side_effect=TimeoutError("timeout")):
            result = bangumi.batch([{"id":"a","subjectId":1}],Path(tmp)/"snapshot",0)
            self.assertEqual(result["works"][0]["status"],"error")


if __name__ == "__main__":
    unittest.main()
