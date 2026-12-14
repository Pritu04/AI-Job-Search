import io
import fitz  # PyMuPDF
from docx import Document
from fastapi import FastAPI, File, HTTPException, UploadFile

app = FastAPI(title="CareerMatch Resume Processing Service", version="1.0.0")


@app.get("/health")
def health():
    return {"status": "ok", "engine": "pymupdf+python-docx"}


@app.post("/extract")
async def extract_resume(file: UploadFile = File(...)):
    content = await file.read()
    if len(content) > 5 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="File exceeds 5MB limit")

    filename = (file.filename or "").lower()
    if filename.endswith(".pdf") or content[:4] == b"%PDF":
        try:
            doc = fitz.open(stream=content, filetype="pdf")
            text = "\n".join(page.get_text("text") for page in doc).strip()
            doc.close()
            return {"text": text, "format": "pdf"}
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"PDF parse error: {exc}") from exc

    if filename.endswith(".docx") or content[:2] == b"PK":
        try:
            docx_doc = Document(io.BytesIO(content))
            paragraphs = [p.text for p in docx_doc.paragraphs if p.text.strip()]
            for table in docx_doc.tables:
                for row in table.rows:
                    row_text = " | ".join(cell.text.strip() for cell in row.cells if cell.text.strip())
                    if row_text:
                        paragraphs.append(row_text)
            return {"text": "\n".join(paragraphs).strip(), "format": "docx"}
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"DOCX parse error: {exc}") from exc

    raise HTTPException(status_code=400, detail="Unsupported file format; upload PDF or DOCX")
