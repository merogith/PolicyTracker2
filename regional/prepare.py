"""Prepare hash-verified PDF pages from the public edition registry."""
import argparse
import hashlib
from io import BytesIO
from pathlib import Path
from urllib.request import urlopen

from pypdf import PdfReader

from regional.catalog import HERE, read, write


def verified_pdf(raw, document):
    if b"%PDF-" not in raw[:1024]:
        raise ValueError(f"{document['id']}: publisher returned a response without a PDF header")
    if hashlib.sha256(raw).hexdigest() != document["sha256"]:
        raise ValueError(f"{document['id']}: source fingerprint differs from the registered edition")
    return raw


def local_sources(locations):
    found={}
    for path in locations:
        files=path.rglob("*.pdf") if path.is_dir() else [path]
        for pdf in files:
            found[hashlib.sha256(pdf.read_bytes()).hexdigest()] = pdf
    return found


def prepare(document, country, local, download, notes):
    pdf=local.get(document["sha256"])
    if pdf:
        raw=pdf.read_bytes()
    elif download:
        with urlopen(document["url"],timeout=60) as response:
            raw=response.read()
    else:
        raise FileNotFoundError(f"{document['id']}: provide the PDF from {document['url']}")
    reader=PdfReader(BytesIO(verified_pdf(raw, document)))
    if len(reader.pages)!=document["pages"]:
        raise ValueError(f"{document['id']}: PDF page count mismatch")
    pages=[]
    for number, page in enumerate(reader.pages,1):
        text = page.extract_text() or ""
        row = {"page":number, "text":text}
        annotation=notes.get(str(number),{})
        if annotation.get("transcription"):
            row.update(text=annotation["transcription"],textOrigin="visual transcription")
        if annotation.get("kind") in ("blank","illustration") and not text.strip():
            row.update(status="nontext",note="Visual inspection: "+annotation["kind"]+".")
        pages.append(row)
    return {"documents":[{"id":document["id"], "title":document["title"],"country":country,
            "region":"Europe and Central Asia","language":document["language"],"kind":document["kind"],
            "sha256":document["sha256"],"sourceUrl":document["url"],"pages":pages}]}


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pdf", type=Path, action="append", default=[], help="A PDF or directory of originals; repeat as needed")
    parser.add_argument("--download", action="store_true",help="Fetch missing originals from their registered publisher URLs")
    parser.add_argument("--out",type=Path,required=True)
    args=parser.parse_args()
    registry=read(HERE/"sources.json")
    page_notes=read(HERE/"page-review.json")
    country_names={c["id"]:c["name"] for c in registry["countries"]}
    sources=local_sources(args.pdf)
    errors=0
    for doc in registry["documents"]:
        try:
            pages=prepare(doc,country_names[doc["countryId"]],sources,args.download,page_notes.get(doc["sha256"],{}))
            write(args.out/(doc["id"]+".json"),pages)
            print(doc["id"],doc["pages"],flush=True)
        except (OSError,ValueError) as exc:
            errors+=1
            print(doc["id"],str(exc),flush=True)
    raise SystemExit(1 if errors else 0)
