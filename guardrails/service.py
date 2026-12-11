"""Local privacy service built on Microsoft Presidio. Runs on 127.0.0.1 only.

The Express API calls it before any text leaves the machine (embedding or LLM calls) and on
the answers that come back. Text is never logged here.
"""

from fastapi import FastAPI
from pydantic import BaseModel, Field

import pii

app = FastAPI(title="Presidio privacy service", docs_url=None, redoc_url=None, openapi_url=None)


class ScanIn(BaseModel):
    text: str = Field(max_length=20000)


class AnonymizeIn(BaseModel):
    texts: list[str] = Field(max_length=1000)
    # natural=True: plain labels for embeddings. natural=False: restorable tokens for LLM prompts.
    natural: bool = False


@app.get("/health")
def health():
    return {"ok": True}


@app.post("/scan")
def scan(body: ScanIn):
    return {"entities": pii.scan(body.text)}


@app.post("/anonymize")
def anonymize(body: AnonymizeIn):
    if any(len(t) > 20000 for t in body.texts):
        return {"error": "text too long"}
    masked, mapping = pii.anonymize_batch(body.texts, natural=body.natural)
    return {"texts": masked, "mapping": mapping}
