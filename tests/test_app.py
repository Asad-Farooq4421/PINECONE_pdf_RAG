"""Checks the app without real keys. Pinecone and Groq are replaced by small stand-ins."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import server
from backend import ingestion, rag_chain

client = TestClient(server.app)
SAMPLE = Path(server.__file__).parent / "web" / "sample.pdf"
DOCUMENT = "sample-0123456789abcdef"


def ask(**extra):
    return client.post("/api/ask", json={"question": "How many books?", "namespace": DOCUMENT, **extra})


def test_page_numbers_are_exact():
    pages = ingestion.load_pages(SAMPLE.read_bytes())
    passages = ingestion.split_pages(pages, 800, 50)
    assert {p["page"] for p in passages if "Reading room rules" in p["text"]} == {3}
    assert min(p["page"] for p in passages) == 1


def test_same_name_different_contents_stay_apart():
    first = ingestion.make_namespace("a b.pdf", b"one", 800, 50)
    assert first != ingestion.make_namespace("a_b.pdf", b"two", 800, 50)


def test_weak_matches_never_reach_the_language_model(monkeypatch):
    monkeypatch.setattr(rag_chain, "find_passages", lambda *a: [{"text": "x", "page": 1, "score": 0.2}])
    monkeypatch.setattr(rag_chain, "ask_groq", lambda *a: pytest.fail("the model was asked"))
    answer = ask().json()
    assert answer["status"] == "below_minimum"
    assert answer["best_score"] == 0.2


def test_answer_comes_with_its_sources(monkeypatch):
    found = [{"text": "six books", "page": 2, "score": 0.7}, {"text": "weak", "page": 1, "score": 0.1}]
    monkeypatch.setattr(rag_chain, "find_passages", lambda *a: found)
    monkeypatch.setattr(rag_chain, "ask_groq", lambda *a: "Six books.")
    answer = ask().json()
    assert answer["status"] == "answered"
    assert [s["page"] for s in answer["sources"]] == [2]


def test_missing_key_is_named(monkeypatch):
    monkeypatch.delenv("PINECONE_API_KEY", raising=False)
    reply = client.post("/api/read?name=sample.pdf", content=SAMPLE.read_bytes())
    assert reply.status_code == 422
    assert "PINECONE_API_KEY" in reply.json()["detail"]


def test_bad_input_is_refused(monkeypatch):
    monkeypatch.setenv("PINECONE_API_KEY", "test")
    assert "could not be opened" in client.post("/api/read", content=b"not a pdf").json()["detail"]
    assert client.post("/api/read", content=b"x" * 20_000_001).status_code == 413
    assert ask(namespace="someone else's").status_code == 422
