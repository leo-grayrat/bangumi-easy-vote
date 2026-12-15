"""Local HTTP API; Flask handles routing, body parsing and file responses."""
import argparse
import json
import os
import pathlib
import re
import threading
import webbrowser

from flask import Flask, Response, abort, jsonify, request, send_from_directory, stream_with_context
from werkzeug.exceptions import HTTPException
import requests
import http_client

import poster_store as store
import questionnaire_store as questionnaire
from local_store import revision, RevisionConflict
import tmdb_client as tmdb
import wjx_client as wjx
from yuc.importer import import_events, normalize_entries, validate_source

PUBLIC_FILES = {"index.html","images.html","poster.html"}
CSS_FILES = {"bangumi-components.css","common.css","questionnaire.css","images.css","poster.css"}
SAMPLE_FILES = {"sample.json","sample-black.json","sample-controversy.json","sample-favorite.json",
                "sample-midseason-change.json","sample-bgm-deviation.json"}
TMDB_SIZES = {"w185","w300","w500","w780","w1280","original"}

def create_app(root=None):
    root = pathlib.Path(root or pathlib.Path(__file__).resolve().parents[1]).resolve()
    app = Flask(__name__, static_folder=None)
    app.config["MAX_CONTENT_LENGTH"] = 128*1024
    app.json.ensure_ascii = False
    # PyMuPDF and WeasyPrint's global logging handler are not safe for concurrent imports.
    import_lock = threading.Lock()
    wjx_lock = threading.Lock()

    @app.after_request
    def headers(response):
        response.headers.setdefault("Cache-Control","no-store")
        response.headers.setdefault("X-Content-Type-Options","nosniff")
        return response

    @app.errorhandler(RevisionConflict)
    def stale_revision(error):
        return jsonify(error=str(error)),409

    @app.errorhandler(ValueError)
    def bad_input(error):
        return jsonify(error=str(error)),400

    @app.errorhandler(HTTPException)
    def http_error(error):
        if request.path.startswith("/api/"):
            return jsonify(error=error.description),error.code
        return error

    def body(limit=128*1024):
        request.max_content_length = limit
        value = request.get_json()
        if not isinstance(value,dict):
            raise ValueError("请求不是有效的 JSON 对象。")
        return value

    def local_file(directory,name,cache=False):
        mime = {".js":"text/javascript",".mjs":"text/javascript",".css":"text/css"}.get(pathlib.Path(name).suffix.lower())
        response = send_from_directory(directory,name,conditional=False,mimetype=mime)
        response.headers["Cache-Control"] = "private, max-age=3600" if cache else "no-store"
        return response

    @app.get("/")
    def index():
        return local_file(root / "web","index.html")

    @app.get("/<name>")
    def public_file(name):
        if name not in PUBLIC_FILES:
            abort(404)
        return local_file(root / "web",name)

    @app.get("/src/<name>")
    def frontend_module(name):
        if not re.fullmatch(r"[a-z0-9-]+\.js",name,re.I):
            abort(404)
        return local_file(root / "web" / "src",name)

    @app.get("/css/<name>")
    def stylesheet(name):
        if name not in CSS_FILES:
            abort(404)
        return local_file(root / "web" / "css",name)

    @app.get("/src/<workspace>/<name>")
    def workspace_module(workspace,name):
        if workspace not in {"questionnaire","images","poster"} or not re.fullmatch(r"[a-z0-9-]+\.js",name,re.I):
            abort(404)
        return local_file(root / "web" / "src" / workspace,name)

    @app.get("/src/vendor/<package>/<name>")
    def vendor_module(package,name):
        allowed = (package,name) in {("decimal","decimal.mjs"),("cropper","cropper.esm.js"),("cropper","cropper.css")}
        if not allowed:
            abort(404)
        return local_file(root / "web" / "src" / "vendor" / package,name)

    @app.get("/samples/<name>")
    def sample(name):
        if name not in SAMPLE_FILES:
            abort(404)
        return local_file(root / "web" / "samples",name)

    @app.route("/api/questionnaire/projects/<project_id>",methods=["GET","PUT"])
    def questionnaire_project(project_id):
        if request.method == "GET":
            project = questionnaire.load_project(root,project_id)
            return jsonify(project=project,revision=revision(project))
        data = body(1024*1024)
        project = data.get("project")
        if not isinstance(project,dict):
            raise ValueError("缺少问卷项目。")
        if "revision" not in data:
            raise ValueError("缺少问卷版本。")
        saved = questionnaire.save_project(root,project_id,project,data["revision"])
        return jsonify(saved=True,revision=saved)

    @app.post("/api/questionnaire/projects/<project_id>/assets")
    def questionnaire_upload(project_id):
        request.max_content_length = 25*1024*1024
        return jsonify(asset=questionnaire.save_asset(root,project_id,request.content_type or "",request.get_data())),201

    @app.get("/api/questionnaire/projects/<project_id>/assets/<asset_id>")
    def questionnaire_image(project_id,asset_id):
        path = questionnaire.asset_path(root,project_id,asset_id)
        filename = request.args.get("download")
        if filename is not None:
            if not filename or len(filename)>160 or re.search(r'[\\/\x00-\x1f]',filename) or pathlib.Path(filename).suffix.lower()!=path.suffix:
                raise ValueError("下载文件名无效。")
            return send_from_directory(path.parent,path.name,as_attachment=True,download_name=filename)
        return local_file(path.parent,path.name,cache=True)

    @app.post("/api/poster/assets")
    def upload():
        request.max_content_length = 25*1024*1024
        asset = store.save_asset(root,request.args.get("filename",""),
                                 request.content_type or "",request.args.get("source","local"),request.get_data())
        return jsonify(asset=asset),201

    @app.get("/api/poster/assets/<asset_id>")
    def poster_asset(asset_id):
        path = store.asset_path(root,asset_id)
        return local_file(path.parent,path.name,cache=True)

    @app.route("/api/poster/state",methods=["GET","PUT"])
    def state():
        mode = request.args.get("mode","")
        if request.method == "GET":
            project = store.load_state(root,mode)
            return jsonify(project=project,revision=revision(project))
        data = body(1024*1024)
        if not isinstance(data.get("project"),dict) or "revision" not in data:
            raise ValueError("缺少海报项目或版本。")
        saved = store.save_state(root,mode,data["project"],data["revision"])
        return jsonify(stored=True,revision=saved)

    @app.get("/api/poster/visuals")
    def visuals():
        visuals = store.load_visuals(root)
        return jsonify(visuals=visuals,revisions={v["visualId"]:revision(v) for v in visuals})

    @app.put("/api/poster/visuals/<visual_id>")
    def save_visual(visual_id):
        data = body()
        if "revision" not in data:
            raise ValueError("缺少视觉方案版本。")
        saved = store.save_visual(root,visual_id,data.get("visual"),data["revision"])
        return jsonify(stored=True,revision=saved)

    @app.post("/api/tmdb/search")
    def tmdb_search():
        data = body()
        return jsonify(results=tmdb.search(data.get("query"),data.get("credential")))

    @app.post("/api/tmdb/assets")
    def tmdb_artwork():
        data = body()
        return jsonify(tmdb.artwork(data.get("seriesId"),data.get("credential")))

    @app.get("/api/tmdb/image")
    def tmdb_image():
        name = request.args.get("path","")
        size = request.args.get("size","w780")
        if not re.fullmatch(r"/[a-z0-9._/-]+\.(?:jpe?g|png|webp)",name,re.I) or size not in TMDB_SIZES or ".." in name.split("/"):
            raise ValueError("TMDB 图片路径或尺寸无效。")
        try:
            url = f"https://image.tmdb.org/t/p/{size}{name}"
            with http_client.session() as session, http_client.send(session,url) as upstream:
                if not upstream.ok or upstream.is_redirect:
                    return jsonify(error=f"TMDB 图片请求失败（HTTP {upstream.status_code}）。"),upstream.status_code if not upstream.is_redirect else 502
                data = b"".join(http_client.bounded_blocks(upstream,25*1024*1024))
                return Response(bytes(data),content_type=upstream.headers.get("Content-Type","application/octet-stream"),
                                headers={"Cache-Control":"private, max-age=3600"})
        except requests.RequestException:
            return jsonify(error="TMDB 图片代理失败。"),502

    def import_input():
        data = body()
        source = data.get("sourceUrl")
        validate_source(source)
        return questionnaire.valid_project_id(data.get("projectId")), source, normalize_entries(data)

    @app.post("/api/yuc/import-stream")
    def import_stream():
        project_id, source, entries = import_input()
        if not import_lock.acquire(blocking=False):
            return jsonify(error="已有 YUC 导入正在进行，请稍后重试。"),409

        released = False
        def release():
            nonlocal released
            if not released:
                released = True
                import_lock.release()

        @stream_with_context
        def generate():
            try:
                for event in import_events(root,project_id,source,entries):
                    yield json.dumps(event,ensure_ascii=False)+"\n"
            except Exception as error:
                yield json.dumps({"type":"error","message":str(error)},ensure_ascii=False)+"\n"
            finally:
                release()
        try:
            response = Response(generate(),content_type="application/x-ndjson; charset=utf-8")
            response.call_on_close(release)
            return response
        except BaseException:
            release()
            raise

    def wjx_draft_input():
        data = body(1024*1024)
        if "revision" not in data:
            raise ValueError("缺少问卷版本。")
        project_id, _, plan = wjx.load_validated_project(root,data.get("projectId"),data["revision"],data.get("plan"))
        return project_id, plan, data.get("credential")

    @app.post("/api/wjx/draft-stream")
    def wjx_draft_stream():
        project_id, plan, raw_credential = wjx_draft_input()
        if not wjx_lock.acquire(blocking=False):
            return jsonify(error="已有问卷星草稿正在生成，请稍后重试。"),409

        released = False
        def release():
            nonlocal released
            if not released:
                released = True
                wjx_lock.release()

        @stream_with_context
        def generate():
            try:
                for event in wjx.create_draft_events(root,project_id,plan,raw_credential):
                    yield json.dumps(event,ensure_ascii=False)+"\n"
            except wjx.WjxStageError as error:
                yield json.dumps(error.to_event(),ensure_ascii=False)+"\n"
            except Exception as error:
                yield json.dumps({"type":"error","stage":"unexpected","message":str(error)},ensure_ascii=False)+"\n"
            finally:
                release()
        try:
            response = Response(generate(),content_type="application/x-ndjson; charset=utf-8")
            response.call_on_close(release)
            return response
        except BaseException:
            release()
            raise

    return app

def main():
    from waitress import create_server
    parser = argparse.ArgumentParser()
    parser.add_argument("--port",type=int,default=int(os.environ.get("BANGUMI_VOTE_PORT","4173")))
    parser.add_argument("--root",type=pathlib.Path)
    parser.add_argument("--no-browser",action="store_true")
    parser.add_argument("--check",action="store_true",help="Verify installed rendering dependencies and exit")
    args = parser.parse_args()
    if args.check:
        from weasyprint import HTML
        HTML(string="<p>Easy Vote 中文</p>").write_pdf()
        print("环境配置完成。",flush=True)
        return
    server = create_server(create_app(args.root),host="127.0.0.1",port=args.port,threads=4)
    root = pathlib.Path(args.root or pathlib.Path(__file__).resolve().parents[1]).resolve()
    questionnaire.collect_unused_assets(root)
    store.collect_unused_assets(root)
    url = f"http://127.0.0.1:{server.effective_port}/"
    print("番组投票台："+url,flush=True)
    if not args.no_browser:
        webbrowser.open(url)
    try:
        server.run()
    finally:
        server.close()

if __name__ == "__main__":
    main()
