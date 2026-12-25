"""Find the passages closest to a question and have Groq answer from them."""
import os

from groq import Groq
from langchain_pinecone import PineconeVectorStore

from backend.common import INDEX_NAME, AppError, get_embeddings, require_key, service_error

DEFAULT_MODEL = "openai/gpt-oss-120b"
NOT_AVAILABLE = "The answer is not available in the provided document."

SYSTEM_PROMPT = """
You are an expert precise RAG assistant. Answer the user question based ONLY on the provided context snippets below.
Extract and state the facts directly and accurately from the context.

If the context snippets do NOT contain the information needed to answer the question, state EXACTLY:
"{not_available}"

Do not use outside knowledge, extrapolate, or make assumptions.

CONTEXT SNIPPETS:
{context}
"""


def find_passages(query, index_name, namespace, top_k):
    """Return the closest passages in this document's namespace, best match first."""
    api_key = require_key("PINECONE_API_KEY")
    embeddings = get_embeddings()
    try:
        store = PineconeVectorStore(
            index_name=index_name,
            embedding=embeddings,
            namespace=namespace,
            pinecone_api_key=api_key,
        )
        results = store.similarity_search_with_score(query, k=top_k)
    except Exception as exc:
        raise service_error("Pinecone", "PINECONE_API_KEY", exc) from exc

    # The stored page is already the real page number. Pinecone returns it as 3.0, not 3.
    return [
        {"text": doc.page_content, "page": int(doc.metadata["page"]), "score": float(score)}
        for doc, score in results
    ]


def ask_groq(query, passages):
    api_key = require_key("GROQ_API_KEY")
    model = os.getenv("GROQ_MODEL", "").strip() or DEFAULT_MODEL
    context = "\n".join(f"--- Excerpt (Page {p['page']}) ---\n{p['text']}\n" for p in passages)
    # gpt-oss models think before answering, and that thinking counts towards the token limit.
    options = {"reasoning_effort": "low"} if model.startswith("openai/gpt-oss") else {}
    try:
        completion = Groq(api_key=api_key).chat.completions.create(
            model=model,
            messages=[
                {
                    "role": "system",
                    "content": SYSTEM_PROMPT.format(not_available=NOT_AVAILABLE, context=context),
                },
                {"role": "user", "content": query},
            ],
            temperature=0.0,
            max_completion_tokens=1024,
            **options,
        )
    except Exception as exc:
        raise service_error("Groq", "GROQ_API_KEY", exc) from exc

    answer = (completion.choices[0].message.content or "").strip()
    if not answer:
        raise AppError("Groq sent back an empty answer. Try asking again.")
    return answer


def generate_rag_response(query, namespace, index_name=INDEX_NAME, top_k=5, threshold=0.4):
    """
    Answer a question from one document.

    status is "answered", "not_in_document" (the model found no answer in the passages)
    or "below_minimum" (no passage matched well enough, so the model was never asked).
    """
    found = find_passages(query, index_name, namespace, top_k)
    best_score = max((p["score"] for p in found), default=None)
    passages = [p for p in found if p["score"] >= threshold]

    if not passages:
        return {
            "status": "below_minimum",
            "answer": NOT_AVAILABLE,
            "sources": [],
            "best_score": best_score,
        }

    answer = ask_groq(query, passages)
    missing = "answer is not available" in answer.lower()
    return {
        "status": "not_in_document" if missing else "answered",
        "answer": answer,
        "sources": passages,
        "best_score": best_score,
    }
