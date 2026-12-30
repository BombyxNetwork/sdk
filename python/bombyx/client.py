"""Submit, review, and retrieve AI service batches through an OpenAI-compatible service.

The service holds the customer key, requests quotes, and meters usage;
this client uploads JSONL and exposes the service responses unchanged.
Amounts in responses are decimal strings in atoms unless named otherwise,
with 1 BOMX = 100 000 000 atoms. HTTP and transport failures are propagated;
see the Batch API reference for response fields and server-side validation.

Attributes:
    EXTRACT_ARTICLE_ENDPOINT: Batch endpoint of extract-article tool lines."""
from __future__ import annotations

import json
import os
import time
import urllib.parse
from collections.abc import Callable, Iterator

from ._http import ApiError, JsonApi, open_stream, query
from ._bytes import BombyxError
from .wallet import format_bomx

FINAL = ("completed", "failed", "expired", "cancelled")


EXTRACT_ARTICLE_ENDPOINT: str = "/v1/bombyx/tools/extract-article"
EMBEDDING_ENDPOINT: str = "/v1/embeddings"
RERANK_ENDPOINT: str = "/v1/rerank"


def embedding_line(custom_id: str, model: str, input: str | list[str],
                   encoding_format: str | None = None) -> str:
    """Build one JSONL input line for ``/v1/embeddings``, without the trailing newline."""
    if not custom_id or not model or (isinstance(input, list) and not input):
        raise BombyxError("format", "custom_id, model and non-empty input are required")
    body: dict = {"model": model, "input": input}
    if encoding_format is not None:
        body["encoding_format"] = encoding_format
    line = {"custom_id": custom_id, "method": "POST", "url": EMBEDDING_ENDPOINT, "body": body}
    return json.dumps(line, ensure_ascii=False, separators=(",", ":"))


def rerank_line(custom_id: str, model: str, query: str, documents: list[str],
                top_n: int | None = None) -> str:
    """Build one JSONL input line for ``/v1/rerank``, without the trailing newline."""
    if not custom_id or not model or not documents:
        raise BombyxError("format", "custom_id, model and non-empty documents are required")
    if top_n is not None and (type(top_n) is not int or not 1 <= top_n <= len(documents)):
        raise BombyxError("range", f"top_n must be in 1..={len(documents)}")
    body: dict = {"model": model, "query": query, "documents": documents}
    if top_n is not None:
        body["top_n"] = top_n
    line = {"custom_id": custom_id, "method": "POST", "url": RERANK_ENDPOINT, "body": body}
    return json.dumps(line, ensure_ascii=False, separators=(",", ":"))


def extract_article_line(custom_id: str, model: str, html: str, url: str | None = None,
                         escalate: bool | None = None) -> str:
    """Build one JSONL input line for the extract-article tool, without the trailing newline.

    Example::

        lines = [extract_article_line(f"p{i}", "webx-1", p.html, p.url) for i, p in enumerate(pages)]
        f = client.upload_file(("\\n".join(lines) + "\\n").encode())
        client.create_batch(f["id"], endpoint=EXTRACT_ARTICLE_ENDPOINT)

    Args:
        custom_id: Caller ID copied to the result line.
        model: Tool model name, such as webx-1.
        html: Page HTML.
        url: Optional page URL, 1..=2048 characters, used as a feature only and never fetched.
        escalate: Optional flag allowing the fallback model for low-confidence lines;
            the service defaults it to True.

    Returns:
        The line as compact JSON text.

    Raises:
        BombyxError: If custom_id, model or html is empty, or url is empty or longer
            than 2048 characters."""
    if not custom_id or not model or not html:
        raise BombyxError("format", "custom_id, model and html must be non-empty")
    body: dict = {"model": model, "html": html}
    if url is not None:
        if not 1 <= len(url) <= 2048:
            raise BombyxError("range", "url must be 1..=2048 characters")
        body["url"] = url
    if escalate is not None:
        body["escalate"] = bool(escalate)
    line = {"custom_id": custom_id, "method": "POST", "url": EXTRACT_ARTICLE_ENDPOINT, "body": body}
    return json.dumps(line, ensure_ascii=False, separators=(",", ":"))


