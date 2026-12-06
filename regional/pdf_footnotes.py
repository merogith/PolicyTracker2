"""Read raised numeric footnote markers from the original PDF glyph positions."""

import argparse
import hashlib
import re
from pathlib import Path
from statistics import median

from regional.catalog import HERE, read, write
from regional.prepare import local_sources


FLATTENED_NUMBER = re.compile(r"(?<!\d)(?<![.,]\d)\d+(?:[.,]\d+)*(?!\d|[.,]\d)")
FOOTNOTE_LINE = re.compile(r"^\s*(\d{1,3})(?:[.)])?\s+[^\W\d_]", re.M)


def numeric_footnotes(chars, reference_numbers):
    # Keep the exact flattened number as the key. A superscript is only a
    # footnote if the same source page contains a matching footnote entry.
    letters = []
    previous = None
    for glyph in chars:
        if previous is not None:
            size = max(glyph["size"], previous["size"])
            gap = glyph["x0"] - previous["x1"]
            if gap > size * .65 or gap < -size * .18:
                letters.append((" ", None))
        letters.extend((char, glyph) for char in glyph["text"])
        previous = glyph
    text = "".join(char for char, _ in letters)
    found = {}
    ambiguous = set()
    for match in FLATTENED_NUMBER.finditer(text):
        token = match[0]
        base = original_number(token, [g for _, g in letters[match.start():match.end()]], reference_numbers)
        if base:
            found[token] = base
        else:
            ambiguous.add(token)
    return {token: base for token, base in found.items() if token not in ambiguous}


def original_number(token, glyphs, reference_numbers):
    for length in range(1, len(token)):
        suffix = token[-length:]
        if not re.fullmatch(r"\d{1,3}(?:,\d{1,3})*", suffix) or not set(suffix.split(",")) <= reference_numbers:
            continue
        number, marker = glyphs[:-length], glyphs[-length:]
        size = median(g["size"] for g in number)
        baseline = median(g["y0"] for g in number)
        gap = marker[0]["x0"] - number[-1]["x1"]
        if (all(g.get("upright", True) and abs(g["y0"] - baseline) < size * .15 for g in number)
                and -size * .15 <= gap <= size * .6
                and all(g.get("upright", True) and g["size"] <= size * .83 and g["y0"] >= baseline + size * .2 for g in marker)):
            return token[:-length].rstrip(".,")
    return None


def main():
    import pdfplumber

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", required=True, type=Path)
    parser.add_argument("--prepared", required=True, type=Path)
    parser.add_argument("--pdf", action="append", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    sources = local_sources(args.pdf)
    catalog = read(args.baseline)
    registry = read(HERE / "sources.json")
    expected = {d["id"]: d["sha256"] for d in registry["documents"]}
    result = {}
    for country in catalog["countries"]:
        for doc in country["documents"]:
            if not doc["analysis"]["reviewIssuesPages"]:
                continue
            path = sources[expected[doc["id"]]]
            raw_hash = hashlib.sha256(path.read_bytes()).hexdigest()
            if raw_hash != doc["sha256"]:
                raise ValueError(f"Original edition changed: {doc['id']}")
            prepared = read(args.prepared / (doc["id"] + ".json"))["documents"][0]
            if raw_hash != prepared["sha256"]:
                raise ValueError(f"Extracted edition changed: {doc['id']}")
            with pdfplumber.open(path) as pdf:
                pages = {}
                for n in doc["analysis"]["reviewIssuesPages"]:
                    source_text = prepared["pages"][n - 1]["text"]
                    references = set(FOOTNOTE_LINE.findall(source_text))
                    if not references:
                        continue
                    page = pdf.pages[n - 1]
                    witness = numeric_footnotes(page.chars, references)
                    present = {token: value for token, value in witness.items() if token in source_text}
                    if present:
                        pages[n] = present
                    page.close()
            if pages:
                result[doc["id"]] = {"sha256": raw_hash, "pages": pages}
            print(doc["id"], len(pages), flush=True)
    write(args.out, result)


if __name__ == "__main__":
    main()
