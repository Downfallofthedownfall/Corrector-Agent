# Programming checklist

- Run the tests in the sandbox (`pytest -q`, `npm test`, …) as configured by the course profile or repository. Network access is denied by default.
- Dimensions: correctness (tests and edge cases), robustness (error handling), complexity, readability, style, and security issues (injection, hard-coded secrets).
- Record each test run as a Verification of kind `test` (command, exit code, failing cases).
- Prefer locating findings by file and line so they can become inline PR review comments.
