"""Shared HTTP client configuration for local workbench upstream requests."""
import os

import requests
from tenacity import retry, retry_if_exception_type, stop_after_attempt, wait_fixed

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

class RetryableStatus(requests.HTTPError):
    """A transient upstream status; its response is already closed."""

@retry(stop=stop_after_attempt(2), wait=wait_fixed(.25), reraise=True,
       retry=retry_if_exception_type((requests.ConnectionError, requests.Timeout, RetryableStatus)))
def send_resource_request(adapter, request, **kwargs):
    response = adapter.send(request, **kwargs)
    if response.status_code in RETRYABLE_STATUS:
        response.close()
        raise RetryableStatus(f"HTTP {response.status_code}",response=response)
    return response

def bounded_blocks(response, limit):
    """Enforce the decoded-byte limit while reading, not after buffering."""
    total = 0
    for block in response.iter_content(chunk_size=65536):
        total += len(block)
        if total > limit:
            raise ValueError(f"资源超过 {limit // (1024*1024)} MiB。")
        if block:
            yield block
