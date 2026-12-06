"""Loopback document intake for the regional evidence extractor."""

import argparse
import gzip
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import unicodedata
import webbrowser
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlsplit
from urllib.request import urlopen

from pypdf import PdfReader

from regional.ocr_languages import installed_models, select_models
from regional.publish_report import import_report, verify_retained_review


REGIONAL = Path(__file__).resolve().parent
ROOT = REGIONAL.parent
DEFAULT_CATALOG = REGIONAL / "site" / "catalog.json"
DEFAULT_REVIEW = REGIONAL / "page-review.json"
JOB_ROUTE = re.compile(r"/api/jobs/([0-9a-f]{64})(?:/(original\.pdf|source-pages\.json|report\.json|retry))?")
ASSETS = {
    "/": ("intake.html", "text/html; charset=utf-8"),
    "/intake.css": ("intake.css", "text/css; charset=utf-8"),
    "/intake.js": ("intake.js", "text/javascript; charset=utf-8"),
}
READER_ASSETS = {
    "/reader/": ("index.html", "text/html; charset=utf-8"),
    "/reader/index.html": ("index.html", "text/html; charset=utf-8"),
    "/reader/reader.css": ("reader.css", "text/css; charset=utf-8"),
    "/reader/reader.mjs": ("reader.mjs", "text/javascript; charset=utf-8"),
    "/reader/catalog-reader.mjs": ("catalog-reader.mjs", "text/javascript; charset=utf-8"),
    "/reader/action-scores.mjs": ("action-scores.mjs", "text/javascript; charset=utf-8"),
    "/reader/dashboard-data.mjs": ("dashboard-data.mjs", "text/javascript; charset=utf-8"),
    "/reader/indicators.mjs": ("indicators.mjs", "text/javascript; charset=utf-8"),
    "/reader/indicators.json": ("indicators.json", "application/json; charset=utf-8"),
}
COUNTRY_ALIASES = {"KGZ": ("Kyrgyz Republic",), "MDA": ("Moldova", "Republic of Moldova"), "TUR": ("Turkey",)}
POLICY_TITLES = {
    "NDC": r"\b(?:ndc|nationally determined contribution)s?\b",
    "NAP": r"\b(?:nap|national adaptation plan)s?\b",
    "Other": r"\b(?:climate(?: change)? (?:policy|strategy|action plan)|adaptation (?:policy|strategy|programme|program))\b",
}
JOINT_TITLE = re.compile(r"\b(?:joint|regional|multi country|multicountry|european union)\b")


class IntakeError(ValueError):
    def __init__(self, code, message, status=422):
        super().__init__(message)
        self.code = code
        self.status = status


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path, value):
    temp = path.with_suffix(".tmp")
    temp.write_bytes(json_bytes(value))
    temp.replace(path)


def timestamp():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def normalized_title(value):
    decomposed = unicodedata.normalize("NFKD", value.casefold())
    return re.sub(r"[\W_]+", " ", "".join(char for char in decomposed if not unicodedata.combining(char))).strip()


def workspace_id(path):
    return hashlib.sha256(str(path.resolve()).encode()).hexdigest()


def existing_intake(port, workspace):
    if not port:
        return False
    try:
        with urlopen(f"http://127.0.0.1:{port}/api/jobs", timeout=1) as response:
            data = json.load(response)
        return (isinstance(data, dict) and data.get("application") == "regional-policy-tracker"
                and data.get("workspaceId") == workspace_id(workspace))
    except (OSError, ValueError):
        return False


def clean_error(message):
    secret = os.environ.get("OPENAI_API_KEY")
    if secret:
        message = message.replace(secret, "[redacted]")
    return message[:1000]


