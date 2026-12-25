"""Pieces shared by reading a PDF and answering a question."""
import logging
import os
from functools import lru_cache

from langchain_community.embeddings import HuggingFaceEmbeddings

INDEX_NAME = "pdf-rag-index"
EMBEDDING_MODEL = "sentence-transformers/all-MiniLM-L6-v2"  # 384 numbers per text
REQUIRED_KEYS = ["PINECONE_API_KEY", "GROQ_API_KEY"]

logger = logging.getLogger(__name__)


class AppError(Exception):
    """A problem whose message can be shown to the user as it is."""


def missing_keys():
    """Names of the required keys that are absent or blank."""
    return [name for name in REQUIRED_KEYS if not os.getenv(name, "").strip()]


def require_key(name):
    value = os.getenv(name, "").strip()
    if not value:
        raise AppError(f"{name} is missing. Add it to the .env file, then restart the app.")
    return value


@lru_cache(maxsize=1)
def get_embeddings():
    """Load the embedding model once. PDFs and questions must use the same one."""
    try:
        return HuggingFaceEmbeddings(model_name=EMBEDDING_MODEL)
    except Exception as exc:
        logger.exception("Embedding model failed to load")
        raise AppError(
            "The text model could not be loaded. The first run downloads it from "
            "Hugging Face, so check your internet connection and try again."
        ) from exc


def service_error(service, key_name, exc):
    """Turn a Pinecone or Groq failure into a message that says what to do."""
    logger.error("%s request failed", service, exc_info=exc)
    status = getattr(exc, "status_code", None) or getattr(exc, "status", None)
    if status == 401:
        return AppError(f"{service} did not accept the key. Check {key_name} in the .env file.")
    if status == 403:
        return AppError(f"{service} refused the request. Check {key_name} and the limits of your plan.")
    if status == 429:
        return AppError(f"The {service} usage limit was reached. Wait a little, then try again.")
    if status == 404 and service == "Groq":
        return AppError("Groq does not offer this model. Set GROQ_MODEL in the .env file to a current one.")
    if status:
        return AppError(f"{service} returned an error (code {status}). Try again in a moment.")
    return AppError(f"{service} could not be reached. Check your internet connection and try again.")
