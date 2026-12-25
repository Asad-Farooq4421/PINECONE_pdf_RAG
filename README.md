# PDF question answering

Upload a PDF, ask a question in plain words, and get an answer with the passages it was based on. Each passage shows its page number and match score.

## Run it

You need Python 3.10 or newer, a [Pinecone](https://www.pinecone.io/) key and a [Groq](https://console.groq.com/) key.

```bash
pip install -r requirements.txt
cp .env.example .env    # then fill in the two keys
streamlit run app.py
```

The first PDF takes longer because the embedding model is downloaded from Hugging Face.

## How it works

1. `pypdf` reads the text of each page.
2. The text is cut into passages of up to 1,000 characters with a 50 character overlap. A passage never crosses a page, so its page number is exact.
3. `all-MiniLM-L6-v2` turns each passage into 384 numbers that represent its meaning. This runs on your computer.
4. The passages are stored in Pinecone. Each document has its own namespace, named from the file name and a hash of its contents, so documents do not mix.
5. A question is turned into numbers the same way, and Pinecone returns the closest passages by cosine similarity.
6. Passages below the minimum match (0.40 by default) are dropped. If none are left, the app stops there and the language model is not called.
7. Otherwise Groq answers from the remaining passages. It is told to say so when the answer is not there.

The model is `openai/gpt-oss-120b`. Set `GROQ_MODEL` in `.env` to use another one.

| File | What it does |
| --- | --- |
| `app.py` | The screen |
| `backend/ingestion.py` | Reads, cuts and stores the PDF |
| `backend/rag_chain.py` | Finds passages and asks Groq |
| `backend/common.py` | Shared model, key checks and error messages |

## Limits

- Scanned PDFs are not supported. The PDF must contain real text.
- The language model can still make mistakes. Check the answer against the passages.
- Answer quality has not been measured on a test set.
- PDF text is stored in your Pinecone account and stays there until you delete it. The passages used for an answer are sent to Groq.
- There are no user accounts. Namespaces keep documents apart, but they are not access control.
- Question history lasts only until the browser tab is closed or reloaded.
