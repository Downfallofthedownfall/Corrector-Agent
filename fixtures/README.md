# Fixtures

## Synthetic fixtures (public, `fixtures/synthetic/`)

Invented assignments and submissions without any personal data (docs/09). Each
fixture contains `assignment.*`, `submission.*` (PDFs generated from committed
LaTeX/Markdown sources, formulas rendered as images) and `expected.yaml`, the
list of planted issues.

`synthetic-physics` covers every dimension listed in docs/09 plus a prior
review with one wrong, one partial, two correct comments and one question.
Rebuild the PDFs from the `*.src.html` sources with `pnpm fixtures:build`
(Playwright; `PW_CHANNEL=msedge` uses an installed Edge) and score a real run
with `pnpm eval --fixture synthetic-physics` (needs a model API key).
`synthetic-programming` is a small Python project (a median that is wrong for
even lengths, crashes on empty input and sorts its argument in place; one
failing test). `synthetic-writing` is a ~500-word essay with an unsourced
statistic, a causal overreach, no counterargument, an off-topic paragraph and
grammar errors. Both are graded from a local directory by `pnpm eval`.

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
