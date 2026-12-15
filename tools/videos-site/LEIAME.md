# Vídeos "NEXUS em ação" do site

Gera os 3 vídeos verticais narrados de `site/videos/`.

1. `pip install edge-tts qrcode`
2. `python3 build.py` cria a narração (voz pt-BR Thalita) e as páginas animadas em /tmp/vid2.
3. `node render.js 1` (2, 3) grava cada vídeo em 1080×1920 com o Playwright e o ffmpeg.

Roteiros e telas ficam em `content.py`. Só prometa o que o app entrega hoje.
