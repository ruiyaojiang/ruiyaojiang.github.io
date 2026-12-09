# How to update the site and the PDFs

All commands run in a WSL terminal (Ubuntu). Use one terminal for everything below
and call it Terminal A.

## 1. Go to the project (Terminal A)

    cd ~/workspace/portfolio

## 2. Change content

Edit a file in `content/`:

- a new project: copy `content/projects/msr-sim.yaml` to a new name, change `slug`, `order`
  and every `zh` / `en` field. `order` decides the position (10, 20, 30, ...).
- news: add a line at the top of `news:` in `content/profile.yaml`.

Every text field needs both `zh` and `en`; the build stops and names the field if one is missing.

## 3. Check content and redaction (Terminal A)

    .venv/bin/python build.py --check

Expected last line: `11 projects, 0 lint hits` (the project count grows with your projects).
Any `LINT:` line is a problem to fix first (a client name, a colleague's name, an IP address,
a missing media file). The list of blocked words is `lint_terms.txt` (kept off GitHub).

## 4. Preview the site (Terminal A, then a browser)

    .venv/bin/python build.py --site
    python3 -m http.server 8765 -d site

Open http://localhost:8765 in the browser. Stop the server with Ctrl-C.

## 5. Rebuild the PDFs (Terminal A)

    .venv/bin/python build.py --pdf all
    .venv/bin/python build.py --pdf all --private

The first command writes the public PDFs to `assets/pdf/` (these are linked from the site).
The second writes the versions with real-robot photos to `private/pdf/`; that folder never
goes to GitHub. Send those only to people you choose.

## 6. New media (only when you add videos or figures)

    .venv/bin/python scripts/make_media.py <slug>
    .venv/bin/python scripts/make_charts.py

Add a recipe for the new project in `scripts/make_media.py` first.

## 7. Publish (Terminal A)

    git add -A
    git commit -m "Update portfolio"
    git push

GitHub Actions rebuilds and deploys the site in about a minute. Watch it under the
repository's "Actions" tab.
