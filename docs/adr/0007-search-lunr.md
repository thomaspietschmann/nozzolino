# ADR-0007: Full-Text Search — exact substring scan (Lunr.js replaced)

- **Date:** 2026-06-22, revised 2026-12-30
- **Status:** Accepted (replaces the original decision for Lunr.js)
- **Source:** `requirements.md` §Search, which outranks `technical-guidelines.md` §6

---

## Context

`requirements.md` asks for case-insensitive, **exact substring** search over note bodies, without
fuzzy or approximate matching. The vault holds a few hundred notes at most.

The first implementation used Lunr.js with a wildcard suffix (`term*`). It did not meet the
requirement: Lunr matches word prefixes, not substrings, and it stems the indexed words but not
wildcard terms, so ordinary words such as "running" or "services" found nothing.

---

## Decision

`packages/search` keeps the normalised title and body of every note in memory and scans them.
No search library is used.

| Behaviour | Implementation |
|---|---|
| Matching | Literal substring, case-insensitive and Unicode-aware |
| Several words | Each word must occur in the title or body, in any order |
| Ranking | Title matches first, then an exact phrase in the body, then by title |
| Body | Frontmatter excluded. Both the Markdown text (so code and link targets are found) and the text without formatting are searched |
| Tags | Not part of full-text search; tag names are matched and filtered separately |
| Snippet | About 150 characters around the first match |
| Debounce | 300 ms in the UI |

The index is rebuilt completely after the notes change (debounced). Preparing the texts is cheap
at this size, so no Web Worker is involved.

---

## Alternatives Rejected

- **Lunr.js / Flexsearch:** token based; cannot do arbitrary substrings.
- **SQLite FTS:** adds a database file, against the "files first" principle.
- **Server-side search:** needs a network; the app must work offline.
- **Fuse.js:** fuzzy matching, which the requirements exclude.

---

## Consequences

- Each query scans all notes. `packages/search` has a performance test for several hundred notes.
- There is no query syntax and no relevance score beyond the ranking above.
