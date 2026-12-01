"""Read the three captured action weights from the home-mixer snapshot."""

import json
import math
from pathlib import Path

SNAPSHOT = Path(__file__).with_name("weights.json")
PARAM_FILE = "home-mixer/params/param.rs"
# home-mixer/params/param.rs:466-472,485
DEFAULTS = {"FavoriteWeight": 0.708, "ReplyWeight": 5.0, "RetweetWeight": 1.0}


def action_weights(*, fallback=False):
    try:
        params = json.loads(SNAPSHOT.read_text())["files"][PARAM_FILE]
    except (OSError, ValueError, KeyError, TypeError) as exc:
        if not fallback:
            raise ValueError(f"Cannot read {PARAM_FILE} from {SNAPSHOT.name}: {exc}") from exc
        params = {}

    weights = []
    for name, default in DEFAULTS.items():
        try:
            weight = float(params[name])
            if not math.isfinite(weight):
                raise ValueError()
        except (KeyError, ValueError, TypeError) as exc:
            if not fallback:
                raise ValueError(f"Missing or invalid {name} in {SNAPSHOT.name}.") from exc
            weight = default
        weights.append(weight)
    return tuple(weights)
