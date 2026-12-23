import json

import make_parity_vectors as vectors


def test_parity_vectors_are_current():
    """The browser edition is tested against this file, so it must describe today's analyser."""
    assert json.loads(vectors.FILE.read_text(encoding="utf-8")) == json.loads(json.dumps(vectors.build())), "run: python -m tests.make_parity_vectors"


def test_hindi_words_stay_whole():
    from app.ai import heuristics, social

    assert heuristics.tokens("नमस्ते दुनिया, it's 40") == ["नमस्ते", "दुनिया", "it's", "40"]
    assert social.clean({"hashtags": ["मेहनत", "#नमस्ते दुनिया"]})["hashtags"] == ["मेहनत", "नमस्तेदुनिया"]