def sha256_file(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def ocr_page(source, number, renderer, tesseract, languages):
    if not renderer or not tesseract:
        raise IntakeError("OCR_UNAVAILABLE", "Install Poppler and Tesseract or set their executable paths in intake.")
    with tempfile.TemporaryDirectory(prefix="policytracker-ocr-") as work:
        image = Path(work) / "physical-page"
        try:
            subprocess.run(
                [renderer, "-f", str(number), "-l", str(number), "-r", "300", "-scale-to", "3400",
                 "-singlefile", "-png", str(source), str(image)],
                check=True, capture_output=True, timeout=90,
            )
            result = subprocess.run(
                [tesseract, str(image.with_suffix(".png")), "stdout", "-l", languages, "--psm", "3"],
                check=True, capture_output=True, timeout=90, text=True, encoding="utf-8", errors="replace",
            )
        except (OSError, subprocess.SubprocessError) as error:
            raise IntakeError("OCR_FAILED", f"Could not run local OCR using {languages}. Check Poppler, Tesseract and the language packs.") from error
    text = result.stdout.strip()
    if len(re.findall(r"\w", text)) < 8:
        raise IntakeError("OCR_UNREADABLE", "Local OCR did not recover readable text.")
    return text


def has_large_page_image(pdf_page):
    resources = pdf_page.get("/Resources", {})
    objects = resources.get_object().get("/XObject", {})
    for reference in objects.get_object().values() if hasattr(objects, "get_object") else objects.values():
        image = reference.get_object()
        if image.get("/Subtype") == "/Image" and image.get("/Width", 0) * image.get("/Height", 0) > 200_000:
            return True
    return False


def read_pdf(source, notes, recover):
    with source.open("rb") as stream:
        try:
            reader = PdfReader(stream)
            if reader.is_encrypted and not reader.decrypt(""):
                raise IntakeError("PDF_PASSWORD_REQUIRED", "Supply a PDF that opens without a password.")
            if not len(reader.pages):
                raise IntakeError("PDF_EMPTY", "This PDF has no pages.")
        except IntakeError:
            raise
        except Exception as error:
            raise IntakeError("PDF_INVALID", "Cannot read this PDF. Open or export it again, then add a new copy.") from error

        pages = []
        for number in range(1, len(reader.pages) + 1):
            annotation = notes.get(str(number), {})
            transcription = annotation.get("transcription")
            page = {"page": number, "text": "", "textOrigin": "native PDF text"}
            if transcription:
                page.update(text=transcription, textOrigin="visual transcription")
                pages.append(page)
                continue
            needs_ocr = True
            try:
                pdf_page = reader.pages[number - 1]
                page["text"] = pdf_page.extract_text() or ""
                if annotation.get("kind") in {"blank", "illustration", "section heading", "contents"} and not page["text"].strip():
                    page.update(status="nontext", note=f"Visually reviewed {annotation['kind']}, with no policy statement to extract.")
                    needs_ocr = False
                elif not page["text"].strip():
                    contents = pdf_page.get_contents()
                    if (contents is None or not contents.get_data().strip()) and "/Annots" not in pdf_page:
                        page.update(status="nontext", note="The physical PDF page has no page content or annotations.")
                        needs_ocr = False
                else:
                    needs_ocr = (
                        annotation.get("kind") == "visual timeline" or "\ufffd" in page["text"]
                        or len(page["text"].strip()) < 80 and has_large_page_image(pdf_page)
                    )
            except Exception:
                needs_ocr = True
            if needs_ocr:
                try:
                    page.update(text=recover(number), textOrigin="Tesseract OCR")
                except IntakeError as error:
                    page.update(status="partial" if page["text"].strip() else "unreadable",
                                note=str(error), recoveryError=error.code)
            pages.append(page)
        return pages


def trusted_intake_origin(value):
    if not value:
        return None
    origin = urlsplit(value)
    if (origin.scheme != "https" or not origin.hostname or origin.path not in {"", "/"}
            or origin.query or origin.fragment or origin.username is not None
            or not re.fullmatch(r"[a-zA-Z0-9.-]+(?::[0-9]+)?", origin.netloc)):
        raise ValueError("The trusted intake origin must be one exact HTTPS address")
    return f"https://{origin.netloc.lower()}"


def intake_origin_allowed(host, origin, port, gateway):
    local_hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
    if host in local_hosts:
        return origin in {None, *(f"http://{local}" for local in local_hosts), gateway}
    return bool(gateway and host == urlsplit(gateway).netloc and origin in {None, gateway})


class IntakeServer(ThreadingHTTPServer):
    def __init__(self, workspace, port, extractor_command, catalog=DEFAULT_CATALOG, *,
                 page_review=DEFAULT_REVIEW, renderer=None, tesseract=None, ocr_languages=None, trusted_origin=None):
        self.workspace = Path(workspace).resolve()
        self.workspace.mkdir(parents=True, exist_ok=True)
        self.extractor_command = extractor_command
        self.page_review = read_json(page_review)
        self.renderer = shutil.which("pdftoppm") if renderer is None else renderer
        self.tesseract = shutil.which("tesseract") if tesseract is None else tesseract
        self.ocr_languages = ocr_languages
        self.trusted_origin = trusted_intake_origin(trusted_origin)
        inventory = read_json(catalog)
        entries = inventory.get("countries", [])
        self.countries = {item["id"]: item["name"] for item in entries}
        self.reader_catalog = {**inventory, "localWorkspace": True}
        self.reader_countries = {item["id"]: item for item in entries}
        self.reader_jobs = set()
        self.reader_payload = None
        self.reader_gzip = None
        self.country_titles = {
            country: re.compile(r"\b(?:" + "|".join(re.escape(normalized_title(alias))
                                                    for alias in (name, *COUNTRY_ALIASES.get(country, ()))) + r")\b")
            for country, name in self.countries.items()
        }
        self.documents = {
            doc["sha256"].lower(): {**doc, "countryId": entry["id"]}
            for entry in entries for doc in entry.get("documents", []) if doc.get("sha256")
        }
        registered_kinds = sorted({doc["kind"] for doc in self.documents.values()} - {"NDC", "NAP", "Other"})
        self.kinds = ["NDC", "NAP", *registered_kinds, "Other"]
        self.lock = threading.RLock()
        super().__init__(("127.0.0.1", port), IntakeHandler)
        self.queue = ThreadPoolExecutor(max_workers=1, thread_name_prefix="regional-intake")
        for job in self.jobs():
            if job["status"] in {"queued", "processing"}:
                self.update(job, status="failed", phase="interrupted", error={
                    "code": "INTERRUPTED",
                    "message": "Intake stopped before this run finished. Retry will use the saved PDF.",
                })
            if job["status"] == "complete":
                self.restore_reader_document(job)
            elif job.get("reviewAttempt"):
                self.restore_review_report(job)

    def server_close(self):
        if hasattr(self, "queue"):
            self.queue.shutdown(wait=False, cancel_futures=True)
        super().server_close()

    def jobs(self):
        with self.lock:
            return sorted(
                (read_json(path) for path in self.workspace.glob("*/job.json")),
                key=lambda job: job["createdAt"],
                reverse=True,
            )

    def job(self, job_id):
        with self.lock:
            path = self.workspace / job_id / "job.json"
            if not path.is_file():
                raise IntakeError("JOB_MISSING", "This PDF is absent from the local queue.", 404)
            return read_json(path)

    def update(self, job, **fields):
        job.update(fields)
        job["updatedAt"] = timestamp()
        with self.lock:
            write_json(self.workspace / job["id"] / "job.json", job)

    def detect_document(self, source, fields):
        labels = [Path(fields["filename"]).stem, fields.get("title", "")]
        try:
            with source.open("rb") as stream:
                metadata = PdfReader(stream).metadata
                if metadata and isinstance(metadata.title, str):
                    labels.append(metadata.title)
        except Exception:
            pass

        mentioned = set()
        candidates = set()
        kinds = set()
        joint = False
        for value in labels:
            title = normalized_title(value)
            joint = joint or bool(JOINT_TITLE.search(title))
            countries = [(country, match) for country, pattern in self.country_titles.items()
                         if (match := pattern.search(title))]
            mentioned.update(country for country, _ in countries)
            for kind, pattern in POLICY_TITLES.items():
                policy = re.search(pattern, title)
                if policy:
                    kinds.add(kind)
                    for country, match in countries:
                        gap = title[min(match.end(), policy.end()):max(match.start(), policy.start())]
                        if len(gap.split()) <= 5:
                            candidates.add(country)
        country = next(iter(candidates)) if not joint and len(mentioned) == len(candidates) == 1 else None
        specific_kinds = kinds & {"NDC", "NAP"}
        kind = next(iter(specific_kinds)) if len(specific_kinds) == 1 else None
        return country, kind or ("Other" if kinds == {"Other"} else None)

    def document_metadata(self, digest, fields, detected_country=None, detected_kind=None):
        known = self.documents.get(digest, {})
        country = known.get("countryId") or fields.get("country") or detected_country
        if country not in self.countries:
            raise IntakeError("COUNTRY_REQUIRED", "Choose a country for this PDF and add it again. The title does not identify a single country.")
        if known.get("countryId") and fields.get("country") not in {None, "", country}:
            raise IntakeError("COUNTRY_MISMATCH", f"The catalog records this PDF under {self.countries[country]}.")
        kind = known.get("kind") or fields.get("kind") or detected_kind or "Other"
        if kind not in self.kinds:
            raise IntakeError("KIND_INVALID", "Choose a document type from the list.")
        source_url = fields.get("sourceUrl") or known.get("sourceUrl") or known.get("url")
        if fields.get("sourceUrl"):
            url = urlsplit(source_url)
            if url.scheme not in {"https", "http"} or not url.netloc:
                raise IntakeError("SOURCE_URL_INVALID", "Enter an official source URL beginning with https:// or http://.")

        kind_id = re.sub(r"[^A-Z0-9]+", "-", kind.upper()).strip("-")
        filename = fields["filename"]
        return {
            "id": digest,
            "documentId": known.get("id") or f"{country}-{kind_id}-{digest[:16]}",
            "filename": filename,
            "title": known.get("title") or fields.get("title") or Path(filename).stem,
            "country": country,
            "countryName": self.countries[country],
            "kind": kind,
            "sourceUrl": source_url,
            "language": known.get("language") or fields.get("language"),
            "issuedDate": known.get("issuedDate") or known.get("submitted"),
            "publisher": known.get("publisher"),
        }

    def add(self, upload, digest, fields):
        needs_detection = digest not in self.documents and (not fields.get("country") or not fields.get("kind"))
        detected = self.detect_document(upload, fields) if needs_detection else (None, None)
        job = self.document_metadata(digest, fields, *detected)
        folder = self.workspace / digest
        with self.lock:
            if (folder / "job.json").is_file():
                existing = self.job(digest)
                if existing["country"] != job["country"]:
                    raise IntakeError("DUPLICATE_COUNTRY", f"This exact PDF is already saved under {self.countries[existing['country']]}.", 409)
                if existing["status"] == "failed" and (existing.get("error") or {}).get("code") == "PDF_CHANGED":
                    upload.replace(folder / "original.pdf")
                    self.enqueue(existing)
                    return existing, 202
                return existing, 200
            folder.mkdir(exist_ok=True)
            upload.replace(folder / "original.pdf")
            job.update(createdAt=timestamp(), attempt=0)
            self.enqueue(job)
            return job, 202

    def enqueue(self, job):
        self.update(job, status="queued", phase="queued", attempt=job["attempt"] + 1, error=None, progress=None)
        self.queue.submit(self.process, job["id"])

    def retry(self, job_id):
        with self.lock:
            job = self.job(job_id)
            if job["status"] not in {"failed", "needs_review"}:
                raise IntakeError("RETRY_UNAVAILABLE", "Only failed runs and runs that need review can be retried.", 409)
            self.enqueue(job)
            return job

    def reader_document(self, job, report, source):
        digest = job["id"]
        if (source.get("sha256"), source.get("id")) != (digest, job["documentId"]):
            raise IntakeError("REPORT_INVALID", "The page receipt differs from this PDF edition.")
        pages = source["pages"]
        known = self.documents.get(digest, {})
        prefix = f"/api/jobs/{digest}"
        document = {
            **known, "id": job["documentId"], "countryId": job["country"], "title": job["title"], "kind": job["kind"],
            "sha256": digest, "pages": known.get("pages", len(pages)), "url": f"{prefix}/original.pdf",
            "sourceUrl": job.get("sourceUrl"), "language": job.get("language"), "submitted": job.get("issuedDate"),
            "claims": [], "reviewRedirects": {},
        }
        projection = {key: self.reader_catalog[key] for key in ("domains", "types", "stages")}
        projection["countries"] = [{"documents": [document]}]
        try:
            import_report(projection, report, pages, digest)
        except (KeyError, TypeError, ValueError, IndexError) as error:
            raise IntakeError("REPORT_INVALID", f"Could not verify the saved source evidence. {error}") from error
        document.update(status="Local extraction complete", localUpload=True)
        document["analysis"].update(reportUrl=f"{prefix}/report.json", sourcePagesUrl=f"{prefix}/source-pages.json")
        return document

    def set_reader_document(self, document):
        with self.lock:
            documents = self.reader_countries[document["countryId"]]["documents"]
            for index, existing in enumerate(documents):
                if existing["sha256"] == document["sha256"]:
                    documents[index] = document
                    break
            else:
                documents.append(document)
            self.reader_jobs.add(document["sha256"])
            self.reader_payload = None
            self.reader_gzip = None

    def restore_reader_document(self, job):
        folder = self.workspace / job["id"]
        try:
            original = folder / "original.pdf"
            if not original.is_file() or sha256_file(original) != job["id"]:
                raise IntakeError("PDF_CHANGED", "The saved PDF differs from the original upload. Add the correct edition again.")
            if job.get("sourcePagesSha256") and sha256_file(folder / "source-pages.json") != job["sourcePagesSha256"]:
                raise IntakeError("REPORT_INVALID", "Saved page text has changed. Retry to re-extract from the original PDF.")
            source, = read_json(folder / "source-pages.json")["documents"]
            document = self.reader_document(job, read_json(folder / "report.json"), source)
        except (OSError, KeyError, TypeError, ValueError) as error:
            self.update(job, status="failed", phase="failed", error={
                "code": getattr(error, "code", "REPORT_INVALID"),
                "message": clean_error(str(error)),
            })
        else:
            self.set_reader_document(document)

    def reader_json(self, compressed=False):
        with self.lock:
            if self.reader_payload is None:
                self.reader_payload = json_bytes(self.reader_catalog)
            if compressed:
                if self.reader_gzip is None:
                    self.reader_gzip = gzip.compress(self.reader_payload, compresslevel=5, mtime=0)
                return self.reader_gzip
            return self.reader_payload

    def review_artifacts(self, job):
        run = job.get("reviewAttempt")
        if type(run) is int and run > 0:
            folder = self.workspace / job["id"]
            return folder / f"report-review-{run}.json", folder / f"source-pages-review-{run}.json"
        return None, None

    def verify_review(self, job, report, source):
        if (source.get("sha256"), source.get("id")) != (job["id"], job["documentId"]):
            raise IntakeError("REPORT_INVALID", "The page receipt differs from this PDF edition.")
        if [document.get("id") for document in report.get("documents", [])] != [job["documentId"]]:
            raise IntakeError("REPORT_INVALID", "The report refers to a different edition.")
        pages = source["pages"]
        target = {
            "id": job["documentId"],
            "sha256": job["id"],
            "pages": self.documents.get(job["id"], {}).get("pages", len(pages)),
        }
        try:
            return verify_retained_review(self.reader_catalog, report, pages, target)
        except (KeyError, TypeError, ValueError, IndexError) as error:
            raise IntakeError("REPORT_INVALID", f"Could not verify the retained source evidence. {error}") from error

    def restore_review_report(self, job):
        try:
            pdf = self.workspace / job["id"] / "original.pdf"
            if not pdf.is_file() or sha256_file(pdf) != job["id"]:
                raise IntakeError("PDF_CHANGED", "The saved PDF differs from the original upload. Add the correct edition again.")
            report, source = self.review_artifacts(job)
            if not source or sha256_file(source) != job.get("reviewSourceSha256"):
                raise IntakeError("REPORT_INVALID", "Saved review page text has changed. Retry to re-extract from the original PDF.")
            page_receipt, = read_json(source)["documents"]
            count, pages = self.verify_review(job, read_json(report), page_receipt)
            self.update(job, reviewClaimCount=count, reviewPages=pages)
        except (OSError, KeyError, TypeError, ValueError) as error:
            message = {"code": getattr(error, "code", "REPORT_INVALID"), "message": clean_error(str(error))}
            retained = {"reviewAttempt": None, "reviewPages": [], "reviewClaimCount": None, "reviewSourceSha256": None}
            if job["status"] == "needs_review" or message["code"] == "PDF_CHANGED":
                retained.update(status="failed", phase="failed", error=message)
            self.update(job, **retained)

    def result_artifacts(self, job):
        folder = self.workspace / job["id"]
        source = folder / "source-pages.json"
        if job["status"] == "complete":
            return folder / "report.json", source
        if (job.get("error") or {}).get("code") != "PDF_CHANGED":
            report, reviewed_source = self.review_artifacts(job)
            if report and report.is_file() and reviewed_source.is_file():
                return report, reviewed_source
        return None, source

    def process(self, job_id):
        job = self.job(job_id)
        folder = self.workspace / job_id
        source = folder / "source-pages.json"
        candidate = folder / "report.pending.json"
        self.update(job, status="processing", phase="reading")
        try:
            candidate.unlink(missing_ok=True)
            pdf = folder / "original.pdf"
            if not pdf.is_file() or sha256_file(pdf) != job_id:
                raise IntakeError("PDF_CHANGED", "The saved PDF differs from the original upload. Add the correct edition again.")
            def recover(number):
                self.update(job, phase="ocr", progress={"page": number})
                languages = self.ocr_languages or select_models(job["country"], job["language"], installed_models(self.tesseract))
                return ocr_page(pdf, number, self.renderer, self.tesseract, languages)

            pages = read_pdf(pdf, self.page_review.get(job_id, {}), recover)
            known_pages = self.documents.get(job_id, {}).get("pages")
            if isinstance(known_pages, int) and known_pages != len(pages):
                raise IntakeError("PAGE_COUNT_MISMATCH", "This registered PDF does not match the catalog's physical page count.")
            document = {
                "id": job["documentId"],
                "title": job["title"],
                "region": "Europe and Central Asia",
                "country": job["countryName"],
                "kind": job["kind"],
                "sha256": job_id,
                "pages": pages,
                **{key: job[key] for key in ("language", "sourceUrl", "issuedDate", "publisher") if job[key]},
            }
            write_json(source, {"documents": [document]})
            unreadable = [page for page in pages if page.get("status") in {"partial", "unreadable"}]
            if unreadable:
                numbers = ", ".join(str(page["page"]) for page in unreadable[:30]) + (" and more" if len(unreadable) > 30 else "")
                reasons = " ".join(dict.fromkeys(page["note"] for page in unreadable))
                raise IntakeError("PAGE_UNREADABLE", f"Could not recover PDF page(s) {numbers}. {reasons} Retry after fixing OCR, or add a searchable PDF copy.")
            self.update(job, phase="extracting", pageCount=len(pages), progress=None,
                        ocrPages=sum(page["textOrigin"] == "Tesseract OCR" for page in pages))
            self.run_extractor(job, source, candidate)
            report = read_json(candidate)
            outcome = report.get("status")
            if (outcome not in {"complete", "needs_review"}
                    or not isinstance(report.get("claims"), list)
                    or not isinstance(report.get("coverage"), list)
                    or not isinstance(report.get("method"), dict)
                    or [(item.get("id"), item.get("sha256")) for item in report.get("documents", [])]
                    != [(job["documentId"], job_id)]):
                raise IntakeError("REPORT_INVALID", "The extractor did not return a reviewable report for this PDF.")
            receipt_sha = sha256_file(source)
            if outcome == "needs_review":
                count, review_pages = self.verify_review(job, report, document)
                review_attempt = job["attempt"]
                saved_report, saved_source = self.review_artifacts({**job, "reviewAttempt": review_attempt})
                shutil.copyfile(source, saved_source)
                candidate.replace(saved_report)
                self.update(job, status="needs_review", phase="needs_review", reviewAttempt=review_attempt,
                            reviewPages=review_pages, reviewClaimCount=count, reviewSourceSha256=receipt_sha)
                return
            reader_document = self.reader_document(job, report, document)
            with self.lock:
                candidate.replace(folder / "report.json")
                self.update(job, status="complete", phase="complete", claimCount=len(report["claims"]),
                            sourcePagesSha256=receipt_sha, reviewAttempt=None, reviewPages=[],
                            reviewClaimCount=None, reviewSourceSha256=None)
                self.set_reader_document(reader_document)
        except IntakeError as error:
            self.update(job, status="failed", phase="failed", error={"code": error.code, "message": clean_error(str(error))})
        except Exception as error:
            self.update(job, status="failed", phase="failed", error={"code": "PROCESSING_ERROR", "message": clean_error(str(error))})
        finally:
            candidate.unlink(missing_ok=True)

    def run_extractor(self, job, source, candidate):
        command = [
            *self.extractor_command, "--input", str(source), "--output", str(candidate),
            "--checkpoint-dir", str(source.parent / "checkpoints"), "--retain-reviewed",
        ]
        failure = None
        with (source.parent / "extractor.log").open("w", encoding="utf-8") as log:
            with subprocess.Popen(command, cwd=ROOT, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                  stderr=log, text=True, encoding="utf-8", errors="replace") as process:
                for line in process.stdout:
                    try:
                        event = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if not isinstance(event, dict) or not isinstance(event.get("phase"), str):
                        continue
                    if event["phase"] == "error":
                        failure = IntakeError(str(event.get("code", "EXTRACTOR_ERROR")),
                                              str(event.get("message", "The extractor stopped.")))
                    else:
                        progress = {key: event[key] for key in ("page", "completed", "total")
                                    if isinstance(event.get(key), int)}
                        self.update(job, phase=event["phase"], progress=progress)
                exit_status = process.wait()
        if exit_status or failure:
            raise failure or IntakeError("EXTRACTOR_ERROR", f"The extractor exited with status {exit_status}. See the job's extractor.log in the local workspace.")
        if not candidate.is_file():
            raise IntakeError("REPORT_MISSING", "The extractor finished without writing a report.")

    def public_job(self, job):
        prefix = f"/api/jobs/{job['id']}"
        report, pages = self.result_artifacts(job)
        return {
            **job,
            "originalUrl": f"{prefix}/original.pdf",
            "pagesUrl": f"{prefix}/source-pages.json" if pages.is_file() else None,
            "reportUrl": f"{prefix}/report.json" if report else None,
            "reportStatus": ("complete" if job["status"] == "complete" else "needs_review") if report else None,
            "trackerUrl": f"/reader/#country/{quote(job['country'], safe='')}/{quote(job['documentId'], safe='')}"
            if job["status"] == "complete" and job["id"] in self.reader_jobs else None,
        }


class IntakeHandler(BaseHTTPRequestHandler):
    def log_message(self, _format, *args):
        pass

    def do_GET(self):
        self.dispatch("GET")

    def do_POST(self):
        self.dispatch("POST")

    def dispatch(self, method):
        try:
            if not intake_origin_allowed(self.headers.get("Host"), self.headers.get("Origin"),
                                         self.server.server_port, self.server.trusted_origin):
                raise IntakeError("LOCAL_ORIGIN_REQUIRED", "Open intake at its workspace address.", 403)
            route = urlsplit(self.path)
            if method == "GET" and route.path in ASSETS:
                filename, mime = ASSETS[route.path]
                self.file(REGIONAL / filename, mime)
                return
            if method == "GET" and route.path in READER_ASSETS:
                filename, mime = READER_ASSETS[route.path]
                self.file(REGIONAL / "site" / filename, mime)
                return
            if method == "GET" and route.path == "/reader":
                self.send_response(308)
                self.send_header("Location", "/reader/")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            if method == "GET" and route.path == "/reader/catalog.json":
                compressed = False
                for option in self.headers.get("Accept-Encoding", "").split(","):
                    encoding, _, quality = option.strip().partition(";")
                    if encoding.strip().lower() == "gzip":
                        compressed = not quality or bool(re.fullmatch(r"\s*q\s*=\s*(?:1(?:\.0+)?|0\.\d*[1-9]\d*)\s*", quality))
                        break
                payload = self.server.reader_json(compressed)
                headers = {"Vary": "Accept-Encoding"}
                if compressed:
                    headers["Content-Encoding"] = "gzip"
                self.send_file_headers(200, "application/json; charset=utf-8", len(payload), headers=headers)
                payload_view = memoryview(payload)
                block_size = 64 * 1024
                for offset in range(0, len(payload_view), block_size):
                    self.wfile.write(payload_view[offset:offset + block_size])
                return
            if route.path == "/api/jobs":
                if method == "POST":
                    job, status = self.upload(parse_qs(route.query))
                    self.json(status, self.server.public_job(job))
                else:
                    self.json(200, {
                        "application": "regional-policy-tracker",
                        "workspaceId": workspace_id(self.server.workspace),
                        "countries": self.server.countries,
                        "kinds": self.server.kinds,
                        "jobs": [self.server.public_job(job) for job in self.server.jobs()],
                    })
                return
            matched = JOB_ROUTE.fullmatch(route.path)
            if not matched:
                raise IntakeError("ROUTE_MISSING", "This address has no local intake result.", 404)
            job_id, action = matched.groups()
            if method == "POST" and action == "retry":
                self.json(202, self.server.public_job(self.server.retry(job_id)))
                return
            if method != "GET" or action == "retry":
                raise IntakeError("METHOD_INVALID", "This action is unavailable here.", 405)
            job = self.server.job(job_id)
            if action is None:
                self.json(200, self.server.public_job(job))
            else:
                report, pages = self.server.result_artifacts(job)
                if action == "report.json" and report is None:
                    raise IntakeError("REPORT_UNAVAILABLE", "No verified report is available for this PDF.", 404)
                is_pdf = action == "original.pdf"
                disposition = f"inline; filename*=UTF-8''{quote(job['filename'], safe='')}" if is_pdf else None
                path = (self.server.workspace / job_id / action) if is_pdf else (report if action == "report.json" else pages)
                self.file(path,
                          "application/pdf" if is_pdf else "application/json; charset=utf-8", disposition)
        except IntakeError as error:
            self.json(error.status, {"error": {"code": error.code, "message": clean_error(str(error))}})
        except (BrokenPipeError, ConnectionResetError):
            return
        except OSError:
            self.json(500, {"error": {"code": "LOCAL_IO_ERROR", "message": "Could not read or write the local workspace."}})

    def upload(self, query):
        fields = {key: values[0].strip() for key, values in query.items()}
        filename = fields.get("filename", "").replace("\\", "/").rsplit("/", 1)[-1]
        if not filename.lower().endswith(".pdf") or self.headers.get_content_type() != "application/pdf":
            raise IntakeError("PDF_REQUIRED", "Choose a PDF file.", 415)
        fields["filename"] = filename
        try:
            remaining = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            remaining = 0
        if remaining <= 0:
            raise IntakeError("PDF_EMPTY", "This PDF upload is empty.", 400)
        digest = hashlib.sha256()
        path = None
        try:
            self.connection.settimeout(30)
            with tempfile.NamedTemporaryFile(dir=self.server.workspace, suffix=".upload", delete=False) as upload:
                path = Path(upload.name)
                first = self.rfile.read(min(remaining, 1024))
                if b"%PDF-" not in first:
                    raise IntakeError("PDF_REQUIRED", "The file has no PDF header.", 415)
                chunk = first
                while chunk:
                    digest.update(chunk)
                    upload.write(chunk)
                    remaining -= len(chunk)
                    if not remaining:
                        break
                    chunk = self.rfile.read(min(remaining, 1024 * 1024))
                if remaining:
                    raise IntakeError("UPLOAD_INCOMPLETE", "The PDF upload ended early. Add the file again.", 400)
            return self.server.add(path, digest.hexdigest(), fields)
        finally:
            if path:
                path.unlink(missing_ok=True)

    def send_file_headers(self, status, mime, size, disposition=None, headers=None):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'")
        if disposition:
            self.send_header("Content-Disposition", disposition)
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()

    def json(self, status, value):
        self.send_json_payload(status, json_bytes(value))

    def send_json_payload(self, status, payload):
        self.send_file_headers(status, "application/json; charset=utf-8", len(payload))
        self.wfile.write(payload)

    def file(self, path, mime, disposition=None):
        if not path.is_file():
            raise IntakeError("FILE_UNAVAILABLE", "This artifact is unavailable.", 404)
        with path.open("rb") as stream:
            self.send_file_headers(200, mime, path.stat().st_size, disposition)
            shutil.copyfileobj(stream, self.wfile)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--workspace", type=Path, default=ROOT / "output" / "regional-intake")
    parser.add_argument("--catalog", type=Path, default=DEFAULT_CATALOG)
    parser.add_argument("--node", default=os.environ.get("REGIONAL_NODE_PATH", "node"))
    parser.add_argument("--renderer", default=os.environ.get("REGIONAL_PDF_RENDERER"))
    parser.add_argument("--tesseract", default=os.environ.get("REGIONAL_TESSERACT_PATH"))
    parser.add_argument("--ocr-languages", default=os.environ.get("REGIONAL_OCR_LANGUAGES"))
    parser.add_argument("--trusted-origin", help="Exact HTTPS address of an authenticated workspace gateway.")
    parser.add_argument("--open", action="store_true", help="Open the loopback intake page in your browser.")
    args = parser.parse_args()
    if args.open and existing_intake(args.port, args.workspace):
        webbrowser.open(f"http://127.0.0.1:{args.port}/")
        return
    try:
        version = subprocess.check_output([args.node, "--version"], text=True).strip()
        if int(version.removeprefix("v").split(".", 1)[0]) < 20:
            parser.error(f"Node 20+ is required. Found {version}. Set --node to a newer executable.")
        server = IntakeServer(
            args.workspace, args.port, [args.node, str(REGIONAL / "extractor.mjs")], args.catalog,
            renderer=args.renderer, tesseract=args.tesseract, ocr_languages=args.ocr_languages,
            trusted_origin=args.trusted_origin,
        )
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        parser.error(clean_error(str(error)))
    with server:
        url = f"http://127.0.0.1:{server.server_port}/"
        print(f"Policy Tracker intake is available at {url}", flush=True)
        if args.open:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
