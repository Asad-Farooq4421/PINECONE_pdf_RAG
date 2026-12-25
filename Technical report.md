# Technical report: PDF question answering with Pinecone

## Goal
Answer questions about a PDF from its own text, and show where each answer came from.

## Reading the PDF
- **Text:** `PyPDFLoader` with `extraction_mode="layout"`, which tries to keep the spacing of the page. It returns one document per page.
- **Passages:** `RecursiveCharacterTextSplitter`, 300 to 1,500 characters (1,000 by default) with a 50 character overlap.
- **Embeddings:** `sentence-transformers/all-MiniLM-L6-v2`, 384 dimensions. Chosen because it is small, runs without a graphics card and has no API cost.

## Storing it in Pinecone
- **Index:** serverless, cosine metric, 384 dimensions.
- **Namespaces:** one per document and passage length. The name includes a hash of the file contents, so two files with similar names stay apart.
- **Metadata:** each vector stores `text`, `page` (counted from 1) and `source_name`.

## Answering
- The closest passages are fetched from the document's namespace only.
- Passages below the minimum match (0.40 by default) are dropped. If none remain, the language model is not called.
- The rest go to Groq (`openai/gpt-oss-120b`) at temperature 0, with an instruction to use only those passages and to say when the answer is missing. This lowers the risk of invented answers but does not remove it.

## Problems found and fixed
- **Page numbers one too high:** 1 was added both when storing and when displaying. It is now added once, when storing.
- **Documents could mix:** namespaces came from the file name alone, so similar names or a new version of a file shared one. The name now includes a content hash.
- **Text cut before the model saw it:** the full passage is now sent to the model.
- **Retired model:** Groq shut down `llama-3.3-70b-versatile` for free and developer accounts on 16 August 2026, so the default model was changed.

## Not measured
Answer accuracy and retrieval quality have not been tested on a labelled set of questions.
