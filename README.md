# PDF question answering

Open a PDF, ask a question in plain words, and get an answer with its source highlighted on the page.

![A PDF on the left and a place to ask questions about it on the right](docs/screenshot.png)

- The PDF is on the left and your questions are on the right.
- Every answer lists the pages it came from. Choose one to jump to it.
- The passage is marked in light yellow, and the sentence closest to the answer in a stronger yellow.
- A sample PDF is built in.

## Run it

You need Python 3.11 or newer, a [Pinecone](https://www.pinecone.io/) key and a [Groq](https://console.groq.com/) key. Both have free plans.

1. Copy `.env.example` to a new file named `.env` and fill in the two keys.
2. Then run:

```bash
pip install -r requirements.txt
python -m uvicorn server:app --reload
```

3. Open http://127.0.0.1:8000

The first PDF takes longer because the text model is downloaded from Hugging Face.

To run the tests, which need no keys:

```bash
pip install -r requirements-dev.txt
python -m pytest
```

## How it works

1. `pypdf` reads the text of each page.
2. The text is cut into passages of up to 800 characters with a 50 character overlap. A passage never crosses a page, so its page number is exact.
3. `all-MiniLM-L6-v2` turns each passage into 384 numbers that represent its meaning. This runs on your computer.
4. The passages are stored in Pinecone. Each document has its own namespace, named from the file name and a hash of its contents, so documents do not mix.
5. A question is turned into numbers the same way, and Pinecone returns the closest passages by cosine similarity.
6. Passages below the minimum match (0.40 by default) are dropped. If none are left, the app stops there and the language model is not called.
7. Otherwise Groq answers from the remaining passages. It is told to say so when the answer is not there.

The model is `openai/gpt-oss-120b`. Set `GROQ_MODEL` in `.env` to use another one.

| File | What it does |
| --- | --- |
| `server.py` | The website's engine, built with FastAPI |
| `web/` | The page itself. `viewer.js` draws the PDF and the highlights |
| `backend/ingestion.py` | Reads, cuts and stores the PDF |
| `backend/rag_chain.py` | Finds passages and asks Groq |
| `backend/common.py` | Shared model, key checks and error messages |
| `tests/` | Checks page numbers, sources, weak matches and error messages |

PDFs are drawn with [PDF.js](https://mozilla.github.io/pdf.js/) by Mozilla (Apache 2.0 licence, in `web/vendor`).

## Limits

- Scanned PDFs are not supported. The PDF must contain real text.
- The language model can still make mistakes. Check the answer against the passages.
- Answer quality has not been measured on a test set.
- PDF text is stored in your Pinecone account and stays there until you delete it. The passages used for an answer are sent to Groq.
- There are no user accounts. Namespaces keep documents apart, but they are not access control.
- If you put this online, anyone who opens it uses your Pinecone and Groq limits.
- The stronger highlight is chosen by comparing words with the answer. It is a pointer, not proof.
- Question history lasts only until the browser tab is closed or reloaded.
