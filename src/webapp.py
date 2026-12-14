"""API + static host for the web UI: upload PDF / image / CSV / XML -> XRechnung 3.0 UBL -> KoSIT validation -> PDF.

The frontend is the Vite app in web/ (built into src/static).
Run:  uv run src/webapp.py            (opens http://127.0.0.1:8765)
Dev:  cd web && npm run dev           (Vite on :5173, /api proxied here)
Everything stays on this machine; uploads are kept in memory only for the session.
"""
from __future__ import annotations

import os
import sys
import tempfile
import threading
import uuid
from collections import OrderedDict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import FileResponse, HTMLResponse, JSONResponse, Response
from starlette.routing import Mount, Route
from starlette.staticfiles import StaticFiles

from einvoice.ingest import ENGINES, docling_available
from einvoice.model import Invoice
from einvoice.pipeline import Outcome, build, process

STATIC = Path(__file__).parent / "static"
MAX_UPLOAD = 25 * 1024 * 1024
_results: "OrderedDict[str, Outcome]" = OrderedDict()
_lock = threading.Lock()


def _keep(o: Outcome) -> dict:
    rid = uuid.uuid4().hex[:12]
    with _lock:
        _results[rid] = o
        while len(_results) > 50:
            _results.popitem(last=False)
    return {"id": rid, **o.as_dict()}


def _get(rid: str) -> Outcome:
    with _lock:
        o = _results.get(rid)
    if o is None:
        raise KeyError(rid)
    return o


async def index(_: Request):
    return FileResponse(STATIC / "index.html")


async def upload(request: Request):
    form = await request.form(max_part_size=MAX_UPLOAD)
    f = form.get("file")
    if f is None or not getattr(f, "filename", ""):
        return JSONResponse({"error": "No file uploaded."}, 400)
    engine = str(form.get("engine") or "auto")
    if engine not in ENGINES:
        return JSONResponse({"error": f"engine must be one of {ENGINES}"}, 400)
    data = await f.read()
    suffix = Path(f.filename).suffix.lower()
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / f"upload{suffix}"
        p.write_bytes(data)
        try:
            o = await _run(process, p, engine)
        except Exception as e:  # surface parse problems to the UI instead of a 500
            return JSONResponse({"error": f"{type(e).__name__}: {e}"}, 422)
    return JSONResponse({"filename": f.filename, **_keep(o)})


async def engines(_: Request):
    return JSONResponse({"docling": docling_available()})


async def rebuild(request: Request):
    body = await request.json()
    try:
        o = await _run(build, Invoice.from_dict(body.get("invoice") or {}), [])
    except Exception as e:
        return JSONResponse({"error": f"{type(e).__name__}: {e}"}, 422)
    return JSONResponse(_keep(o))


async def artifact(request: Request):
    rid, what = request.path_params["rid"], request.path_params["what"]
    try:
        o = _get(rid)
    except KeyError:
        return JSONResponse({"error": "Result expired, upload again."}, 404)
    name = "".join(c if c.isalnum() or c in "-_." else "_" for c in (o.invoice.number or "invoice"))
    dl = request.query_params.get("download")
    disp = lambda fn: {"Content-Disposition": f'{"attachment" if dl else "inline"}; filename="{fn}"'}
    if what == "pdf":
        return Response(o.pdf, media_type="application/pdf", headers=disp(f"{name}.pdf"))
    if what == "xml":
        return Response(o.xml, media_type="application/xml", headers=disp(f"{name}.xrechnung.xml"))
    if what == "report":
        return HTMLResponse(o.validation.report_html or "<p>No report.</p>")
    if what == "report-xml":
        return Response(o.validation.report_xml, media_type="application/xml", headers=disp(f"{name}.report.xml"))
    if what == "original-report" and o.original_validation:
        return HTMLResponse(o.original_validation.report_html or "<p>No report (no scenario matched).</p>")
    return JSONResponse({"error": "unknown"}, 404)


async def _run(fn, *args):
    from starlette.concurrency import run_in_threadpool

    return await run_in_threadpool(fn, *args)


app = Starlette(routes=[
    Route("/", index),
    Route("/api/upload", upload, methods=["POST"]),
    Route("/api/build", rebuild, methods=["POST"]),
    Route("/api/engines", engines),
    Route("/api/{rid}/{what}", artifact),
    Mount("/assets", StaticFiles(directory=STATIC / "assets"), name="assets"),
])


def serve(port: int = 8765, open_browser: bool = True) -> str:
    """Start the server (blocking). Used by `uv run src/webapp.py`."""
    import uvicorn

    url = f"http://127.0.0.1:{port}"
    if open_browser:
        import webbrowser

        threading.Timer(1.0, lambda: webbrowser.open(url)).start()
    print(f"XRechnung validator UI on {url}", file=sys.stderr)
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")
    return url


_bg: tuple[threading.Thread, int] | None = None


def serve_in_background(port: int = 8765) -> str:
    """Start the server once in a daemon thread (used by the MCP tool `open_validator_ui`)."""
    global _bg
    if _bg is None or not _bg[0].is_alive():
        import uvicorn

        server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning"))
        t = threading.Thread(target=server.run, daemon=True, name="validator-ui")
        t.start()
        _bg = (t, port)
    return f"http://127.0.0.1:{_bg[1]}"


if __name__ == "__main__":
    serve(int(os.environ.get("PORT", "8765")), open_browser="--no-browser" not in sys.argv)
