import html
from pathlib import Path

import streamlit as st
from dotenv import load_dotenv

load_dotenv(Path(__file__).parent / ".env")

from backend.common import AppError, missing_keys
from backend.ingestion import process_and_index_pdf
from backend.rag_chain import generate_rag_response

st.set_page_config(page_title="PDF question answering", layout="centered")

state = st.session_state
state.setdefault("document", None)  # the PDF that has been read
state.setdefault("read_error", None)  # (file_id, message) when reading failed
state.setdefault("history", [])  # newest question first


def read_document(file, chunk_size):
    """Read the uploaded PDF and remember it, or remember why it failed."""
    state.document = None
    state.read_error = None
    try:
        with st.spinner(f"Reading {file.name}. The first PDF takes longer while the text model loads."):
            details = process_and_index_pdf(file, chunk_size=chunk_size)
        state.document = {**details, "file_id": file.file_id, "name": file.name, "chunk_size": chunk_size}
    except AppError as error:
        state.read_error = (file.file_id, str(error))


def show_answer(item):
    if item["status"] == "below_minimum":
        if item["best_score"] is None:
            st.warning("No passages were found for this PDF. Remove it, then upload it again.")
        else:
            st.warning(
                f"No answer. The closest passage scored {item['best_score']:.3f}, below the "
                f"minimum match of {item['threshold']:.2f}. Reword the question, or lower the "
                "minimum in Search settings."
            )
    elif item["status"] == "not_in_document":
        st.warning("The answer was not found in the closest passages.")
    else:
        # A dollar sign would otherwise start a maths formula.
        st.markdown(item["answer"].replace("$", "\\$"))


def show_passages(item):
    for passage in item["sources"]:
        with st.container(border=True):
            st.markdown(f"**Page {passage['page']}** &nbsp; Match score {passage['score']:.3f}")
            text = html.escape(" ".join(passage["text"].split()))
            st.html(f'<div style="overflow-wrap: anywhere; line-height: 1.6">{text}</div>')


# Streamlit puts white text on the pale blue button, which is hard to read.
st.html("<style>button[kind='primaryFormSubmit']:enabled, button[kind='primaryFormSubmit']:enabled * { color: #111724; }</style>")

st.title("PDF question answering")
st.write("Upload a PDF and ask about it. Each answer comes with the passages it was based on.")

missing = missing_keys()
if missing:
    names = " and ".join(f"`{name}`" for name in missing)
    st.error(
        f"{names} {'is' if len(missing) == 1 else 'are'} missing. Copy `.env.example` to `.env`, "
        "add what is missing, then restart the app."
    )

# Upload
uploaded = st.file_uploader("Your PDF", type=["pdf"], disabled=bool(missing))
status_area = st.container()

with st.expander("Search settings"):
    chunk_size = st.slider(
        "Passage length, in characters", 300, 1500, 1000, 50,
        help="The PDF is cut into passages of up to this length. Shorter passages are more exact, longer ones keep more context.",
    )
    top_k = st.slider(
        "Passages to fetch", 1, 10, 5,
        help="How many of the closest passages are used for each question.",
    )
    threshold = st.slider(
        "Minimum match", 0.0, 1.0, 0.40, 0.05,
        help="Passages that score below this are ignored. If none reach it, no answer is given.",
    )

with status_area:
    if uploaded is None:
        state.document = None
        state.read_error = None
    else:
        is_read = state.document and state.document["file_id"] == uploaded.file_id
        has_failed = state.read_error and state.read_error[0] == uploaded.file_id
        if not is_read and not has_failed:
            read_document(uploaded, chunk_size)

    if state.read_error:
        st.error(state.read_error[1])
        if st.button("Try again"):
            state.read_error = None
            st.rerun()
    elif state.document:
        doc = state.document
        st.caption(f"Ready. Pages: {doc['pages']}. Passages: {doc['passages']}.")
        if doc["chunk_size"] != chunk_size:
            st.caption(f"This PDF was read with a passage length of {doc['chunk_size']}.")
            if st.button(f"Read again with {chunk_size}"):
                read_document(uploaded, chunk_size)
                st.rerun()

# Ask
document = state.document
with st.form("question_form", border=False):
    question = st.text_input(
        "Your question",
        placeholder="What would you like to know?" if document else "Upload a PDF first",
        disabled=document is None,
    ).strip()
    asked = st.form_submit_button("Ask", type="primary", disabled=document is None)

ask_failed = False
if asked and document:
    if not question:
        st.warning("Type a question first.")
    else:
        try:
            with st.spinner("Looking for the closest passages."):
                result = generate_rag_response(
                    question, document["namespace"], top_k=top_k, threshold=threshold
                )
            state.history.insert(0, {
                **result,
                "question": question,
                "threshold": threshold,
                "document": document["name"],
                "namespace": document["namespace"],
            })
        except AppError as error:
            ask_failed = True
            st.error(str(error))

# Answer: the newest question, if it was about the PDF that is open now
earlier = state.history
if earlier and document and not ask_failed and earlier[0]["namespace"] == document["namespace"]:
    latest, earlier = earlier[0], earlier[1:]
    st.subheader("Answer")
    st.caption(latest["question"].replace("$", "\\$"))
    show_answer(latest)
    if latest["sources"]:
        st.subheader("Source passages")
        show_passages(latest)

if earlier:
    st.subheader("Earlier questions")
    for item in earlier:
        with st.expander(item["question"].replace("$", "\\$")):
            st.caption(item["document"])
            show_answer(item)
            pages = sorted({p["page"] for p in item["sources"]})
            if pages:
                st.caption("Source pages: " + ", ".join(map(str, pages)))
