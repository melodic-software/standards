import importlib
import sys
import tomllib
from collections.abc import Iterable
from pathlib import Path
from typing import Any

regex_parser = importlib.import_module("re._parser")


def samples(tokens: Iterable[tuple[int, Any]]) -> list[str]:
    texts = [""]
    for kind, value in tokens:
        match str(kind):
            case "LITERAL":
                parts = [chr(value)]
            case "IN" if str(value[0][0]) == "NEGATE":
                parts = [" "]
            case "IN":
                parts = [
                    chr(item if str(of) == "LITERAL" else item[0]) for of, item in value
                ]
            case "MAX_REPEAT":
                parts = [text * value[0] for text in samples(value[2])]
            case "SUBPATTERN":
                parts = samples(value[-1])
            case "BRANCH":
                parts = [text for branch in value[1] for text in samples(branch)]
            case "AT":
                parts = [""]
            case _:
                sys.exit(
                    f"no sample text for {kind}: teach samples() in secret-rule-samples.py"
                )
        texts = [text + part for text in texts for part in parts]
    return texts


with Path(sys.argv[1]).open("rb") as config:
    rules = tomllib.load(config)["rules"]
for rule in rules:
    if rule["id"].startswith("path-"):
        continue
    label = rule.get("description", "")
    pattern = rule["regex"].removeprefix("(?m)").replace("(?:", "(")
    keywords = "|".join(rule.get("keywords", []))
    tokens = "\x1e".join(samples(regex_parser.parse(rule["regex"])))
    print(rule["id"], label, pattern, keywords, tokens, sep="\x1f")
