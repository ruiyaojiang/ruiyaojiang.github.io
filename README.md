# Ruiyao Jiang -- portfolio and personal website

Source for https://ruiyaojiang.github.io and for the portfolio PDFs (English and Chinese).

One content source builds everything:

- `content/profile.yaml` -- name, positioning, highlights, education, experience, news
- `content/projects/*.yaml` -- one file per project, English (`en`) and Chinese (`zh`) side by side
- `assets/` -- processed media, charts, fonts and the built PDFs
- `templates/` and `static/` -- page templates and styles for the site (`site/`) and the PDF (`print/`)
- `build.py` -- validates content, runs the redaction lint, builds the site and the PDFs

See `UPDATING.md` for the exact commands.
