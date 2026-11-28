[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/HeyRdzy/diff-speed-entry/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/HeyRdzy/diff-speed-entry/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

# diff-speed-entry

A faster drop-in for makefun-diff 1.0.0 — [Diff two texts faster](https://make.fun/bounty/diff-speed-01-run-20261126) (`diff-speed-01-run-20261126`).

`run(input)` returns exactly what makefun-diff 1.0.0 returns for `{ old, new }`: the same patch, byte for byte, including its tie-break (when a deletion and an insertion reach the same point, the deletion wins), its no-pruning edge behaviour, and its `%` marker for a line with no trailing newline.

## Approach

The win is implementation technology, not a slightly faster loop in the same language: the Myers search runs as WebAssembly (`diff.wasm`, compiled from `diff.rs` in this repo), so the hot loop is native code.

- **Intern once.** Lines are interned to integer ids with one `Map` pass (a bare last line gets its own key, so it never collides with a line that ends in `\n`); the hot loop compares ints, never strings.
- **Myers in Rust, exact.** The forward search keeps one V-history row per `d` (furthest `x` per diagonal, `u16`, pre-reserved once per process from a D estimate so the buffer never regrows mid-search), with the reference's own candidate rules — deletion wins ties, a move past either text's end is no candidate, no diagonal pruned. The script is recovered by backtracking through the stored rows with the same comparison. A pure-JS implementation of the same search (`jsEditRuns` in `solve.js`) answers instead if the wasm cannot load or a case is outside its scratch range.
- **Render in JS.** Prefix/suffix trimming and patch rendering (hunks, 3 lines of context, deletions before insertions, `%` lines) mirror the reference.

## Measured speed (practice set, this VM)

| | wall, whole process, 4 cases (median of 5) |
| --- | --- |
| House baseline (`baselines/makefun-diff`) | ~2,240 ms |
| This entry | ~780–875 ms |
| **Ratio** | **~2.6–2.9× faster** |

In-process `run()` alone is ~5× faster than the reference; the whole-process number is lower because both entries pay the same Node start-up and `cases.json` parse. Correctness: practice 4/4, 12/12 on fresh cases drawn from the kit's own generator with new seeds, and 345/345 adversarial + fuzz cases (empty texts, one-line texts, trailing-newline vs no-newline, `\r` lines, identical texts, fully different texts, repeated lines, long common prefix/suffix) — all byte-identical to makefun-diff 1.0.0, on both the wasm path and the JS fallback path. Two runs on the same input produce byte-identical `answers.json`.

## Layout

- `solve.js` — the entry: `run(input)`, wasm glue + JS fallback + patch rendering.
- `diff.wasm` — the compiled Myers core (17 KB).
- `diff.rs` — the Rust source of the wasm core.
- `main.ts` — the harness: reads `/input/cases.json`, answers each case with `run`, writes `/output/answers.json`.

## License

MIT — see [LICENSE](LICENSE). SPDX-License-Identifier: MIT.
