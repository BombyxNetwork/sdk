"""Connect the optional official OpenAI Python client to the AI service API.

The helper configures the service URL and bearer API key without making a request;
subsequent requests and their errors are handled by the OpenAI package. Install
the optional dependency with ``pip install 'bombyx[openai]'``."""
from __future__ import annotations

from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    import openai


def openai_client(base_url: str = "http://127.0.0.1:8090", api_key: str = "", **kw: Any) -> openai.OpenAI:
    """Create an OpenAI client configured for the Bombyx AI service API.

    Args:
        base_url: Service URL; ``/v1`` is appended unless already present after
            removing trailing slashes.
        api_key: Bearer API key issued by the AI service client.
        **kw: Additional keyword arguments forwarded to ``openai.OpenAI``.

    Returns:
        An ``openai.OpenAI`` instance; no request is made by this helper.

    Raises:
        ImportError: If the optional openai package cannot be imported.
        TypeError: If additional arguments are not accepted by the OpenAI constructor.

    Example::

        from bombyx import openai_client
        client = openai_client(api_key="your-api-key")
        models = client.models.list()
        print([model.id for model in models.data])"""
    try:
        import openai
    except ImportError:
        raise ImportError("the openai package is not installed; run: pip install 'bombyx[openai]'") from None
    base = base_url.rstrip("/")
    return openai.OpenAI(base_url=base if base.endswith("/v1") else base + "/v1", api_key=api_key, **kw)
