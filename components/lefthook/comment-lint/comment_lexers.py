from typing import ClassVar

from pygments.lexer import RegexLexer, include, inherit  # type: ignore
from pygments.lexers import YamlLexer  # type: ignore
from pygments.token import Comment, String, Text  # type: ignore


class JqLexer(RegexLexer):
    name = "jq"
    tokens: ClassVar = {
        "root": [
            (r"#(?:\\[\s\S]|[^\\\n])*", Comment.Single),
            (r'"', String, "string"),
            (r'[^#"()]+', Text),
            (r"[()]", Text),
        ],
        "string": [
            (r"\\\(", String.Interpol, "interpolation"),
            (r"\\[\s\S]", String.Escape),
            (r'"', String, "#pop"),
            (r'[^"\\]+', String),
        ],
        "interpolation": [
            (r"\(", Text, "#push"),
            (r"\)", Text, "#pop"),
            include("root"),
        ],
    }


class CloudConfigLexer(YamlLexer):
    tokens: ClassVar = {"root": [(r"\A#cloud-config[ \t]*$", Comment.Preproc), inherit]}
