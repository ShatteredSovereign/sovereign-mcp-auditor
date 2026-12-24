# Conformance Suite

Versioned, cross-language JSON conformance vectors for `sovereign-mcp-auditor`.

Any implementation in TypeScript, Python, Rust, or Go can run these vectors to verify parity on comment/string stripping, multi-language static capability detection (JS/TS, Python, Rust), template-interpolation preservation, and hardcoded-credential detection.

## Layout

- `manifest.json`: suite metadata (`conformanceVersion: "1.0"`) and ordered list of cases (`happy`, `edge`, `hostile`).
- `cases/<id>/input.json`: deterministic, synthetic input payload (`operation`, `language`, `file`, `lineParts`).
- `cases/<id>/expected.json`: canonical expected JSON output (`{ findings }`).

## Operations

- `scan_text`: joins each entry in `lineParts` with `""` and joins lines with `"\n"`, then runs `scanText(text, language, file)`. Splitting synthetic credential strings across `lineParts` keeps committed fixture files safe from repository secret scanners and push-protection rules. For the same reason, the credential prefix in `cases/scan-hostile-hardcoded-secret/expected.json` is written with the JSON escape `\u002d` (`sk\u002dant-`). It parses to the same string, so the expected output is unchanged.

## Canonical JSON Rules

- UTF-8 encoded, 2-space indentation, trailing newline.
- Forward-slash relative file paths only; no wall-clock timestamps or machine-specific paths.
