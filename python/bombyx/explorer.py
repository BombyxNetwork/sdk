"""Read indexed chain activity and current account information from the explorer.

Responses are returned unchanged. Amount fields ending in _atoms are decimal
strings in atoms, and matching _bomx fields are BOMX decimal strings;
1 BOMX = 100 000 000 atoms. Pagination and resource validation are performed
by the explorer; see the Explorer API reference for complete response fields."""
from __future__ import annotations

import urllib.parse

from ._http import JsonApi, query


def _seg(s) -> str:
    return urllib.parse.quote(str(s), safe="")


class Explorer(JsonApi):
    """Query explorer statistics, blocks, transactions, addresses, and AI service orders.

    All query methods raise ``ApiError`` for HTTP errors, including rejected
    redirects, invalid parameters, or missing resources. Connection failures
    raise ``urllib.error.URLError``, socket timeouts raise ``TimeoutError``,
    and malformed responses raise ``json.JSONDecodeError`` or
    ``UnicodeDecodeError``. Responses are not locally schema-validated.

    Attributes:
        base_url: Explorer URL without trailing slashes.
        timeout: HTTP operation timeout in seconds.

    Example::

        from bombyx import Explorer

        explorer = Explorer("http://127.0.0.1:8094")
        latest = explorer.blocks(limit=5)
        details = explorer.block(latest[0]["height"])"""

    def __init__(self, base_url: str = "http://127.0.0.1:8094", timeout: float = 30.0) -> None:
        """Configure an explorer client without making a request.

        Args:
            base_url: Base HTTP URL of the explorer.
            timeout: Timeout in seconds for each HTTP operation."""
        super().__init__(base_url, {"Accept": "application/json"}, timeout)

    def stats(self) -> dict:
        """Fetch chain and explorer indexing statistics.

        Returns:
            The decoded statistics response: indexed ledger and mining heights, the node's final
            height, and atom/BOMX amounts. Circulating supply excludes rewards awaiting settlement.

        Raises:
            ApiError: If the service rejects the HTTP request; see the class error behavior.
            urllib.error.URLError: If the connection fails.
            TimeoutError: If the HTTP operation times out.
            json.JSONDecodeError: If the response is not valid JSON.
            UnicodeDecodeError: If the response has invalid text encoding."""
        return self._get("/api/stats")
    def blocks(self, before: int | None = None, limit: int | None = None) -> list[dict]:
        """List indexed ledger blocks in descending height order.

        Args:
            before: Exclusive ledger-height cursor; None starts at the latest block.
            limit: Requested page size; None uses the explorer default.

        Returns:
            The decoded list of block summaries unchanged.

        Raises:
            ApiError: If the service rejects the HTTP request; see the class error behavior.
            urllib.error.URLError: If the connection fails.
            TimeoutError: If the HTTP operation times out.
            json.JSONDecodeError: If the response is not valid JSON.
            UnicodeDecodeError: If the response has invalid text encoding."""
        return self._get("/api/blocks" + query(before=before, limit=limit))
    def block(self, height_or_id: int | str) -> dict:
        """Fetch an indexed block by height or ID.

        Args:
            height_or_id: Ledger height or 48-byte lowercase hex block ID.

        Returns:
            The decoded block details unchanged, including the included mining blocks and the
            settlement entries this block creates.

        Raises:
            ApiError: If the service rejects the HTTP request; see the class error behavior.
            urllib.error.URLError: If the connection fails.
            TimeoutError: If the HTTP operation times out.
            json.JSONDecodeError: If the response is not valid JSON.
            UnicodeDecodeError: If the response has invalid text encoding."""
        return self._get(f"/api/block/{_seg(height_or_id)}")
    def tx(self, txid: str) -> dict:
        """Fetch transaction details from the explorer.

        Args:
            txid: Transaction ID as 48-byte lowercase hexadecimal.

        Returns:
            The decoded transaction details unchanged, including ``final``. Coinbases and settlement
            entries (``kind == "settlement"``) carry a ``seat`` with its settlement status.

        Raises:
            ApiError: If the service rejects the HTTP request; see the class error behavior.
            urllib.error.URLError: If the connection fails.
            TimeoutError: If the HTTP operation times out.
            json.JSONDecodeError: If the response is not valid JSON.
            UnicodeDecodeError: If the response has invalid text encoding."""
        return self._get(f"/api/tx/{_seg(txid)}")
    def account(self, id: str) -> dict:
        """Fetch a contract account state and its indexed transaction history.

        Args:
            id: Account ID as 32-byte lowercase hexadecimal.

        Returns:
            The decoded account response; current state comes from the node tip
            and may be newer than the indexed history.

        Raises:
            ApiError: If the service rejects the HTTP request; see the class error behavior.
            urllib.error.URLError: If the connection fails.
            TimeoutError: If the HTTP operation times out.
            json.JSONDecodeError: If the response is not valid JSON.
            UnicodeDecodeError: If the response has invalid text encoding."""
        return self._get(f"/api/account/{_seg(id)}")

    def address(self, addr: str, before: int | None = None, limit: int | None = None) -> dict:
        """Fetch address balances and paginated transaction history.

        Args:
            addr: Bech32m address or 32-byte hex address hash for this network.
            before: Exclusive transaction block-height cursor; None starts at the latest.
            limit: Requested page size; the explorer may include extra entries
                to avoid splitting transactions at the final height.

        Returns:
            The decoded address response with balances in atoms and BOMX; ``pending_atoms`` holds
            rewards of included mining blocks whose seats have not settled.

        Raises:
            ApiError: If the service rejects the HTTP request; see the class error behavior.
            urllib.error.URLError: If the connection fails.
            TimeoutError: If the HTTP operation times out.
            json.JSONDecodeError: If the response is not valid JSON.
            UnicodeDecodeError: If the response has invalid text encoding."""
        return self._get(f"/api/address/{_seg(addr)}" + query(before=before, limit=limit))

    def order(self, order_id: str) -> dict:
        """Fetch an AI service order and its indexed events.

        Args:
            order_id: Order ID as 48-byte lowercase hexadecimal.

        Returns:
            The decoded order details, including escrow amounts, status, and events.

        Raises:
            ApiError: If the service rejects the HTTP request; see the class error behavior.
            urllib.error.URLError: If the connection fails.
            TimeoutError: If the HTTP operation times out.
            json.JSONDecodeError: If the response is not valid JSON.
            UnicodeDecodeError: If the response has invalid text encoding."""
        return self._get(f"/api/order/{_seg(order_id)}")
    def mempool(self, limit: int | None = None) -> list[dict]:
        """List transactions currently reported in the node mempool.

        Args:
            limit: Requested maximum number of transactions; None uses the default.

        Returns:
            The decoded transaction summaries; fees are present only when available.

        Raises:
            ApiError: If the service rejects the HTTP request; see the class error behavior.
            urllib.error.URLError: If the connection fails.
            TimeoutError: If the HTTP operation times out.
            json.JSONDecodeError: If the response is not valid JSON.
            UnicodeDecodeError: If the response has invalid text encoding."""
        return self._get("/api/mempool" + query(limit=limit))
    def supply(self, from_height: int | None = None, to_height: int | None = None) -> list[dict]:
        """Fetch block-reward schedule segments over a mining-height range.

        Args:
            from_height: First mining height; None lets the explorer use zero.
            to_height: Last mining height; None uses the indexed tip's mining height, or zero before indexing.

        Returns:
            The decoded schedule segments, with reward amounts in atoms and BOMX.

        Raises:
            ApiError: If the service rejects the HTTP request; see the class error behavior.
            urllib.error.URLError: If the connection fails.
            TimeoutError: If the HTTP operation times out.
            json.JSONDecodeError: If the response is not valid JSON.
            UnicodeDecodeError: If the response has invalid text encoding."""
        return self._get("/api/supply" + query(**{"from": from_height, "to": to_height}))
    def search(self, q: str) -> dict:
        """Resolve a block height, address, or hash through the explorer.

        Args:
            q: Search text: block height, Bech32m address, or hex ID.

        Returns:
            The decoded match with kind and key; an absent match raises ApiError.

        Raises:
            ApiError: If the service rejects the HTTP request; see the class error behavior.
            urllib.error.URLError: If the connection fails.
            TimeoutError: If the HTTP operation times out.
            json.JSONDecodeError: If the response is not valid JSON.
            UnicodeDecodeError: If the response has invalid text encoding."""
        return self._get("/api/search" + query(q=q))
