"""Stage the regional reader over a checked-out legacy gh-pages snapshot."""
import argparse
import shutil
from pathlib import Path

from regional.catalog import HERE, read


def stage(destination):
    destination=destination.resolve(strict=True)
    if destination == HERE/"site" or not (destination/"countries/index.html").is_file():
        raise ValueError("Choose a gh-pages worktree containing the legacy countries directory.")
    catalog=read(HERE/"site/catalog.json")
    if len(catalog["countries"]) != 18 or any(not c["documents"] for c in catalog["countries"]):
        raise ValueError("The regional catalog must cover all 18 project entries.")
    if any(not d["claims"] for c in catalog["countries"] for d in c["documents"]):
        raise ValueError("A document has no reviewed findings.")
    legacy=destination/"snapshot.html"
    if not legacy.exists():
        original=destination/"index.html"
        if 'url=countries/' not in original.read_text(encoding="utf-8").lower():
            raise ValueError("Cannot identify the legacy redirect to preserve.")
        shutil.copyfile(original,legacy)
    for name in ("catalog.json","index.html","reader.css","reader.mjs","catalog-reader.mjs","action-scores.mjs","dashboard-data.mjs","indicators.mjs","indicators.json"):
        shutil.copyfile(HERE/"site"/name,destination/name)
    print(f"Staged reader and catalog in {destination}")


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("worktree",type=Path)
    stage(parser.parse_args().worktree)
