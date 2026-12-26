"""Stage worker: runs ONE pipeline stage in its own process.

Usage: python stage_worker.py --project <id> --stage <name>
Success -> exit 0. Failure -> exit 1 with the error on stderr.
"""
from __future__ import annotations

import argparse
import pathlib
import sys

BACKEND_DIR = pathlib.Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--project", required=True)
    ap.add_argument("--stage", required=True)
    args = ap.parse_args()

    from engine.db import init_db
    from engine.stages import STAGE_FUNCS, StageContext

    init_db()
    ctx = StageContext(args.project, {})
    fn = STAGE_FUNCS.get(args.stage)
    if fn is None:
        print(f"unknown stage {args.stage}", file=sys.stderr)
        return 1
    try:
        result = fn(ctx)
        print("RESULT:" + str(result)[:4000])
        return 0
    except SystemExit:
        raise
    except BaseException as e:  # noqa: BLE001 — report everything to the runner
        import traceback
        traceback.print_exc(file=sys.stderr)
        print(f"STAGE ERROR {args.stage}: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
