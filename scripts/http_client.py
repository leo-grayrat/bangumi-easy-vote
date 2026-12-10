"""Shared HTTP client configuration for local workbench upstream requests."""
import os

import requests
from tenacity import retry, retry_if_exception_type, retry_if_result, stop_after_attempt

TIMEOUT = (10, 25)
USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140 Safari/537.36"
RETRYABLE_STATUS = (429, 500, 502, 503, 504)

def session():
    client = requests.Session()
    # Explicitly use environment proxies and CA bundles without importing netrc.
    client.trust_env = False
    client.headers["User-Agent"] = USER_AGENT
    return client

def options(url):
    return {"stream": True, "timeout": TIMEOUT,
            "verify": os.environ.get("REQUESTS_CA_BUNDLE") or os.environ.get("CURL_CA_BUNDLE") or True,
            "proxies": requests.utils.get_environ_proxies(url)}

def send(client, url, *, headers=None, params=None, retry_resource=False):
    """Send one hop; caller validates redirects before following them.

    Adapter-level streaming avoids Requests consuming intermediate redirect
    bodies in Session.send even when allow_redirects=False.
    """
    client.cookies.clear()
    prepared = client.prepare_request(requests.Request("GET",url,headers=headers,params=params))
    adapter = client.get_adapter(prepared.url)
    sender = send_resource_request if retry_resource else adapter.send
    if retry_resource:
        return sender(adapter, prepared, **options(prepared.url))
    return sender(prepared, **options(prepared.url))

# urllib3's status retries consume the failed response before retrying.
# Keep the proven retry policy while evaluating the cache adapter as a whole.
@retry(
    stop=stop_after_attempt(2),
    retry=(retry_if_exception_type((requests.ConnectionError, requests.Timeout))
           | retry_if_result(lambda response: response.status_code in RETRYABLE_STATUS)),
    wait=lambda state: 0 if state.outcome.failed else .25,
    before_sleep=lambda state: None if state.outcome.failed else state.outcome.result().close(),
    retry_error_callback=lambda state: state.outcome.result(),
)
def send_resource_request(adapter, request, **kwargs):
    return adapter.send(request, **kwargs)

def bounded_blocks(response, limit):
    """Enforce the decoded-byte limit while reading, not after buffering."""
    total = 0
    for block in response.iter_content(chunk_size=65536):
        total += len(block)
        if total > limit:
            raise ValueError(f"资源超过 {limit // (1024*1024)} MiB。")
        if block:
            yield block
