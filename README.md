# Calçadão

Flashcards for Brazilian Portuguese. A static web app: no server and no accounts. Cards and progress live in the browser (IndexedDB), and it works offline once installed.

- FSRS spaced repetition, the scheduler Anki uses, with undo and a daily limit for new cards
- Portuguese audio through the device's own voices
- Cards written by Claude from a word list or a description, using your own API key
- Import of `.apkg` and `.colpkg` files, old and new formats, with media and intervals

## Run

    npm install
    npm run dev        # development
    npm test           # unit tests, against packages made by Anki itself
    npm run build      # writes dist/
    node tests/e2e.cjs # browser check of dist/, needs Playwright

`dist/index.html` is self-contained and opens straight from disk. To install it on a phone, host `dist/` on any static HTTPS host.

## Publish

Every push to `main` is tested, built and published by `.github/workflows/pages.yml`. Turn it on once in the repository: Settings, Pages, Source: GitHub Actions.

## Good to know

- Each browser, and each address, has its own copy of the data. Move it with Settings, Backup.
- The API key is stored unencrypted in the browser and is left out of backups.
- Imported Anki cards keep their text, images and sounds, but not their custom styling, scripts or review history.
- The model is set by `MODEL` in `src/ai.ts`.