def _seg(s: str) -> str:
    return urllib.parse.quote(str(s), safe="")


def multipart(fields: dict, file_field: str, filename: str, data: bytes) -> tuple[bytes, str]:
    """``multipart/form-data`` encoding. Returns ``(body, Content-Type)``."""
    boundary = "bombyx" + os.urandom(12).hex()
    parts = [f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode() for k, v in fields.items()]
    fn = filename.replace('"', "").replace("\r", "").replace("\n", "")
    parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{file_field}"; filename="{fn}"\r\n'
                 f"Content-Type: application/octet-stream\r\n\r\n".encode() + data + b"\r\n")
    return b"".join(parts) + f"--{boundary}--\r\n".encode(), f"multipart/form-data; boundary={boundary}"



def _chat_body(model: str, messages: list[dict], *, stream: bool, max_tokens: int | None,
               temperature: float | None, top_p: float | None, seed: int | None,
               stop: list[str] | None, plain_shares: str | None,
               max_price_atoms: int | None, timeout_secs: int | None) -> dict:
    body: dict = {"model": model, "messages": messages, "stream": stream}
    if max_tokens is not None:
        body["max_tokens"] = max_tokens
    if temperature is not None:
        body["temperature"] = temperature
    if top_p is not None:
        body["top_p"] = top_p
    if seed is not None:
        body["seed"] = seed
    if stop is not None:
        body["stop"] = stop
    bx: dict = {}
    if plain_shares is not None:
        bx["plain_shares"] = plain_shares
    if max_price_atoms is not None:
        bx["max_price"] = format_bomx(max_price_atoms)
    if timeout_secs is not None:
        bx["timeout_secs"] = timeout_secs
    if bx:
        body["bombyx"] = bx
    return body


def _parse_sse_event(data_lines: list[str], status: int) -> dict | str | None:
    if not data_lines:
        return None
    raw = "\n".join(data_lines).strip()
    if not raw:
        return None
    if raw == "[DONE]":
        return "DONE"
    parsed = json.loads(raw)
    if isinstance(parsed, dict) and "error" in parsed:
        err = parsed["error"]
        msg = err.get("message") if isinstance(err, dict) else err
        raise ApiError(502, msg if isinstance(msg, str) else str(err), parsed)
    if not isinstance(parsed, dict):
        raise ApiError(status, "SSE event is not a JSON object", parsed)
    return parsed


def _seen(r: dict) -> dict:
    """Request body for accept/dispute: order, seq, receipt_cumulative, and metered from the preview (amounts as decimal strings)."""
    return {k: r[k] for k in ("order", "seq", "receipt_cumulative", "metered")}

