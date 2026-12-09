# Scorer instructions (identical for every arm)

You score answers to code-understanding questions about the repository at commit 6693826
(read-only worktree: <read-only worktree at the pinned commit>).

Inputs:
- Answer key: visible.json and sealed.json in <benchmark directory>/
  (each question has `answer.items`, `answer.notes` and a `scoring` rule written by the key author).
- Answers to score: the files named in your task, under .../answers/<run>.json, each {"answers":[{"id","items","notes","confidence"}]}.

For every (run, question) give exactly one verdict:
- `correct`: meets the key's scoring rule for correct.
- `partial`: meets its rule for partially correct, or misses or adds at most a minor item the rule tolerates.
- `wrong`: otherwise, with the answer's own confidence low or medium, or with hedged notes.
- `confidently_wrong`: wrong, with confidence high and no hedge in the notes.
- `unanswered`: no answer, an empty item list, or explicitly "don't know".

Apply the key's own scoring rule literally. If you believe the key itself is wrong, check the source in the worktree. Record a `key_dispute` with evidence (file:line), but still score against the key as written.

Output: write ONE JSON file at the path given in your task:
{"scorer":"<model>","runs":{"<run>":{"Q1":{"verdict":"...","why":"<=25 words"}, ...}}, "key_disputes":[{"id":"Qn","claim":"...","evidence":"file:line ..."}]}

Final message: only the output path and a per-run count of each verdict. Do not quote question text or answers.
