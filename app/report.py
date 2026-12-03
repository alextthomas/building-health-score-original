"""Executive summary + 'ask the documents' Q&A. Uses ONLY verified, cited facts."""
from __future__ import annotations

import json
import re

import numpy as np

from app import llm

SUMMARY_SYSTEM = """You write concise condominium risk summaries for mortgage underwriters and insurers.
Use ONLY the facts provided. Do not invent numbers. After every sentence containing a fact, cite its
source exactly as given, in the form [01_budget.pdf p.1].
Reserve funding: >=70% funded is strong, 30-70% fair, <30% weak - never call a strong fund underfunded.
Low-severity flags are minor maintenance items, not structural concerns.
Lead with the most material risks (or strengths, if the building is healthy). Do not restate the score.
Tone: neutral, professional, specific. 110-160 words. One paragraph, no headings, no bullet points."""


def executive_summary(name: str, facts: dict, red_flags: list[dict], sa: dict, score: dict, fannie_summary: str) -> str:
    vf = {k: {"value": v["value"], "source": f"{v['doc']} p.{v['page']}"} for k, v in facts.items() if v.get("verified")}
    flags = [{"title": f["title"], "detail": f["detail"], "source": f"{f['doc']} p.{f['page']}"} for f in red_flags if f.get("verified")][:10]
    payload = {
        "building": name,
        "building_health_score": score["overall"], "band": score["band"],
        "model_forecast_special_assessment_3y (model output - do not cite a document for it)": f"{sa['probability']:.0%}",
        "top_model_drivers": [f"{d['label']} {d['direction']} risk" for d in sa["drivers"][:4]],
        "fannie_mae_status": fannie_summary,
        "verified_facts": vf, "red_flags": flags,
    }
    text = llm.chat_text(SUMMARY_SYSTEM, json.dumps(payload, indent=1))
    return clean_citations(text)


def clean_citations(text: str) -> str:
    """Keep only well-formed [file.pdf p.N] citations; split combined ones; drop junk like [doc]."""
    def fix(m):
        parts = re.findall(r"[\w.\-]+\.pdf p\.\d+", m.group(1))
        return " " + " ".join(f"[{p}]" for p in parts) if parts else ""
    text = re.sub(r"\s*\[([^\]]*)\]", fix, text)
    return re.sub(r"\s+([.,;])", r"\1", text).strip()


# ---- Ask-the-documents (retrieval over page chunks with local embeddings) ----

def build_index(pages_by_doc: dict[str, list[str]]) -> dict:
    chunks = []
    for doc, pages in pages_by_doc.items():
        for i, text in enumerate(pages, 1):
            paras = [p.strip() for p in text.split("\n\n") if p.strip()] or [text]
            buf = ""
            for p in paras:
                if len(buf) + len(p) > 900 and buf:
                    chunks.append({"doc": doc, "page": i, "text": buf}); buf = ""
                buf += p + "\n"
            if buf.strip():
                chunks.append({"doc": doc, "page": i, "text": buf})
    vecs = llm.embed([c["text"] for c in chunks]) if chunks else []
    return {"chunks": chunks, "vectors": vecs, "embed_model": llm.EMBED_ID}


def refresh_index(index: dict) -> bool:
    """Re-embed an index built with a different embedding model. Returns True if it changed.
    Vectors from different models aren't comparable (indexes built before this field existed
    used Ollama's nomic-embed-text)."""
    if not index.get("chunks") or index.get("embed_model", "ollama:nomic-embed-text") == llm.EMBED_ID:
        return False
    index["vectors"] = llm.embed([c["text"] for c in index["chunks"]])
    index["embed_model"] = llm.EMBED_ID
    return True


QA_SYSTEM = """Answer the question using ONLY the excerpts. Cite each claim as [doc p.N].
If the excerpts do not contain the answer, say "Not found in the document package." Keep it under 120 words."""


def ask(index: dict, question: str, k: int = 6) -> dict:
    if not index.get("chunks"):
        return {"answer": "No documents indexed.", "sources": []}
    q = np.array(llm.embed([question])[0])
    M = np.array(index["vectors"])
    sims = M @ q / (np.linalg.norm(M, axis=1) * np.linalg.norm(q) + 1e-9)
    top = np.argsort(-sims)[:k]
    ex = [index["chunks"][i] for i in top]
    ctx = "\n\n".join(f"[{c['doc']} p.{c['page']}]\n{c['text']}" for c in ex)
    ans = llm.chat_text(QA_SYSTEM, f"Excerpts:\n{ctx}\n\nQuestion: {question}")
    return {"answer": ans, "sources": [{"doc": c["doc"], "page": c["page"], "score": round(float(sims[i]), 3)} for c, i in zip(ex, top)]}
