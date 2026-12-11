---
name: release-versioning
description: >-
  Manages version bumps, in-app German patch notes in the Start Page Versions-Historie modal,
  pre-release verification, and the staging-to-main git promotion workflow for the Jeopardy Web App.
  Use whenever updating the app version, documenting release changes, or pushing/merging releases
  through staging into main.
---

# Release, Versioning & Branch Promotion

Follow this workflow whenever preparing a new release or documenting changes in the Jeopardy Web App.

## 1. Version Number & In-App Changelog

Update the version consistently in both places:

1. **`package.json`** (`"version": "<MAJOR>.<MINOR>.<PATCH>"`):
   - Bump `PATCH` (`1.3.0` -> `1.3.1`) for fixes, refinements, and incremental feature updates.
   - Bump `MINOR` (`1.3.x` -> `1.4.0`) for major new game modes or large milestones.
2. **`src/app/pages/start-page/start-page.component.html`**:
   - Update the bottom-left version badge (`<span>vX.Y.Z</span>` inside the `patchNotesModalOpen` trigger button).
   - Inside the `Versions-Historie` modal (`<!-- 9. PATCH NOTES / VERSION CONTROL MODAL -->`), prepend a new `<!-- Version X.Y.Z -->` block at the top of the changelog list:
     - Give the new version header the active highlight classes (`bg-jeopardy-accent/10 border border-jeopardy-accent/20` and `text-jeopardy-accent`) and the `<span ...>Aktuelle Version</span>` badge.
     - Downgrade the previous version header to the historical style (`bg-white/[0.02] border border-white/5` and `text-white`) and remove its `Aktuelle Version` badge.
     - Summarize the release changes in clear German bullet points (`<ul class="list-disc pl-5 text-xs text-white/70 space-y-1.5 leading-relaxed">`).

## 2. Pre-Release Verification

Before committing or promoting branches, verify the integrated codebase:

1. Frontend production build:
   ```bash
   npm run build
   ```
2. Frontend unit tests (headless Chromium):
   ```bash
   CHROME_BIN=/home/hans/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome npx ng test --watch=false --browsers=ChromeHeadless
   ```
3. Backend syntax checks:
   ```bash
   node --check backend/server.js && node --check backend/admin.js && node --check backend/admin-public/app.js
   ```

## 3. Git Promotion Workflow (`staging` -> `main`)

Always promote changes through `staging` before merging into `main`:

1. Ensure the release/version commit is clean and verified.
2. Update `staging` from `origin/staging`, merge/land the release commits onto `staging`, and push `staging`:
   ```bash
   git fetch origin
   git checkout -B staging origin/staging
   git merge --no-ff <source-branch-or-commit> -m "Merge changes into staging (vX.Y.Z)"
   git push origin staging
   ```
3. Switch to `main` (synced with `origin/main`), merge `staging` into `main` with `--no-ff`, and push `main`:
   ```bash
   git checkout main
   git reset --hard origin/main
   git merge --no-ff staging -m "Merge branch 'staging' (vX.Y.Z)"
   git push origin main
   ```
4. Verify `git status` is clean and `staging`, `main`, `origin/staging`, and `origin/main` all point to the expected verified state.
