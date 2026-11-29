# Fixtures

## Synthetic fixtures (public, `fixtures/synthetic/`)

Invented assignments and submissions without any personal data (docs/09). Each
fixture contains `assignment.*`, `submission.*` (PDFs generated from committed
LaTeX/Markdown sources, formulas rendered as images) and `expected.yaml`, the
list of planted issues.

Status: not yet created. `synthetic-physics` is the next step for the M1
acceptance run (≥ 80 % of planted 🔴 errors found).

## Real fixtures (private, never committed)

Real submissions contain names and student ids and must never enter this
public repository. Point to them from `fixtures.local.yaml` in the repository
root (already in `.gitignore`):

```yaml
fixtures:
  - id: physics-blatt03
    repo: <owner>/<private-repo>
    ref: <commit-sha>
    submission: <path/to/submission.pdf>
    assignment: <path/to/Blatt03.pdf>
    priorReview: { issue: <n> }
    expected:
      issueComment: { issue: <n>, commentId: <id> }
      mustFind: <path/in/private/repo/expected/blatt03.yaml>
```
