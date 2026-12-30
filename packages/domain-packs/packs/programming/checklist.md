# Programming checklist

- Read code and notebooks as text. `corrector_extract_text` returns notebook cells, code and outputs; use `lineNumbers: true` for source files. Do not render code or notebook pages.
- Run the tests in the sandbox (`pytest -q`, `npm test`, …) as configured by the course profile or repository. Network access is denied by default.
- Dimensions: correctness (tests and edge cases), robustness (error handling), complexity, readability, style, and security issues (injection, hard-coded secrets).
- Record each test run as a Verification of kind `test` (command, exit code, failing cases).
- Attach the exact fix to a finding as `codeEdits`: `{ file, startLine, endLine, replacement }` for source files, or `{ file, cell, replacement }` for a notebook. The PR publisher applies them after a human confirms the diff.
- Prefer locating findings by file and line so they can become inline PR review comments.
