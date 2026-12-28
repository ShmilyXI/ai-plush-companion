"""对真实模型跑一遍记忆提炼的固定输入，看哪些记下了、哪些判成空。

用法（在 zixuan-server 目录下运行）：

    ZIXUAN_MEMORY_CHECK_LLM_JSON='<和运行时相同的 LLM 配置 JSON>' \
    python scripts/check_memory_extraction.py --output /tmp/memory-check.json

LLM 配置只从环境变量读，不打印、不写进结果。每条输入调用一次模型，当前固定输入是 15 条。
消息由 core.public_conversation.session.memory_extraction_dialogue 生成，和会话里的提炼完全一致；
结果里保留模型的原始输出，用来区分“模型认为没什么可记”和“输出被解析过滤掉了”。
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from core.public_conversation.opening import LOCAL_ZONE  # noqa: E402
from core.public_conversation.session import (  # noqa: E402
    memory_extraction_dialogue,
    memory_output_kind,
    parse_memory_items,
)
from core.utils import llm as llm_module  # noqa: E402

CASES = ROOT / "tests" / "fixtures" / "memory_extraction_cases.json"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", required=True)
    parser.add_argument("--only", default="", help="逗号分隔的用例 id，只跑这些")
    args = parser.parse_args()
    config = json.loads(os.environ["ZIXUAN_MEMORY_CHECK_LLM_JSON"])
    os.chdir(ROOT)  # create_instance 按相对路径找 provider
    provider = llm_module.create_instance(str(config["type"]), dict(config))
    only = {item for item in args.only.split(",") if item}
    cases = [case for case in json.loads(CASES.read_text(encoding="utf-8"))["cases"]
             if not only or case["id"] in only]
    now = datetime.now(LOCAL_ZONE)
    results = []
    for case in cases:
        known = list(case.get("known") or [])
        dialogue = memory_extraction_dialogue(known, case["text"], case["reply"], now)
        raw = "".join(chunk for chunk in provider.response("memory-check", dialogue) if isinstance(chunk, str))
        items = parse_memory_items(raw, known)
        remembered = bool(items)
        ok = remembered == (case["expect"] == "remember")
        results.append({**case, "raw": raw, "items": items,
                        "output": "items" if items else memory_output_kind(raw), "ok": ok})
        print(f"{'OK ' if ok else 'BAD'} {case['id']:<18} {case['expect']:<8} {json.dumps(items, ensure_ascii=False)}")
    summary = {
        "ran_at": now.isoformat(), "model": str(config.get("model_name") or ""), "calls": len(cases),
        "ok": sum(1 for item in results if item["ok"]), "total": len(results),
    }
    Path(args.output).write_text(json.dumps({"summary": summary, "results": results}, ensure_ascii=False, indent=2),
                                 encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
