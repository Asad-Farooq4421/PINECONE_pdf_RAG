"""Read a PDF, cut it into passages and store them in Pinecone."""
import hashlib
import logging
import os
import re
import tempfile
import time

from langchain_community.document_loaders import PyPDFLoader
from langchain_text_splitters import RecursiveCharacterTextSplitter
from pinecone import Pinecone, ServerlessSpec

from backend.common import INDEX_NAME, AppError, get_embeddings, require_key, service_error

UPSERT_BATCH = 100
INDEX_WAIT_SECONDS = 30
MAX_PAGES = 300

logger = logging.getLogger(__name__)


def make_namespace(file_name, data, chunk_size, chunk_overlap):
    """
    One namespace per document and passage size.

    The file name alone is not enough: "a b.pdf" and "a_b.pdf" clean up to the same
    text, and a new version of a file would mix with the old one. Hashing the
    contents keeps them apart, and reading the same file twice reuses its namespace.
    """
    readable = re.sub(r"[^a-z0-9]+", "-", file_name.lower()).strip("-")[:40]
    digest = hashlib.sha256(data + f"|{chunk_size}|{chunk_overlap}".encode()).hexdigest()[:16]
    return f"{readable}-{digest}"


def load_pages(data):
    """Return one LangChain document per PDF page."""
    with tempfile.NamedTemporaryFile(delete=False, suffix=".pdf") as tmp_file:
        tmp_file.write(data)
    try:
        return PyPDFLoader(tmp_file.name, extraction_mode="layout").load()
    except Exception as exc:
        logger.exception("PDF failed to open")
        raise AppError(
            "This PDF could not be opened. It may be damaged or password protected. Try another copy."
        ) from exc
    finally:
        os.remove(tmp_file.name)


def split_pages(pages, chunk_size, chunk_overlap):
    """Cut each page into passages. A passage never runs across two pages."""
    splitter = RecursiveCharacterTextSplitter(chunk_size=chunk_size, chunk_overlap=chunk_overlap)
    return [
        # PyPDFLoader counts pages from 0. This is the only place that adds 1.
        {"text": chunk.page_content, "page": chunk.metadata["page"] + 1}
        for chunk in splitter.split_documents(pages)
    ]


def wait_until_searchable(index, namespace, expected):
    """Pinecone takes a moment before new vectors can be found."""
    deadline = time.time() + INDEX_WAIT_SECONDS
    while time.time() < deadline:
        summary = index.describe_index_stats().namespaces.get(namespace)
        if summary and summary.vector_count >= expected:
            return
        time.sleep(1)
    raise AppError("Pinecone is still saving this PDF. Wait a minute, then try again.")


def process_and_index_pdf(file_name, data, index_name=INDEX_NAME, chunk_size=800, chunk_overlap=50):
    """Store the PDF and return its namespace, page count and passage count."""
    api_key = require_key("PINECONE_API_KEY")
    pages = load_pages(data)
    if len(pages) > MAX_PAGES:
        raise AppError(f"This PDF has {len(pages)} pages. The limit is {MAX_PAGES}. Split it into smaller files.")
    passages = split_pages(pages, chunk_size, chunk_overlap)
    if not passages:
        raise AppError(
            "No text was found in this PDF. It may be a scan, and this app cannot read text from images."
        )

    namespace = make_namespace(file_name, data, chunk_size, chunk_overlap)
    vectors = get_embeddings().embed_documents([p["text"] for p in passages])
    records = [
        {
            "id": f"chunk-{i}",
            "values": vector,
            "metadata": {**passage, "source_name": file_name},
        }
        for i, (passage, vector) in enumerate(zip(passages, vectors))
    ]

    try:
        pc = Pinecone(api_key=api_key)
        if index_name not in [idx.name for idx in pc.list_indexes()]:
            pc.create_index(
                name=index_name,
                dimension=384,
                metric="cosine",
                spec=ServerlessSpec(cloud="aws", region="us-east-1"),
            )
        index = pc.Index(index_name)
        for start in range(0, len(records), UPSERT_BATCH):
            index.upsert(vectors=records[start : start + UPSERT_BATCH], namespace=namespace)
        wait_until_searchable(index, namespace, len(records))
    except AppError:
        raise
    except Exception as exc:
        raise service_error("Pinecone", "PINECONE_API_KEY", exc) from exc

    return {"namespace": namespace, "pages": len(pages), "passages": len(passages)}
