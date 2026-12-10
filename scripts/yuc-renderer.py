"""Temporary CLI compatibility entry point; renderer implementation is shared."""
import json
import sys
from yuc_renderer import run

if __name__ == "__main__":
    try:
        run(json.loads(sys.stdin.buffer.read().decode("utf-8")))
    except Exception as error:
        sys.stderr.buffer.write(str(error).encode("utf-8"))
        sys.exit(1)
