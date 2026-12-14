#!/usr/bin/env python3

import json
import re
import sys

POSITIVE = {"love", "great", "excellent", "good", "happy", "wonderful", "fast", "recommend"}
NEGATIVE = {"hate", "bad", "terrible", "awful", "slow", "broken", "refund", "worst"}


def label(text: str) -> str:
    words = set(re.findall(r"[a-z]+", text.lower()))
    pos, neg = len(words & POSITIVE), len(words & NEGATIVE)
    return "positive" if pos > neg else "negative" if neg > pos else "neutral"


for line in sys.stdin:
    if not line.strip():
        continue
    req = json.loads(line)
    user = [m["content"] for m in req["body"]["messages"] if m["role"] == "user"][-1]
    cid = req["custom_id"]
    out = {"custom_id": cid, "error": None, "id": f"batch_req_{cid}",
           "response": {"status_code": 200, "body": {"choices": [
               {"finish_reason": "stop", "index": 0, "message": {"role": "assistant", "content": label(user)}}]}}}
    print(json.dumps(out, separators=(",", ":")))
