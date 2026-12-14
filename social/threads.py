#!/usr/bin/env python3
"""Small Threads API client for the Ryu Productions social agent.

Standard library only. The access token comes from THREADS_ACCESS_TOKEN when set;
otherwise requests carry a placeholder bearer token that the cloud session's network
proxy replaces with the saved credential for graph.threads.net.

Commands:
  me                                   who the token posts as
  recent [--limit N]                   latest posts, with text and permalink (JSON)
  stats [--limit N]                    latest posts with views/likes/replies/reposts/quotes/shares
  account                              account-level insights (followers, views...) for the last 7 days
  post --text T [--image URL | --video URL] [--link URL] [--topic TAG] [--reply-to ID] [--dry-run]
"""
import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = "https://graph.threads.net/v1.0"
MAX_CHARS = 500
MEDIA_METRICS = "views,likes,replies,reposts,quotes,shares"
ACCOUNT_METRICS = "views,likes,replies,reposts,quotes,followers_count"


class ThreadsError(RuntimeError):
    pass


def _call(method, path, params=None):
    params = {k: v for k, v in (params or {}).items() if v is not None}
    token = os.environ.get("THREADS_ACCESS_TOKEN")
    headers = {}
    if token:
        params["access_token"] = token
    else:
        headers["Authorization"] = "Bearer proxy-injected"
    url = path if path.startswith("http") else f"{BASE}/{path.lstrip('/')}"
    data = None
    query = urllib.parse.urlencode(params)
    if method == "GET":
        url = f"{url}?{query}" if query else url
    else:
        data = query.encode()
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            return json.loads(resp.read().decode() or "{}")
    except urllib.error.HTTPError as e:
        body = e.read().decode(errors="replace")
        raise ThreadsError(f"{method} {path} -> HTTP {e.code}: {body}") from None
    except urllib.error.URLError as e:
        raise ThreadsError(f"{method} {path} -> network error: {e.reason}") from None


def me():
    return _call("GET", "me", {"fields": "id,username,name,threads_profile_picture_url,threads_biography"})


def recent(limit=25):
    fields = "id,media_type,text,permalink,timestamp,topic_tag,is_reply"
    return _call("GET", "me/threads", {"fields": fields, "limit": limit}).get("data", [])


def stats(limit=25):
    out = []
    for p in recent(limit):
        try:
            data = _call("GET", f"{p['id']}/insights", {"metric": MEDIA_METRICS}).get("data", [])
            p["metrics"] = {m["name"]: (m.get("values") or [{}])[0].get("value", m.get("total_value", {}).get("value"))
                            for m in data}
        except ThreadsError as e:
            p["metrics_error"] = str(e)
        out.append(p)
    return out


def account():
    since = int(time.time()) - 7 * 86400
    data = _call("GET", "me/threads_insights", {"metric": ACCOUNT_METRICS, "since": since}).get("data", [])
    result = {}
    for m in data:
        if "total_value" in m:
            result[m["name"]] = m["total_value"].get("value")
        else:
            result[m["name"]] = sum(v.get("value", 0) for v in m.get("values", []))
    return result


def _wait_ready(container_id, timeout=300):
    deadline = time.time() + timeout
    while time.time() < deadline:
        s = _call("GET", container_id, {"fields": "status,error_message"})
        status = s.get("status")
        if status == "FINISHED":
            return
        if status in ("ERROR", "EXPIRED"):
            raise ThreadsError(f"media container {container_id} {status}: {s.get('error_message')}")
        time.sleep(10)
    raise ThreadsError(f"media container {container_id} not ready after {timeout}s")


def build_params(text, image=None, video=None, link=None, topic=None, reply_to=None):
    if len(text) > MAX_CHARS:
        raise ThreadsError(f"text is {len(text)} characters; Threads allows {MAX_CHARS}")
    if image and video:
        raise ThreadsError("choose --image or --video, not both")
    if link and (image or video):
        raise ThreadsError("--link (link preview card) only works on text posts")
    media_type = "VIDEO" if video else "IMAGE" if image else "TEXT"
    return {
        "media_type": media_type,
        "text": text,
        "image_url": image,
        "video_url": video,
        "link_attachment": link,
        "topic_tag": topic,
        "reply_to_id": reply_to,
    }


def post(text, image=None, video=None, link=None, topic=None, reply_to=None, dry_run=False):
    params = build_params(text, image, video, link, topic, reply_to)
    if dry_run:
        return {"dry_run": True, "would_send": {k: v for k, v in params.items() if v is not None}}
    container = _call("POST", "me/threads", params)["id"]
    if params["media_type"] != "TEXT":
        _wait_ready(container)
    published = _call("POST", "me/threads_publish", {"creation_id": container})
    media_id = published["id"]
    info = _call("GET", media_id, {"fields": "id,permalink,timestamp"})
    return info


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("me")
    for name in ("recent", "stats"):
        p = sub.add_parser(name)
        p.add_argument("--limit", type=int, default=25)
    sub.add_parser("account")
    p = sub.add_parser("post")
    p.add_argument("--text", required=True)
    p.add_argument("--image")
    p.add_argument("--video")
    p.add_argument("--link")
    p.add_argument("--topic")
    p.add_argument("--reply-to")
    p.add_argument("--dry-run", action="store_true")
    a = ap.parse_args(argv)
    try:
        if a.cmd == "me":
            out = me()
        elif a.cmd == "recent":
            out = recent(a.limit)
        elif a.cmd == "stats":
            out = stats(a.limit)
        elif a.cmd == "account":
            out = account()
        else:
            out = post(a.text, a.image, a.video, a.link, a.topic, a.reply_to, a.dry_run)
    except ThreadsError as e:
        print(json.dumps({"error": str(e)}), file=sys.stderr)
        return 1
    print(json.dumps(out, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
