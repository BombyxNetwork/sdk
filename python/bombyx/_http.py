"""Minimal HTTP (urllib) shared by the networking modules."""
from __future__ import annotations

import ipaddress
import json
import urllib.error
import urllib.parse
import urllib.request


class ApiError(Exception):
    """Report an HTTP error returned by a node or service.

    Attributes:
        status: HTTP status code, including redirects that the client refuses to follow.
        message: Error text extracted from the response, or a short response excerpt.
        body: Parsed JSON response, or None when the response is not valid JSON."""

    def __init__(self, status: int, message: str, body: object = None) -> None:
        """Create an HTTP error carrying the response details.

        Args:
            status: HTTP response status code.
            message: Human-readable error message.
            body: Parsed response body, or None if unavailable."""
        super().__init__(f"HTTP {status}: {message}")
        self.status, self.message, self.body = status, message, body


def _message(raw: bytes) -> tuple[str, object]:
    try:
        body = json.loads(raw)
    except ValueError:
        return raw[:200].decode("utf-8", "replace"), None
    e = body.get("error") if isinstance(body, dict) else None
    if isinstance(e, dict):
        e = e.get("message")
    return (e if isinstance(e, str) else str(body)[:200]), body


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Does not follow redirects: urllib would forward the Authorization header to another host."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _loopback(host: str | None) -> bool:
    if host in ("localhost",):
        return True
    try:
        return ipaddress.ip_address(host or "").is_loopback
    except ValueError:
        return False


_DIRECT = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect)
_DEFAULT = urllib.request.build_opener(_NoRedirect)


def request(method: str, url: str, headers: dict | None = None, body: bytes | None = None,
            timeout: float = 30.0) -> tuple[int, bytes]:
    """Sends a request and returns ``(status, body)``. Raises :class:`ApiError` on non-2xx."""
    req = urllib.request.Request(url, data=body, method=method, headers=headers or {})
    try:
        opener = _DIRECT if _loopback(urllib.parse.urlsplit(url).hostname) else _DEFAULT
        with opener.open(req, timeout=timeout) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        raw = e.read()
        msg, parsed = _message(raw)
        raise ApiError(e.code, msg, parsed) from None


def open_stream(method: str, url: str, headers: dict | None = None, body: bytes | None = None,
                timeout: float = 30.0):
    """Opens a streaming HTTP response. Raises :class:`ApiError` on non-2xx."""
    req = urllib.request.Request(url, data=body, method=method, headers=headers or {})
    try:
        opener = _DIRECT if _loopback(urllib.parse.urlsplit(url).hostname) else _DEFAULT
        return opener.open(req, timeout=timeout)
    except urllib.error.HTTPError as e:
        raw = e.read()
        msg, parsed = _message(raw)
        raise ApiError(e.code, msg, parsed) from None


class JsonApi:
    """Base class for JSON clients with fixed headers."""

    def __init__(self, base_url: str, headers: dict, timeout: float = 30.0):
        self.base_url, self._headers, self.timeout = base_url.rstrip("/"), headers, timeout

    def _raw(self, method: str, path: str, body: bytes | None = None, ctype: str | None = None,
             headers: dict | None = None) -> tuple[int, bytes]:
        h = {**(headers or {}), **self._headers}
        if ctype:
            h["Content-Type"] = ctype
        return request(method, self.base_url + path, h, body, self.timeout)

    def _get(self, path: str):
        return json.loads(self._raw("GET", path)[1])

    def _post(self, path: str, obj=None, headers: dict | None = None):
        return json.loads(self._raw("POST", path, json.dumps({} if obj is None else obj).encode(), "application/json",
                                    headers)[1])


def query(**kw) -> str:
    """``?a=1&b=2`` (skips None)."""
    q = {k: v for k, v in kw.items() if v is not None}
    return "?" + urllib.parse.urlencode(q) if q else ""
