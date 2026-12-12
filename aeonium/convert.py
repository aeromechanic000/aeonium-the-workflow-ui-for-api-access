"""Field type conversion used by the Convert node and by API params."""
import base64
import json
import re


def to_string(value) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    return json.dumps(value, ensure_ascii=False)


def to_number(value):
    if isinstance(value, bool):
        return int(value)
    if isinstance(value, (int, float)):
        return value
    text = to_string(value).strip().replace(",", "")
    try:
        return int(text)
    except ValueError:
        try:
            number = float(text)
        except ValueError:
            raise ValueError(f"cannot convert {text[:40]!r} to a number") from None
    if number != number or number in (float("inf"), float("-inf")):
        raise ValueError("number must be finite")
    return number


def to_boolean(value) -> bool:
    if isinstance(value, str):
        text = value.strip().lower()
        if text in ("true", "1", "yes", "on"):
            return True
        if text in ("false", "0", "no", "off", ""):
            return False
        raise ValueError(f"cannot convert {value[:40]!r} to a boolean")
    return bool(value)


def to_json(value):
    if not isinstance(value, str):
        return value
    text = value.strip()
    fenced = re.match(r"^```(?:json)?\s*(.*?)\s*```$", text, re.S)  # common in LLM replies
    if fenced:
        text = fenced.group(1)
    try:
        return json.loads(text)
    except ValueError as exc:
        raise ValueError(f"invalid JSON: {exc}") from None


def convert(value, target: str):
    if target == "string":
        return to_string(value)
    if target == "number":
        return to_number(value)
    if target == "integer":
        return int(to_number(value))
    if target == "boolean":
        return to_boolean(value)
    if target == "json":
        return to_json(value)
    if target == "image":
        text = to_string(value).strip()
        if text.startswith(("http://", "https://", "data:image/")):
            return text
        return "data:image/png;base64," + text
    if target == "base64":
        text = to_string(value)
        if text.startswith("data:") and ";base64," in text:
            return text.split(",", 1)[1]
        return base64.b64encode(text.encode()).decode()
    return value


def get_path(data, path: str):
    """Dotted path lookup; '*' maps over a list. '$' or '' returns everything."""
    path = (path or "").strip()
    if path in ("", "$"):
        return data
    parts = path.removeprefix("$.").split(".")
    for i, part in enumerate(parts):
        if part == "*" and isinstance(data, list):
            rest = ".".join(parts[i + 1:])
            found = [get_path(item, rest) for item in data]
            return [x for x in found if x is not None]
        if isinstance(data, list) and re.fullmatch(r"-?\d+", part):
            index = int(part)
            data = data[index] if -len(data) <= index < len(data) else None
        elif isinstance(data, dict):
            data = data.get(part)
        else:
            return None
    return data
