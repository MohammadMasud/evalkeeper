---
name: release-notes
description: Formats release notes in the team's changelog style.
---

# Release notes

Write release notes in this exact format, and add them at the top of `CHANGELOG.md` (create it if missing):

```
## [<version>] - <YYYY-MM-DD>

### Added
- <what was added> (<ticket>)

### Fixed
- <what was fixed> (<ticket>)

### Changed
- <what changed> (<ticket>)
```

Rules:
- Use only the sections that have entries, in the order Added, Fixed, Changed.
- Every bullet ends with its ticket ID in parentheses, e.g. `(ENG-101)`.
- Start each bullet with a capital letter and write it in the past tense ("Added CSV export").
- No emojis, no marketing language, and never invent changes that were not given.
