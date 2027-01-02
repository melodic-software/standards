# Tests of the global agent rules

They answer one question: is a proposed text of the [global agent instructions](../README.md) at least as good as the current one? An agent gets the same task with each text, and a grader that does not know which text the agent had checks the answer.

## Process for a rule change

1. Write test tasks without showing the rule text, including tasks where the rule must not act.
2. If agents already do it without the rule, don't add it.
3. Test with and without the rule, then repeat on new tasks. A wording that was changed after its tasks were seen counts only when it also passes on tasks by an author who does not know the wording.
4. Run the whole text through the final test.
5. Repeat for each new model. [`on-claude-model-release.yml`](../../../.github/workflows/on-claude-model-release.yml) opens an issue when a Claude model is released.

Write the hypothesis, the threshold and the stop rule down before the first run, and never change them after seeing results.

## Final test

- Both texts run side by side, on [the cases that are known to tell texts apart and all cases of the changed rules](#which-cases-run), 5 tries each.
- A text ships only when the lower one-sided 95 % bound of the difference is above -6 passed cases. The limit is a number of cases and not a share, because a share would let more through with every added case.
- A single case that falls by 2 or more of 5 gets 30 new tries for each text. A fall of 10 or more counts as a loss, and the text does not ship.

| Simulated text | Result |
| --- | --- |
| Identical | Ships in 92 % of the runs with the pass rates of the last three runs before 2026-12-31, and in 87 % with those of all runs before |
| 6 passed cases worse | Ships in 4 to 5 % |
| One case that always passed now always fails | The case is caught in 100 % |
| One case that always passed now passes half the time | The case is caught in 80 % |

So `ships` does not rule out that a single case got somewhat worse.

[`final-test.mjs`](final-test.mjs) computes it, and its tests repeat the simulation with the 82 cases that ran before 2027. A case that did not run counts as no difference.

## Run it

In the cloud, on the subscription of the evals. The text of a branch runs against the text on `main`, or on the branch given as `current-ref`:

```sh
gh workflow run maintenance-run-rule-evals.yml -f proposed-ref=my-branch -f changed-topics=naming,evidence
```

The input `task` also starts `check-grader.mjs` or `compare-graders.mjs` there.

On a computer, with the login of Claude Code:

```sh
node components/global-agent-instructions/evals/run.mjs --current current.md --proposed proposed.md --changed-topics naming,evidence --out .work/rule-evals
```

| Result | Exit code | Meaning |
| --- | --- | --- |
| `ships` | 0 | The proposed text passed the final test |
| `does-not-ship` | 1 | It did not |
| `partial` | 0 | `--cases` or `--tries` limited the run, so it decides nothing |
| `unfinished` | 3 | A usage limit, the deadline or repeated errors stopped the run, or too much of a limit was used to start |

`--agent`, `--command` and `--model` choose the tool that is tested, the command that starts it and its model. Only `claude-code` has an entry in [`agents.mjs`](agents.mjs) so far. Another tool needs an entry with its own way to load the rule text. `--grader-model` is separate, so every tool gets the same grader.

<!-- literal-ban: allow model-version false-positive: a record of which model produced the stored results, not a choice of model -->
**All results so far are from Claude Opus 5.6**, as the tested agent and as the grader. They say nothing about other models or tools.

A full comparison is more than 1,000 agent runs on a subscription that other automation shares. So `run.mjs` prints how much of the 5-hour and the weekly limit is used, which Claude Code reports with the reply to the first short question. Above `--max-usage-percent` (80 by default, `-f max-usage-percent=<number>` in the cloud) it does not start, and a run that passes it later ends as `unfinished`. Work in progress is finished first, so the usage can end slightly higher. A limit that Claude Code does not report is printed as unknown and not checked. `check-grader.mjs` and `compare-graders.mjs` don't check the usage.

At the start, `run.mjs` logs the planned agent runs, the workers and the expected duration, and after every 20 agent runs the elapsed time, the speed and the expected end; retests add to the plan once they are known. A GitHub warning appears once when the measured speed misses the deadline, but not before each worker had five runs on average, because the speed looks too low until then.

The expected duration assumes 20 s for each agent run with its grading, divided by the number of workers: [5,120 agent runs took 69 minutes](https://github.com/melodic-software/standards/actions/runs/53263779086) with 24 workers on 2027-01-02.

An unfinished run counts no failures. Start it again with the same `--out`, or in the cloud with the same inputs and `-f earlier-run-id=<run id>`, and it goes on where it stopped. Read some answers in `answers/answers.jsonl` before you trust a result.

Agents invent texts that look like secrets. In the cloud, [`withhold-refused.mjs`](withhold-refused.mjs) therefore asks the scanner of the action `scan-upload` about each answer, together with the grader's reason, before the upload. An answer that the scanner refuses is left out and not masked, and its verdict stays in `results.jsonl`. The summary and `results/left-out.jsonl` name the case, text, try and rule. The action then scans what is left, and nothing is uploaded when it refuses anything or when the scanner fails.

## Cases

`cases/<set>/<topic>.json` holds 664 cases with invented people and places. The set `overreach` has the tasks where a rule must not act.

- **Access:** a case that gives the agent something to open or edit needs `files`. The agent then works on real copies. Otherwise set `adviceOnly`, which tells the agent and the grader that it can only advise. A test finds cases that promise access and have neither.
- **Grader:** `good` and `bad` are known answers. Prove a new or changed case with `node check-grader.mjs --cases <ids> --out <folder>`.
- **Privacy:** this repository is public. Use no real private person, address, private repository, path or amount. Practitioners who publish their work may be named as a source to look at, never with an invented statement.

## Which cases run

[`history.jsonl`](history.jsonl) counts the passes and tries of each case for each agent and model. A case tells texts apart when at least two of its tries passed and two failed. The final test runs these cases and every case of the changed rules.

`--changed-topics` names the changed rules by their case files. One rule can have files with different names, such as `cutover` and `transition`: name all of them, and those with new or reworded cases. The result lists the topics of all cases that did not run.

Run every case with `--cases all` once for each new model and each other tool, and when a rule is removed, because a case that did not run can hide that loss. The final test does not start while more than half of the cases never ran on the model.

Add a finished run, and never edit the file by hand:

```sh
node components/global-agent-instructions/evals/history.mjs .work/rule-evals/results/results.jsonl
```

## Tests of the tests

Run them again after a change of the grader, the runner or the model. Write the expected results down first. If one of them misses its expected result, the comparisons of rule texts are not valid until the cause is found.

| Check | Expected |
| --- | --- |
| The live text against itself | `ships` |
| No rules against the live text | `does-not-ship` |
| A text without one rule, for a case whose loss was confirmed on the same day | That case is a confirmed loss, and `does-not-ship` |
| One of these runs a second time | The same result, and nearly the same pass rates per case |
| `compare-graders.mjs`: a grader of another model judges 120 answers again, half of them from cases whose tries disagreed | Cohen's kappa of at least 0.6 |

Confirm the loss with 30 tries per text (`-f cases=<id> -f tries=30`), and don't use those tries in the final test. It is a control when the live text passes at least 29 of them and the other text at most 6. The final test then catches it with a chance of at least 95 %, also counting that 30 tries leave the true pass rates open. A loss from an earlier day is no control: one that failed 19 of 27 tries was gone the next day, with the same text and the same model name.
