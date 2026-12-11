"""Converte UM documento (PDF, DOCX, PPTX, XLSX, XLS, EPUB, HTML) em Markdown com o markitdown.

Chamado pelo Hub (apps/hub/src/markitdown.ts) para cada anexo de documento antes de ele chegar a
qualquer IA: o texto em Markdown custa uma fração dos tokens do PDF lido página a página como imagem.

Uso:  python markitdown_convert.py <entrada> <saida.md>
Saída padrão: UMA linha JSON  {"ok": true, "chars": N}  ou  {"ok": false, "error": "..."}.
O Markdown vai para o ARQUIVO (UTF-8), nunca para o stdout: o console do Windows não é UTF-8 e
acentos virariam lixo no caminho até o Hub.
"""
import json
import sys


def main() -> int:
    if len(sys.argv) != 3:
        print(json.dumps({"ok": False, "error": "uso: markitdown_convert.py <entrada> <saida.md>"}))
        return 2
    src, dst = sys.argv[1], sys.argv[2]
    try:
        from markitdown import MarkItDown  # import tardio: a mensagem de "não instalado" fica legível
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": f"markitdown indisponível: {exc}"}))
        return 3
    try:
        # Sem plugins e sem LLM: conversão local, determinística, nada sai da máquina.
        result = MarkItDown(enable_plugins=False).convert(src)
        text = (result.text_content or "").strip()
        with open(dst, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text + "\n")
        print(json.dumps({"ok": True, "chars": len(text)}))
        return 0
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": f"{type(exc).__name__}: {str(exc)[:300]}"}))
        return 1


if __name__ == "__main__":
    sys.exit(main())
