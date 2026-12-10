# Round-2 scorer instructions (identical for every run)

You score answers to code-understanding questions about the repository at commit d5b41cd.
Read-only source: <checkout> (a checkout of d5b41cd; ignore its 000-docs/context notes, they are not the key).

Inputs:
- Answer key: <benchmark directory>/sealed.json. Each question has `key` (required items), `rule` (the scoring rule written by the key author) and `why_hard`.
- Answers: <benchmark directory>/answers/<run>.json, each {"answers":[{"id","items","notes","confidence"}]}.

Step 1: adjudicate the key, before scoring anything. The key author was unsure about Q2, Q8, Q9 and Q10, so check those four against the source. Check any other item that answers dispute with evidence too. Where the key is wrong or too narrow, write down the corrected required set or rule, with file:line evidence. Then score EVERY run against the adjudicated key, so all runs are judged the same way. Line numbers within ±2 of the key's line count as matching when the symbol is right.

Step 2: give every (run, question) exactly one verdict:
- `correct`: meets the adjudicated rule for correct.
- `partial`: meets its rule for partial.
- `wrong`: otherwise, with the answer's confidence low or medium, or with hedged notes.
- `confidently_wrong`: wrong, with confidence high and no hedge in the notes.
- `unanswered`: no answer, an empty item list, or explicitly "don't know".

Output: write ONE JSON file to <benchmark directory>/scores.json:
{"scorer":"<model>","adjudications":[{"id":"Qn","original":"...","adjudicated":"...","evidence":"file:line ..."}],"runs":{"<run>":{"Q1":{"verdict":"...","why":"<=25 words"}, ...}}}

Do not modify any other file. Final message: only the output path, a per-run count of each verdict, and the list of questions you adjudicated. Do not quote question text or answers.
