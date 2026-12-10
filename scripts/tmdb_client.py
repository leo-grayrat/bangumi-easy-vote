"""TMDB API requests and existing artwork selection rules."""
import datetime
import os
import re
from concurrent.futures import ThreadPoolExecutor

import requests

def credential(value):
    raw = str(value or os.environ.get("TMDB_API_TOKEN") or os.environ.get("TMDB_API_KEY") or "").strip()
    raw = re.sub(r"^Bearer\s+","",raw,flags=re.I).strip()
    if not raw:
        raise ValueError("缺少 TMDB API Read Access Token 或 API Key。")
    return raw

def tmdb_json(path,token,**params):
    headers = {"Accept":"application/json"}
    if re.fullmatch(r"[a-fA-F0-9]{32}",token):
        params["api_key"] = token
    else:
        headers["Authorization"] = "Bearer " + token
    url = "https://api.themoviedb.org/3" + path
    try:
        with requests.Session() as session:
            session.trust_env = False
            res = session.get(url,headers=headers,params=params,timeout=(10,25),
                proxies=requests.utils.get_environ_proxies(url),
                verify=os.environ.get("REQUESTS_CA_BUNDLE") or os.environ.get("CURL_CA_BUNDLE") or True,
                allow_redirects=False)
            if not 200 <= res.status_code < 300:
                raise ValueError(f"TMDB 请求失败（HTTP {res.status_code}）。")
            return res.json()
    except requests.RequestException:
        # Do not expose the API key in exception URLs.
        raise ValueError("TMDB 网络请求失败。") from None

def identity(item):
    return {"id":int(item["id"]),"name":str(item.get("name") or ""),
            "originalName":str(item.get("original_name") or ""),
            "year":str(item.get("first_air_date") or "")[:4]}

def search(query,token):
    query = str(query or "").strip()
    if not query:
        raise ValueError("请输入要搜索的动画标题。")
    data = tmdb_json("/search/tv",credential(token),query=query,language="zh-CN",include_adult="false",page=1)
    result = []
    for item in data.get("results") or []:
        if not isinstance(item.get("id"),int):
            continue
        result.append({**identity(item),"firstAirDate":str(item.get("first_air_date") or ""),
                       "countries":item.get("origin_country") or [],"posterPath":item.get("poster_path"),
                       "backdropPath":item.get("backdrop_path"),"popularity":item.get("popularity") or 0})
    return result[:12]

def artwork_list(items,limit):
    result = []
    for item in items or []:
        if not item.get("file_path"):
            continue
        width,height = item.get("width") or 0,item.get("height") or 0
        result.append({"filePath":item["file_path"],"width":width,"height":height,
                       "aspectRatio":item.get("aspect_ratio") or (width/height if height else 0),
                       "voteAverage":item.get("vote_average") or 0,"language":item.get("iso_639_1")})
    return sorted(result,key=lambda x:(x["voteAverage"],x["width"]*x["height"]),reverse=True)[:limit]

def artwork(series_id,token,today=None):
    try:
        number = int(series_id)
        if number <= 0 or float(series_id) != number or isinstance(series_id,bool):
            raise ValueError()
    except (TypeError,ValueError,OverflowError):
        raise ValueError("TMDB 条目标识无效。") from None
    token = credential(token)
    with ThreadPoolExecutor(max_workers=2) as pool:
        a = pool.submit(tmdb_json,f"/tv/{number}",token,language="zh-CN")
        b = pool.submit(tmdb_json,f"/tv/{number}/images",token,include_image_language="zh,en,ja,null")
        series,images = a.result(),b.result()
    today = today or datetime.datetime.now(datetime.timezone.utc).date().isoformat()
    episodes = []
    seasons = sorted((s for s in series.get("seasons") or [] if s.get("season_number",0)>0
                      and s.get("episode_count",0)>0),key=lambda s:s["season_number"],reverse=True)
    for season in seasons:
        if season.get("air_date") and season["air_date"] > today:
            continue
        n = season["season_number"]
        detail = tmdb_json(f"/tv/{number}/season/{n}",token,language="zh-CN")
        candidates = sorted((e for e in detail.get("episodes") or [] if e.get("still_path")
                             and e.get("air_date") and e["air_date"] <= today),
                            key=lambda e:(e["air_date"],e["episode_number"]),reverse=True)
        for episode in candidates:
            episodes.append({"seasonNumber":n,"episodeNumber":episode["episode_number"],
                             "name":episode.get("name") or "","airDate":episode["air_date"],
                             "filePath":episode["still_path"]})
            if len(episodes)==5:
                break
        if len(episodes)==5:
            break
    return {"series":identity({**series,"id":number}),"backdrops":artwork_list(images.get("backdrops"),30),
            "posters":artwork_list(images.get("posters"),24),"logos":artwork_list(images.get("logos"),18),
            "episodes":episodes}
