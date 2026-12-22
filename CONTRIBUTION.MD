# Contributing to angular-agentic-kit

Thank you for contributing! To keep the codebase clean and releases consistent, please follow the branch naming, commit message, and versioning guidelines below.

---

## 1. Branch Naming Convention

Create a new branch from the main branch using one of the prefixes below:

| Prefix | Purpose | Example |
| :--- | :--- | :--- |
| `feat/` | Developing a new feature or functionality | `feat/add-user-login` |
| `fix/` | Fixing a non-critical bug | `fix/sidebar-overlap` |
| `hotfix/` | Addressing a critical production bug (immediate action) | `hotfix/critical-security-patch` |
| `release/` | Preparing for a new version release | `release/v2.1.0` |
| `chore/` | Non-code changes (dependencies, build config, maintenance) | `chore/update-npm-dependencies` |
| `docs/` | Documentation-only changes (README, guides, etc.) | `docs/update-install-guide` |
| `refactor/` | Restructuring code without changing external behavior | `refactor/api-cleanup` |

**Example:** `feat/new-feature`

---

## 2. Commit Message Convention

We use structured commit prefixes to keep git history easy to read:

| Type | Description |
| :--- | :--- |
| `feat` | A new feature (triggers a **minor** version bump) |
| `fix` | A bug fix (triggers a **patch** version bump) |
| `docs` | Documentation-only changes |
| `style` | Code formatting changes (whitespace, semicolons, etc.) |
| `refactor` | Code changes that neither fix a bug nor add a feature |
| `perf` | Code changes that improve performance |
| `test` | Adding missing tests or correcting existing tests |
| `chore` | Routine tasks, maintenance, or non-functional changes (e.g., build scripts) |

**Format:** `<type>: <short description>`  
**Example:** `feat: new feature`

---

## 3. Automated Version Bumping (Post-Commit Hook)

This repository includes a `post-commit` hook that automatically bumps the plugin version using `scripts/version-control.mjs` whenever your commit message starts with a bump prefix (`major:`, `minor:`, or `patch:`).

### How It Works
1. You commit with a bump prefix at the start of the subject line (case-insensitive).
2. The hook runs `node scripts/version-control.mjs <bump>` to increment the version.
3. The hook **amends your commit** to strip the bump prefix from the subject line and include the version update.
   - If removing the prefix leaves the subject line empty, it defaults to `Release v<new_version>`.

### Examples

| You Run | Version Change | Final Commit Subject |
| :--- | :--- | :--- |
| `git commit -m "patch: fix: button styles"` | `0.1.0` → `0.1.1` | `fix: button styles` |
| `git commit -m "minor: feat: add form skill"` | `0.1.1` → `0.2.0` | `feat: add form skill` |
| `git commit -m "major: feat: new API"` | `0.2.0` → `1.0.0` | `feat: new API` |

> **Note:** Commits **without** a `major`, `minor`, or `patch` prefix are left untouched.

### When the Hook is Skipped
To avoid unintended version bumps or infinite loops, the hook automatically exits during:
- The hook's own `--amend` step (`VERSION_BUMP_RUNNING=1`)
- Active rebases (`rebase-merge` / `rebase-apply`)
- Cherry-picks (`CHERRY_PICK_HEAD`)
- Merge commits (commits with more than one parent)
- Failed version bumps (prints an error to `stderr` and leaves your commit as-is)

---

## 4. Submitting Changes

1. Create a branch using the appropriate prefix (e.g., `feat/my-new-skill`).
2. Make your changes and test them locally.
3. Commit using the commit naming convention—add `patch:`, `minor:`, or `major:` only if your change should bump the plugin version.
4. Push your branch and open a Pull Request with a clear summary of what changed.