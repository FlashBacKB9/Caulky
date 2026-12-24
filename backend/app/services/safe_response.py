"""Cabeceras que impiden que un fichero subido se ejecute dentro de la aplicación.

Los adjuntos se sirven en el mismo origen que la API: un HTML o un SVG abierto ahí tendría la
sesión del usuario. Solo se muestran en el navegador los tipos de la lista; cualquier otro se
descarga. Al ir en un middleware vale para todas las rutas, también las que se añadan.
"""
import re

from starlette.middleware.base import BaseHTTPMiddleware

_INLINE = re.compile(
    r"^(image/(?!svg)[\w.-]+|audio/[\w.+-]+|video/[\w.+-]+"
    r"|application/(pdf|json|octet-stream|problem\+json)"
    r"|text/(plain|csv|markdown|event-stream))$"
)
# La documentación de la API: HTML que genera el servidor, no un fichero subido
_OWN_HTML = {"/api/docs"}


def is_inline_safe(content_type: str) -> bool:
    return bool(_INLINE.match(content_type.split(";")[0].strip().lower()))


class SafeResponseMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        response = await call_next(request)
        path = request.url.path
        if not path.startswith("/api/"):
            return response
        response.headers["X-Content-Type-Options"] = "nosniff"
        content_type = response.headers.get("content-type")
        if content_type and path not in _OWN_HTML and not is_inline_safe(content_type):
            disposition = response.headers.get("content-disposition", "")
            if not disposition:
                response.headers["Content-Disposition"] = "attachment"
            elif not disposition.lower().startswith("attachment"):
                _, _, rest = disposition.partition(";")
                response.headers["Content-Disposition"] = "attachment" + (";" + rest if rest else "")
            response.headers["Content-Security-Policy"] = "sandbox; default-src 'none'"
        return response
