# Vídeos de demonstração (Instagram) com telas reais do NEXUS

Só para as redes sociais (não vão para o site). Loja fictícia, dados inventados.

1. Backend e frontend locais com um Postgres vazio; `captura/seed*.mjs` cria a loja de exemplo pela API.
2. `captura/c_*.js` grava cada cena quadro a quadro (Playwright, 1280×880, DPR 2) em /tmp/demo/cap/<cena>.
3. `python3 demo.py roupas` gera narração (edge-tts, ../videos-site/tts.py) e a página animada em /tmp/demo/out/roupas.
4. `node render.js roupas` grava 1080×1920 a 30 fps; `python3 mix.py roupas` junta trilha, efeitos e narração (final.mp4).

Roteiro de cada vídeo: `roupas.py` (cenas, câmera por quadro, destaques, sons). Só prometa o que o app entrega hoje.
