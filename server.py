"""The website: serves the page in web/ and connects it to the code in backend/.

Run:  python -m uvicorn server:app --reload     then open http://127.0.0.1:8000
"""

import mimetypes
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend.common import AppError, missing_keys
from backend.ingestion import process_and_index_pdf
from backend.rag_chain import generate_rag_response

load_dotenv()

# Some Windows computers label these files wrongly, and browsers then refuse to run them
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/javascript", ".mjs")

MAX_FILE = 20_000_000  # bytes

app = FastAPI(title="PDF question answering")


@app.exception_handler(AppError)
async def show_problem(_, problem: AppError):
    return JSONResponse({"detail": str(problem)}, status_code=422)


@app.get("/api/status")
def status():
    return {"missing_keys": missing_keys()}


@app.post("/api/read")
async def read(request: Request, name: str = "document.pdf"):
    """Read an uploaded PDF. The file itself is not kept, only its text goes to Pinecone."""
    body = bytearray()
    async for piece in request.stream():
        body += piece
        if len(body) > MAX_FILE:
            raise HTTPException(413, "This PDF is larger than 20 MB. Try a smaller file.")
    return await run_in_threadpool(process_and_index_pdf, name[:200], bytes(body))


class Question(BaseModel):
    question: str = Field(min_length=1, max_length=500)
    namespace: str = Field(pattern=r"^[a-z0-9-]*-[0-9a-f]{16}$")  # which document, as given by /api/read
    passages: int = Field(5, ge=1, le=10)
    minimum: float = Field(0.4, ge=0, le=1)


@app.post("/api/ask")
def ask(q: Question):
    return generate_rag_response(q.question.strip(), q.namespace, top_k=q.passages, threshold=q.minimum)


app.mount("/", StaticFiles(directory=Path(__file__).parent / "web", html=True), name="web")