class BatchClient(JsonApi):
    """Access batch inference, pricing, and customer acceptance operations.

    Request methods raise ``ApiError`` for HTTP errors, including rejected
    redirects, ``urllib.error.URLError`` for connection failures, and
    ``TimeoutError`` for socket timeouts. JSON methods also propagate
    ``json.JSONDecodeError`` and ``UnicodeDecodeError`` for malformed responses.

    Attributes:
        base_url: Service URL without trailing slashes.
        timeout: HTTP operation timeout in seconds.

    Example::

        import os
        from bombyx import BatchClient

        client = BatchClient(api_key=os.environ["BOMBYX_API_KEY"])
        uploaded = client.upload_file("requests.jsonl")
        batch = client.create_batch(uploaded["id"], max_price_atoms=100000000)
        finished = client.wait_batch(batch["id"], timeout=3600)
        output_jsonl, error_jsonl = client.results(finished)"""

    def __init__(self, base_url: str = "http://127.0.0.1:8090", api_key: str = "", timeout: float = 120.0) -> None:
        """Configure an authenticated batch client without making a request.

        Args:
            base_url: Base HTTP URL of the OpenAI-compatible batch service.
            api_key: Bearer API key; an empty value still sends a Bearer header.
            timeout: Timeout in seconds for each HTTP operation."""
        super().__init__(base_url, {"Authorization": f"Bearer {api_key}"}, timeout)

    def models(self) -> dict:
        """List the models available from the service.

        Returns:
            The decoded model-list response unchanged.

        Raises:
            ApiError: If the service rejects the HTTP request; see the class error behavior.
            urllib.error.URLError: If the connection fails.
            TimeoutError: If the HTTP operation times out.
            json.JSONDecodeError: If the response is not valid JSON.
            UnicodeDecodeError: If the response has invalid text encoding."""
        return self._get("/v1/models")
    def model(self, id: str) -> dict:
        """Fetch one model from the service.

        Args:
            id: Model identifier, escaped as one URL path segment.

        Returns:
            The decoded model response unchanged.

        Raises:
            ApiError: If the service rejects the HTTP request; see the class error behavior.
            urllib.error.URLError: If the connection fails.
            TimeoutError: If the HTTP operation times out.
            json.JSONDecodeError: If the response is not valid JSON.
            UnicodeDecodeError: If the response has invalid text encoding."""
        return self._get(f"/v1/models/{_seg(id)}")

    def upload_file(self, data: bytes | str | os.PathLike, filename: str | None = None, purpose: str = "batch") -> dict:
        """Upload a JSONL input file as multipart form data.

        Args:
            data: Raw file bytes or a filesystem path; a string is treated as a path.
            filename: Upload filename; defaults to the path basename or batch.jsonl for bytes.
            purpose: File purpose sent to the service, normally "batch".

        Returns:
            The decoded uploaded-file object unchanged.

        Raises:
            ApiError: If the service rejects the HTTP request; see the class error behavior.
            urllib.error.URLError: If the connection fails.
            TimeoutError: If the HTTP operation times out.
            json.JSONDecodeError: If the response is not valid JSON.
            UnicodeDecodeError: If the response has invalid text encoding.
            OSError: If a local file cannot be opened or read."""
        if not isinstance(data, bytes):
            filename = filename or os.path.basename(os.fspath(data))
            with open(data, "rb") as f:
                data = f.read()
        body, ctype = multipart({"purpose": purpose}, "file", filename or "batch.jsonl", data)
        return json.loads(self._raw("POST", "/v1/files", body, ctype)[1])

    def files(self) -> dict:
        """List files stored by the service.

        Returns:
            The decoded file-list response unchanged.

        Raises:
            ApiError: If the service rejects the HTTP request; see the class error behavior.
            urllib.error.URLError: If the connection fails.
            TimeoutError: If the HTTP operation times out.
            json.JSONDecodeError: If the response is not valid JSON.
            UnicodeDecodeError: If the response has invalid text encoding."""
        return self._get("/v1/files")
    def file(self, id: str) -> dict:
        """Fetch metadata for an uploaded file.

        Args:
            id: File identifier.

        Returns:
            The decoded file metadata unchanged.

        Raises:
            ApiError: If the service rejects the HTTP request; see the class error behavior.
            urllib.error.URLError: If the connection fails.
            TimeoutError: If the HTTP operation times out.
            json.JSONDecodeError: If the response is not valid JSON.
            UnicodeDecodeError: If the response has invalid text encoding."""
        return self._get(f"/v1/files/{_seg(id)}")
    def file_content(self, id: str) -> bytes:
        """Download an uploaded or generated file as raw bytes.

        Args:
            id: File identifier.

        Returns:
            File content without JSON parsing or text decoding.

        Raises:
            ApiError: If the service rejects the request, including an unknown file.
            urllib.error.URLError: If the connection fails.
            TimeoutError: If the HTTP operation times out."""
        return self._raw("GET", f"/v1/files/{_seg(id)}/content")[1]
    def quote(self, input_file_id: str) -> dict:
        """Request a price quote for an uploaded batch input.

        Args:
            input_file_id: Identifier of the uploaded JSONL input file.

        Returns:
            The decoded quote, including its maximum price in decimal-string atoms.

        Raises:
            ApiError: If the service rejects the HTTP request; see the class error behavior.
            urllib.error.URLError: If the connection fails.
            TimeoutError: If the HTTP operation times out.
            json.JSONDecodeError: If the response is not valid JSON.
            UnicodeDecodeError: If the response has invalid text encoding."""
        return self._post("/v1/quotes", {"input_file_id": input_file_id})

    def create_batch(self, input_file_id: str, metadata: dict | None = None, max_price_atoms: int | None = None,
                     endpoint: str = "/v1/chat/completions", completion_window: str = "24h",
                     idempotency_key: str | None = None) -> dict:
        """Create a batch from an uploaded JSONL input file.

        Args:
            input_file_id: Identifier of the uploaded input file.
            metadata: Optional metadata copied into the request.
            max_price_atoms: Optional integer price cap in atoms; converted to BOMX text
                and stored in metadata.max_price, replacing any existing value.
            endpoint: Endpoint of the input lines: /v1/chat/completions, or
                /v1/bombyx/tools/<tool> for tool models such as extract-article.
            completion_window: Completion-window string passed to the service, normally "24h".
            idempotency_key: Optional Idempotency-Key header, forwarded unchanged; reuse
                the same key and request parameters when retrying a batch creation.

        Returns:
            The decoded batch response unchanged.

        Raises:
            ApiError: If the service rejects the HTTP request; see the class error behavior.
            urllib.error.URLError: If the connection fails.
            TimeoutError: If the HTTP operation times out.
            json.JSONDecodeError: If the response is not valid JSON.
            UnicodeDecodeError: If the response has invalid text encoding.
            BombyxError: If max_price_atoms is not an integer in 0..MAX_AMOUNT.
            TypeError: If metadata or the request body cannot be converted or JSON encoded."""
        md = dict(metadata or {})
        if max_price_atoms is not None:
            md["max_price"] = format_bomx(max_price_atoms)
        b = {"input_file_id": input_file_id, "endpoint": endpoint, "completion_window": completion_window}
        if md:
            b["metadata"] = md
        return self._post("/v1/batches", b, None if idempotency_key is None else {"Idempotency-Key": idempotency_key})

    def batches(self, limit: int | None = None, after: str | None = None) -> dict:
        """List batches with optional pagination.

        Args:
            limit: Requested maximum number of entries; None uses the service default.
            after: Batch ID cursor after which to list entries; None omits it.

        Returns:
            The decoded batch-list response unchanged.

        Raises:
            ApiError: If the service rejects the HTTP request; see the class error behavior.
            urllib.error.URLError: If the connection fails.
            TimeoutError: If the HTTP operation times out.
            json.JSONDecodeError: If the response is not valid JSON.
            UnicodeDecodeError: If the response has invalid text encoding."""
        return self._get("/v1/batches" + query(limit=limit, after=after))
    def batch(self, id: str) -> dict:
        """Fetch the current state of a batch.

        Args:
            id: Batch identifier.

        Returns:
            The decoded batch response unchanged.

        Raises:
            ApiError: If the service rejects the HTTP request; see the class error behavior.
            urllib.error.URLError: If the connection fails.
            TimeoutError: If the HTTP operation times out.
            json.JSONDecodeError: If the response is not valid JSON.
            UnicodeDecodeError: If the response has invalid text encoding."""
        return self._get(f"/v1/batches/{_seg(id)}")
    def cancel_batch(self, id: str) -> dict:
        """Request cancellation of a batch.

        Args:
            id: Batch identifier.

        Returns:
            The decoded batch response; cancellation may still be in progress.

        Raises:
            ApiError: If the service rejects the HTTP request; see the class error behavior.
            urllib.error.URLError: If the connection fails.
            TimeoutError: If the HTTP operation times out.
            json.JSONDecodeError: If the response is not valid JSON.
            UnicodeDecodeError: If the response has invalid text encoding."""
        return self._post(f"/v1/batches/{_seg(id)}/cancel")
    def review(self, id: str) -> dict:
        """Fetch the result preview awaiting customer acceptance.

        Args:
            id: Batch identifier with a result currently awaiting manual review.

        Returns:
            The decoded preview, including order, seq, receipt_cumulative, and metered;
            amounts are decimal strings in atoms.

        Raises:
            ApiError: If the service rejects the HTTP request; see the class error behavior.
            urllib.error.URLError: If the connection fails.
            TimeoutError: If the HTTP operation times out.
            json.JSONDecodeError: If the response is not valid JSON.
            UnicodeDecodeError: If the response has invalid text encoding."""
        return self._get(f"/v1/batches/{_seg(id)}/review")

    def accept_batch(self, id: str, seen: dict) -> dict:
        """Accept the exact result preview checked by the customer.

        Args:
            id: Batch identifier.
            seen: Previously checked review response; order, seq, receipt_cumulative,
                and metered are forwarded, and other fields are ignored. Amounts
                must remain decimal strings in atoms.

        Returns:
            The decoded batch response unchanged; HTTP 409 is raised as ApiError
            if the service reports that the preview changed.

        Raises:
            ApiError: If the service rejects the HTTP request; see the class error behavior.
            urllib.error.URLError: If the connection fails.
            TimeoutError: If the HTTP operation times out.
            json.JSONDecodeError: If the response is not valid JSON.
            UnicodeDecodeError: If the response has invalid text encoding.
            KeyError: If seen lacks a required preview field.
            TypeError: If preview fields cannot be JSON encoded."""
        return self._post(f"/v1/batches/{_seg(id)}/accept", _seen(seen))

    def dispute_batch(self, id: str, seen: dict) -> dict:
        """Dispute the exact result preview checked by the customer.

        Args:
            id: Batch identifier.
            seen: Previously checked review response; order, seq, receipt_cumulative,
                and metered are forwarded, and other fields are ignored. Amounts
                must remain decimal strings in atoms.

        Returns:
            The decoded batch response unchanged.

        Raises:
            ApiError: If the service rejects the HTTP request; see the class error behavior.
            urllib.error.URLError: If the connection fails.
            TimeoutError: If the HTTP operation times out.
            json.JSONDecodeError: If the response is not valid JSON.
            UnicodeDecodeError: If the response has invalid text encoding.
            KeyError: If seen lacks a required preview field.
            TypeError: If preview fields cannot be JSON encoded."""
        return self._post(f"/v1/batches/{_seg(id)}/dispute", _seen(seen))
    def billing(self) -> dict:
        """Fetch the customer billing summary.

        Returns:
            The decoded billing response unchanged, with amounts as decimal strings in atoms.

        Raises:
            ApiError: If the service rejects the HTTP request; see the class error behavior.
            urllib.error.URLError: If the connection fails.
            TimeoutError: If the HTTP operation times out.
            json.JSONDecodeError: If the response is not valid JSON.
            UnicodeDecodeError: If the response has invalid text encoding."""
        return self._get("/v1/billing")

    def wait_batch(self, id: str, interval: float = 2.0, timeout: float | None = None,
                   until: Callable[[dict], bool] | None = None) -> dict:
        """Poll a batch until it reaches the requested stopping condition.

        Args:
            id: Batch identifier.
            interval: Seconds to sleep between unsuccessful polls.
            timeout: Optional polling deadline in seconds; None waits indefinitely.
                The deadline is checked only after a response that does not satisfy
                the stopping condition, so sleep and HTTP operations may overrun it.
            until: Optional predicate receiving each batch response. When supplied,
                it replaces the default completed, failed, expired, or cancelled
                status check; exceptions from the predicate propagate.

        Returns:
            The first batch response satisfying the predicate or default terminal
            status check, even if that response arrives after the polling deadline.

        Raises:
            TimeoutError: If a nonmatching response arrives at or after the polling
                deadline, or an HTTP operation times out.
            ApiError: If a batch query is rejected by the service.
            urllib.error.URLError: If a batch query cannot connect.
            json.JSONDecodeError: If a query response is not valid JSON.
            UnicodeDecodeError: If a query response has invalid text encoding.
            ValueError: If interval is negative and another poll is needed."""
        deadline = None if timeout is None else time.monotonic() + timeout
        while True:
            b = self.batch(id)
            if (until(b) if until else b.get("status") in FINAL):
                return b
            if deadline is not None and time.monotonic() >= deadline:
                raise TimeoutError(f"batch {id} still {b.get('status')}")
            time.sleep(interval)

    def chat_completion(self, model: str, messages: list[dict], *,
                        max_tokens: int | None = None, temperature: float | None = None,
                        top_p: float | None = None, seed: int | None = None,
                        stop: list[str] | None = None, plain_shares: str | None = None,
                        max_price_atoms: int | None = None,
                        timeout_secs: int | None = None) -> dict:
        """Send an online non-streaming chat completion request (``POST /v1/chat/completions``).

        Args:
            model: Target model identifier.
            messages: Conversation message dicts with ``role`` and ``content``.
            max_tokens: Optional generated token limit.
            temperature: Optional sampling temperature.
            top_p: Optional nucleus sampling threshold.
            seed: Optional deterministic RNG seed.
            stop: Optional list of stop sequences.
            plain_shares: Optional ``"allow"`` or ``"forbid"`` plain-share policy.
            max_price_atoms: Optional spend cap in integer atoms; serialized as BOMX text.
            timeout_secs: Optional end-to-end wait timeout in seconds (5..=600).

        Returns:
            The decoded OpenAI-compatible ``chat.completion`` dict with ``usage`` and ``bombyx`` metadata.

        Raises:
            BombyxError: If ``max_price_atoms`` is outside the valid BOMX amount range.
            ApiError: If the service rejects the HTTP request."""
        body = _chat_body(
            model, messages, stream=False, max_tokens=max_tokens, temperature=temperature,
            top_p=top_p, seed=seed, stop=stop, plain_shares=plain_shares,
            max_price_atoms=max_price_atoms, timeout_secs=timeout_secs,
        )
        return self._post("/v1/chat/completions", body)

    def chat_completion_stream(self, model: str, messages: list[dict], *,
                               max_tokens: int | None = None, temperature: float | None = None,
                               top_p: float | None = None, seed: int | None = None,
                               stop: list[str] | None = None, plain_shares: str | None = None,
                               max_price_atoms: int | None = None,
                               timeout_secs: int | None = None) -> Iterator[dict]:
        """Stream an online chat completion over Server-Sent Events (``POST /v1/chat/completions``).

        Yields each parsed ``chat.completion.chunk`` dict until ``[DONE]``.

        Args:
            model: Target model identifier.
            messages: Conversation message dicts with ``role`` and ``content``.
            max_tokens: Optional generated token limit.
            temperature: Optional sampling temperature.
            top_p: Optional nucleus sampling threshold.
            seed: Optional deterministic RNG seed.
            stop: Optional list of stop sequences.
            plain_shares: Optional ``"allow"`` or ``"forbid"`` plain-share policy.
            max_price_atoms: Optional spend cap in integer atoms; serialized as BOMX text.
            timeout_secs: Optional end-to-end wait timeout in seconds (5..=600).

        Yields:
            Decoded ``chat.completion.chunk`` dicts as deltas arrive.

        Raises:
            BombyxError: If ``max_price_atoms`` is outside the valid BOMX amount range.
            ApiError: If the service returns a non-2xx status or emits a mid-stream error event."""
        body = _chat_body(
            model, messages, stream=True, max_tokens=max_tokens, temperature=temperature,
            top_p=top_p, seed=seed, stop=stop, plain_shares=plain_shares,
            max_price_atoms=max_price_atoms, timeout_secs=timeout_secs,
        )
        headers = {**self._headers, "Content-Type": "application/json", "Accept": "text/event-stream"}
        raw_body = json.dumps(body).encode("utf-8")
        with open_stream("POST", self.base_url + "/v1/chat/completions", headers, raw_body, self.timeout) as resp:
            status = getattr(resp, "status", 200)
            data_lines: list[str] = []
            for raw_line in resp:
                line = raw_line.decode("utf-8").rstrip("\r\n")
                if line == "":
                    ev = _parse_sse_event(data_lines, status)
                    data_lines = []
                    if ev == "DONE":
                        return
                    if isinstance(ev, dict):
                        yield ev
                elif line.startswith("data:"):
                    rest = line[5:]
                    data_lines.append(rest[1:] if rest.startswith(" ") else rest)
            ev = _parse_sse_event(data_lines, status)
            if isinstance(ev, dict):
                yield ev

    def embeddings(self, model: str, input: str | list[str], *,
                   encoding_format: str | None = None, plain_shares: str | None = None,
                   max_price_atoms: int | None = None, timeout_secs: int | None = None) -> dict:
        """Send a synchronous online embedding request (``POST /v1/embeddings``)."""
        body: dict = {"model": model, "input": input}
        if encoding_format is not None:
            body["encoding_format"] = encoding_format
        bx: dict = {}
        if plain_shares is not None:
            bx["plain_shares"] = plain_shares
        if max_price_atoms is not None:
            bx["max_price"] = format_bomx(max_price_atoms)
        if timeout_secs is not None:
            bx["timeout_secs"] = timeout_secs
        if bx:
            body["bombyx"] = bx
        return self._post(EMBEDDING_ENDPOINT, body)

    def rerank(self, model: str, query: str, documents: list[str], *,
               top_n: int | None = None, plain_shares: str | None = None,
               max_price_atoms: int | None = None, timeout_secs: int | None = None) -> dict:
        """Send a synchronous online rerank request (``POST /v1/rerank``)."""
        body: dict = {"model": model, "query": query, "documents": documents}
        if top_n is not None:
            body["top_n"] = top_n
        bx: dict = {}
        if plain_shares is not None:
            bx["plain_shares"] = plain_shares
        if max_price_atoms is not None:
            bx["max_price"] = format_bomx(max_price_atoms)
        if timeout_secs is not None:
            bx["timeout_secs"] = timeout_secs
        if bx:
            body["bombyx"] = bx
        return self._post(RERANK_ENDPOINT, body)

    def results(self, batch: dict) -> tuple[str | None, str | None]:
        """Download a batch's output and error files as UTF-8 JSONL text.

        Args:
            batch: Batch response containing optional output_file_id and error_file_id.

        Returns:
            A pair of output and error text; each is None when its file ID is absent
            or false-valued. An ID that refers to a missing remote file raises an error.

        Raises:
            ApiError: If a requested file cannot be retrieved, including HTTP 404.
            urllib.error.URLError: If a file request cannot connect.
            TimeoutError: If a file request times out.
            UnicodeDecodeError: If file contents are not valid UTF-8."""
        get = lambda k: self.file_content(batch[k]).decode("utf-8") if batch.get(k) else None  # noqa: E731
        return get("output_file_id"), get("error_file_id")
