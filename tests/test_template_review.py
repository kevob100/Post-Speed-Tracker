from src import review_crypto, catalog


def test_encrypt_roundtrip():
    blob = review_crypto.encrypt({"a": [1, "two"]}, "pw")
    assert review_crypto.decrypt(blob, "pw") == {"a": [1, "two"]}


def test_catalog_parse():
    md = """catalog_version: 2026-11-13
Writing rules
1. Injury tag: {P} ({INJ}).
Practice (injury reports, practice participation)
* practice/listed: {P} ({INJ}) was listed as a {LEVEL} participant on {DAY}'s injury report.
   * note one
* outlook/could_miss_season / timeline/season: {P} could miss the rest of the season.
Precedence when two types fit (pick the first that applies)
1. Official status first.
"""
    c = catalog.parse(md)
    assert c["version"] == "2026-11-13"
    assert [t["type"] for t in c["types"]] == ["practice/listed", "outlook/could_miss_season", "timeline/season"]
    assert c["types"][0]["notes"] == ["note one"] and c["types"][0]["section"].startswith("Practice")
    assert c["rules"] == ["1. Injury tag: {P} ({INJ})."] and c["precedence"] == ["1. Official status first."]
