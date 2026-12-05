"""Generate and checkpoint selected edition findings using the authenticated Codex CLI."""
from __future__ import annotations

import argparse
import concurrent.futures
import json
import shutil
import subprocess
import tempfile
from pathlib import Path

from regional.catalog import HERE, anchor_claims, read, select_windows, write


def run_model(prompt, schema, model):
    with tempfile.TemporaryDirectory() as work:
        work = Path(work)
        write(work/"schema.json", schema)
        cli = shutil.which("codex")
        if not cli:
            raise RuntimeError("The Codex CLI must be installed and signed in.")
        args = [cli, "exec", "--ephemeral", "--ignore-user-config", "--sandbox","read-only",
                "--skip-git-repo-check", "-m",model,"-c",'model_reasoning_effort="xhigh"',
                "--output-schema",str(work/"schema.json"),"-o",str(work/"answer.json"),"-"]
        run = subprocess.run(args,cwd=work,input=prompt,encoding="utf-8",errors="replace",
                             stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,timeout=900)
        if run.returncode:
            raise RuntimeError((run.stderr or "Codex failed").splitlines()[-1][:400])
        return read(work/"answer.json")


def generate(path, destination, model, taxonomy, instructions):
    document = read(path)["documents"][0]
    target = destination / (document["id"] + ".json")
    if target.exists():
        saved = read(target)
        if saved["sha256"] == document["sha256"] and saved["findings"]:
            anchor_claims(document, saved["findings"])
            return "cached"
    string = {"type":"string"}
    fields = {"page":{"type":"integer"},"statement":string,"quote":string,"english":string,
              "domains":{"type":"array","items":{"type":"string","enum":taxonomy["domains"]}},
              "type":{"type":"string","enum":taxonomy["types"]},
              "stage":{"type":"string","enum":["",*taxonomy["stages"]]}}
    item = {"type":"object","properties":fields,"required":list(fields),"additionalProperties":False}
    schema = {"type":"object","properties":{"findings":{"type":"array","items":item}},
              "required":["findings"],"additionalProperties":False}
    windows=select_windows(document)
    prompt = (instructions + "\nTaxonomy: " + json.dumps(taxonomy,ensure_ascii=False)
              + "\nSource: " + json.dumps({k:document[k] for k in ("id","country","title","language")},ensure_ascii=False)
              + "\n\n"+windows+"\n\nEnd of source. Use no tools. Return the requested JSON.")
    raw=run_model(prompt, schema, model)["findings"]
    good=[]
    rejected=0
    for finding in raw:
        try:
            anchor_claims(document,[finding])
        except (ValueError, KeyError):
            rejected+=1
            continue
        good.append(finding)
    if not good:
        raise ValueError(f"No source-anchored findings out of {len(raw)}")
    write(target,{"documentId":document["id"],"sha256":document["sha256"],"model":model,
                  "selection":"edition-highlights-v1","findings":good,"rejectedCount":rejected})
    return f"{len(good)} anchored, {rejected} discarded"


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inputs",required=True,type=Path)
    parser.add_argument("--out",required=True,type=Path)
    parser.add_argument("--workers",type=int,default=3)
    parser.add_argument("--model",default="gpt-6.2-sol")
    args=parser.parse_args()
    taxonomy=read(HERE/"reader-taxonomy.json")
    instructions=(HERE/"edition-highlights.md").read_text(encoding="utf-8")
    errors=0
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as executor:
        tasks={executor.submit(generate,path,args.out,args.model,taxonomy,instructions):path.stem
               for path in sorted(args.inputs.glob("*.json"),key=lambda p:p.stat().st_size)}
        for task in concurrent.futures.as_completed(tasks):
            try:
                print(tasks[task],task.result(),flush=True)
            except Exception as exc:
                errors+=1
                print(tasks[task],"FAILED",str(exc),flush=True)
    raise SystemExit(1 if errors else 0)
