# Aggregate · candidate-a-repro-first

> **Project:** `tbench-4.1-smoke-smoke`

> **Verdict:** `pass` · **Score:** N/A — 1/1 treatment group(s) passed aggregate gates (candidate-a-repro-first).

| Field | Value |
| --- | --- |
| baseline | baseline |
| taskCount | 2 |
| taskPassRule | all |
| configHash | 68401ce3723063301f33a13c70cb29b17e7b5800bf608dc1422e61c0b601cdf1 |
| configPath | — |
| durationMs | 5 ms |

## Group Reliability

| Group | Tasks | Runs | Pass/Total | Pass Rate | Strict Rate | Wilson 95% CI | Flaky | Task Pass/Total |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| baseline (baseline) | 2 | 2 | 0/2 | 0.0% | 0.0% | [0.0%, 65.8%] | stable | 0/2 |
| candidate-a-repro-first | 2 | 2 | 0/2 | 0.0% | 0.0% | [0.0%, 65.8%] | stable | 0/2 |

## Treatment Comparisons

| Treatment | Verdict | McNemar | Discordant | p-value | Power | Regression | Explain |
| --- | --- | --- | --- | --- | --- | --- | --- |
| candidate-a-repro-first | pass | inconclusive | b=0, c=0 (d=0) | 1.0000 | underpowered | N/A (0/0) | All 1 required gate passed. |

<details>
<summary>Aggregate Gates: candidate-a-repro-first</summary>

| Evaluator | Type | Required | Status | Score | Duration | Explain |
| --- | --- | --- | --- | --- | --- | --- |
| mcnemar | mcnemar | no | inconclusive | N/A | N/A | One-sided McNemar underpowered (b=0, c=0, discordant=0 &lt; 5 needed for alpha=0.05, p=1.0000). |
| regression_gate | regression_gate | yes | pass | N/A | N/A | Regression gate passed (regressed=0/0, strict=0/0). |

<details>
<summary>Evidence: mcnemar</summary>

```json
{
  "pairedTasks": 2,
  "excludedTasks": 0,
  "unpairedBaselineTasks": 0,
  "unpairedTreatmentTasks": 0,
  "bothPass": 0,
  "bothFail": 2,
  "b": 0,
  "c": 0,
  "discordant": 0,
  "pValue": 1,
  "alpha": 0.05,
  "minDiscordantForAlpha": 5,
  "underpowered": true,
  "significant": false,
  "status": "inconclusive"
}
```

</details>

<details>
<summary>Evidence: regression_gate</summary>

```json
{
  "pairedTasks": 2,
  "excludedTasks": 0,
  "unpairedBaselineTasks": 0,
  "unpairedTreatmentTasks": 0,
  "completePairs": true,
  "baselinePassCount": 0,
  "strictBaselinePassCount": 0,
  "regressedCount": 0,
  "nonPassFromPassCount": 0,
  "fixedCount": 0,
  "regressionRate": null,
  "strictRegressionRate": null,
  "regressedTaskIds": [],
  "nonPassFromPassTaskIds": [],
  "fixedTaskIds": []
}
```

</details>

</details>

<details>
<summary>Dispersion Stats: baseline</summary>

**Scores**

| Metric | n | Missing | Mean | Median | Min | Max | SD | SE | MAD | IQR |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| verdict.score | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| evaluator:tbench-reward.score | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

**Resources**

| Metric | n | Missing | Mean | Median | Min | Max | SD | SE | MAD | IQR |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| steps | 2 | 0 | 12 | 12 | 12 | 12 | 0 | 0 | 0 | 0 |
| modelCalls | 2 | 0 | 12 | 12 | 12 | 12 | 0 | 0 | 0 | 0 |
| toolCalls | 2 | 0 | 20 | 20 | 18 | 22 | 2.828 | 2 | 2.965 | 2 |
| toolErrors | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| durationMs | 2 | 0 | 395885.5 | 395885.5 | 367707 | 424064 | 39850.42 | 28178.5 | 41777.44 | 28178.5 |
| usage.inputTokens | 2 | 0 | 8584 | 8584 | 8001 | 9167 | 824.49 | 583 | 864.36 | 583 |
| usage.cacheReadTokens | 2 | 0 | 412992 | 412992 | 239488 | 586496 | 245371.71 | 173504 | 257237.03 | 173504 |
| usage.cacheWriteTokens | 0 | 2 | N/A | N/A | N/A | N/A | N/A | N/A | N/A | N/A |
| usage.outputTokens | 2 | 0 | 43134 | 43134 | 21986 | 64282 | 29907.79 | 21148 | 31354.02 | 21148 |
| usage.reasoningTokens | 0 | 2 | N/A | N/A | N/A | N/A | N/A | N/A | N/A | N/A |

</details>

<details>
<summary>Dispersion Stats: candidate-a-repro-first</summary>

**Scores**

| Metric | n | Missing | Mean | Median | Min | Max | SD | SE | MAD | IQR |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| verdict.score | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| evaluator:tbench-reward.score | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

**Resources**

| Metric | n | Missing | Mean | Median | Min | Max | SD | SE | MAD | IQR |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| steps | 2 | 0 | 15 | 15 | 12 | 18 | 4.243 | 3 | 4.448 | 3 |
| modelCalls | 2 | 0 | 15 | 15 | 12 | 18 | 4.243 | 3 | 4.448 | 3 |
| toolCalls | 2 | 0 | 17.5 | 17.5 | 11 | 24 | 9.192 | 6.5 | 9.637 | 6.5 |
| toolErrors | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| durationMs | 2 | 0 | 307155.5 | 307155.5 | 198406 | 415905 | 153795.02 | 108749.5 | 161232.01 | 108749.5 |
| usage.inputTokens | 2 | 0 | 14236 | 14236 | 12902 | 15570 | 1886.56 | 1334 | 1977.79 | 1334 |
| usage.cacheReadTokens | 2 | 0 | 597184 | 597184 | 227840 | 966528 | 522331.29 | 369344 | 547589.41 | 369344 |
| usage.cacheWriteTokens | 0 | 2 | N/A | N/A | N/A | N/A | N/A | N/A | N/A | N/A |
| usage.outputTokens | 2 | 0 | 44468.5 | 44468.5 | 20066 | 68871 | 34510.35 | 24402.5 | 36179.15 | 24402.5 |
| usage.reasoningTokens | 0 | 2 | N/A | N/A | N/A | N/A | N/A | N/A | N/A | N/A |

</details>

<details>
<summary>Raw JSON</summary>

```json
{
  "schemaVersion": 1,
  "producer": "dsh-agent-rsi/eval",
  "action": "aggregate",
  "project": "tbench-4.1-smoke-smoke",
  "baseline": "baseline",
  "taskCount": 2,
  "taskPassRule": "all",
  "verdict": {
    "status": "pass",
    "score": null,
    "explain": "1/1 treatment group(s) passed aggregate gates (candidate-a-repro-first)."
  },
  "groups": {
    "baseline": {
      "name": "baseline",
      "taskCount": 2,
      "repeatCount": 2,
      "flakyTasks": 0,
      "binary": {
        "total": 2,
        "pass": 0,
        "fail": 2,
        "inconclusive": 0,
        "error": 0,
        "skipped": 0,
        "decisive": 2,
        "passRate": 0,
        "strictPassRate": 0,
        "passAll": false,
        "flaky": false,
        "wilson95": {
          "low": 0,
          "high": 0.6576197724933469
        }
      },
      "taskBinary": {
        "total": 2,
        "pass": 0,
        "fail": 2,
        "inconclusive": 0,
        "error": 0,
        "skipped": 0,
        "decisive": 2,
        "passRate": 0,
        "strictPassRate": 0,
        "passAll": false,
        "flaky": false,
        "wilson95": {
          "low": 0,
          "high": 0.6576197724933469
        }
      },
      "scores": {
        "verdict.score": {
          "n": 2,
          "missing": 0,
          "mean": 0,
          "median": 0,
          "min": 0,
          "max": 0,
          "range": 0,
          "sd": 0,
          "se": 0,
          "mad": 0,
          "iqr": 0
        },
        "evaluator:tbench-reward.score": {
          "n": 2,
          "missing": 0,
          "mean": 0,
          "median": 0,
          "min": 0,
          "max": 0,
          "range": 0,
          "sd": 0,
          "se": 0,
          "mad": 0,
          "iqr": 0
        }
      },
      "resources": {
        "steps": {
          "n": 2,
          "missing": 0,
          "mean": 12,
          "median": 12,
          "min": 12,
          "max": 12,
          "range": 0,
          "sd": 0,
          "se": 0,
          "mad": 0,
          "iqr": 0
        },
        "modelCalls": {
          "n": 2,
          "missing": 0,
          "mean": 12,
          "median": 12,
          "min": 12,
          "max": 12,
          "range": 0,
          "sd": 0,
          "se": 0,
          "mad": 0,
          "iqr": 0
        },
        "toolCalls": {
          "n": 2,
          "missing": 0,
          "mean": 20,
          "median": 20,
          "min": 18,
          "max": 22,
          "range": 4,
          "sd": 2.8284271247461903,
          "se": 2,
          "mad": 2.9652,
          "iqr": 2
        },
        "toolErrors": {
          "n": 2,
          "missing": 0,
          "mean": 0,
          "median": 0,
          "min": 0,
          "max": 0,
          "range": 0,
          "sd": 0,
          "se": 0,
          "mad": 0,
          "iqr": 0
        },
        "durationMs": {
          "n": 2,
          "missing": 0,
          "mean": 395885.5,
          "median": 395885.5,
          "min": 367707,
          "max": 424064,
          "range": 56357,
          "sd": 39850.416867330256,
          "se": 28178.499999999996,
          "mad": 41777.4441,
          "iqr": 28178.5
        },
        "usage.inputTokens": {
          "n": 2,
          "missing": 0,
          "mean": 8584,
          "median": 8584,
          "min": 8001,
          "max": 9167,
          "range": 1166,
          "sd": 824.4865068635144,
          "se": 582.9999999999999,
          "mad": 864.3557999999999,
          "iqr": 583
        },
        "usage.cacheReadTokens": {
          "n": 2,
          "missing": 0,
          "mean": 412992,
          "median": 412992,
          "min": 239488,
          "max": 586496,
          "range": 347008,
          "sd": 245371.70992598147,
          "se": 173503.99999999997,
          "mad": 257237.0304,
          "iqr": 173504
        },
        "usage.cacheWriteTokens": {
          "n": 0,
          "missing": 2,
          "mean": null,
          "median": null,
          "min": null,
          "max": null,
          "range": null,
          "sd": null,
          "se": null,
          "mad": null,
          "iqr": null
        },
        "usage.outputTokens": {
          "n": 2,
          "missing": 0,
          "mean": 43134,
          "median": 43134,
          "min": 21986,
          "max": 64282,
          "range": 42296,
          "sd": 29907.788417066215,
          "se": 21148,
          "mad": 31354.0248,
          "iqr": 21148
        },
        "usage.reasoningTokens": {
          "n": 0,
          "missing": 2,
          "mean": null,
          "median": null,
          "min": null,
          "max": null,
          "range": null,
          "sd": null,
          "se": null,
          "mad": null,
          "iqr": null
        }
      },
      "perTask": [
        {
          "taskId": "bun-sourcemap-leak",
          "repeatCount": 1,
          "binary": {
            "total": 1,
            "pass": 0,
            "fail": 1,
            "inconclusive": 0,
            "error": 0,
            "skipped": 0,
            "decisive": 1,
            "passRate": 0,
            "strictPassRate": 0,
            "passAll": false,
            "flaky": false,
            "wilson95": {
              "low": 0,
              "high": 0.7934506856227626
            }
          },
          "taskOutcome": "fail",
          "failedEvaluators": [
            "tbench-reward"
          ],
          "runs": [
            {
              "resultId": "tb41-arm-9e41885a-ae7d-468e-851c-cd0364d013bf",
              "name": "baseline",
              "repeat": 1,
              "status": "fail",
              "score": 0,
              "failedEvaluators": [
                "tbench-reward"
              ]
            }
          ],
          "scores": {
            "verdict.score": {
              "n": 1,
              "missing": 0,
              "mean": 0,
              "median": 0,
              "min": 0,
              "max": 0,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "evaluator:tbench-reward.score": {
              "n": 1,
              "missing": 0,
              "mean": 0,
              "median": 0,
              "min": 0,
              "max": 0,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            }
          },
          "resources": {
            "steps": {
              "n": 1,
              "missing": 0,
              "mean": 12,
              "median": 12,
              "min": 12,
              "max": 12,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "modelCalls": {
              "n": 1,
              "missing": 0,
              "mean": 12,
              "median": 12,
              "min": 12,
              "max": 12,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "toolCalls": {
              "n": 1,
              "missing": 0,
              "mean": 22,
              "median": 22,
              "min": 22,
              "max": 22,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "toolErrors": {
              "n": 1,
              "missing": 0,
              "mean": 0,
              "median": 0,
              "min": 0,
              "max": 0,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "durationMs": {
              "n": 1,
              "missing": 0,
              "mean": 367707,
              "median": 367707,
              "min": 367707,
              "max": 367707,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "usage.inputTokens": {
              "n": 1,
              "missing": 0,
              "mean": 8001,
              "median": 8001,
              "min": 8001,
              "max": 8001,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "usage.cacheReadTokens": {
              "n": 1,
              "missing": 0,
              "mean": 239488,
              "median": 239488,
              "min": 239488,
              "max": 239488,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "usage.cacheWriteTokens": {
              "n": 0,
              "missing": 1,
              "mean": null,
              "median": null,
              "min": null,
              "max": null,
              "range": null,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "usage.outputTokens": {
              "n": 1,
              "missing": 0,
              "mean": 21986,
              "median": 21986,
              "min": 21986,
              "max": 21986,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "usage.reasoningTokens": {
              "n": 0,
              "missing": 1,
              "mean": null,
              "median": null,
              "min": null,
              "max": null,
              "range": null,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            }
          }
        },
        {
          "taskId": "session-window-debug",
          "repeatCount": 1,
          "binary": {
            "total": 1,
            "pass": 0,
            "fail": 1,
            "inconclusive": 0,
            "error": 0,
            "skipped": 0,
            "decisive": 1,
            "passRate": 0,
            "strictPassRate": 0,
            "passAll": false,
            "flaky": false,
            "wilson95": {
              "low": 0,
              "high": 0.7934506856227626
            }
          },
          "taskOutcome": "fail",
          "failedEvaluators": [
            "tbench-reward"
          ],
          "runs": [
            {
              "resultId": "tb41-arm-84491987-c1a1-4e6c-93bd-e5745ba63c57",
              "name": "baseline",
              "repeat": 1,
              "status": "fail",
              "score": 0,
              "failedEvaluators": [
                "tbench-reward"
              ]
            }
          ],
          "scores": {
            "verdict.score": {
              "n": 1,
              "missing": 0,
              "mean": 0,
              "median": 0,
              "min": 0,
              "max": 0,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "evaluator:tbench-reward.score": {
              "n": 1,
              "missing": 0,
              "mean": 0,
              "median": 0,
              "min": 0,
              "max": 0,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            }
          },
          "resources": {
            "steps": {
              "n": 1,
              "missing": 0,
              "mean": 12,
              "median": 12,
              "min": 12,
              "max": 12,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "modelCalls": {
              "n": 1,
              "missing": 0,
              "mean": 12,
              "median": 12,
              "min": 12,
              "max": 12,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "toolCalls": {
              "n": 1,
              "missing": 0,
              "mean": 18,
              "median": 18,
              "min": 18,
              "max": 18,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "toolErrors": {
              "n": 1,
              "missing": 0,
              "mean": 0,
              "median": 0,
              "min": 0,
              "max": 0,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "durationMs": {
              "n": 1,
              "missing": 0,
              "mean": 424064,
              "median": 424064,
              "min": 424064,
              "max": 424064,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "usage.inputTokens": {
              "n": 1,
              "missing": 0,
              "mean": 9167,
              "median": 9167,
              "min": 9167,
              "max": 9167,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "usage.cacheReadTokens": {
              "n": 1,
              "missing": 0,
              "mean": 586496,
              "median": 586496,
              "min": 586496,
              "max": 586496,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "usage.cacheWriteTokens": {
              "n": 0,
              "missing": 1,
              "mean": null,
              "median": null,
              "min": null,
              "max": null,
              "range": null,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "usage.outputTokens": {
              "n": 1,
              "missing": 0,
              "mean": 64282,
              "median": 64282,
              "min": 64282,
              "max": 64282,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "usage.reasoningTokens": {
              "n": 0,
              "missing": 1,
              "mean": null,
              "median": null,
              "min": null,
              "max": null,
              "range": null,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            }
          }
        }
      ]
    },
    "candidate-a-repro-first": {
      "name": "candidate-a-repro-first",
      "taskCount": 2,
      "repeatCount": 2,
      "flakyTasks": 0,
      "binary": {
        "total": 2,
        "pass": 0,
        "fail": 2,
        "inconclusive": 0,
        "error": 0,
        "skipped": 0,
        "decisive": 2,
        "passRate": 0,
        "strictPassRate": 0,
        "passAll": false,
        "flaky": false,
        "wilson95": {
          "low": 0,
          "high": 0.6576197724933469
        }
      },
      "taskBinary": {
        "total": 2,
        "pass": 0,
        "fail": 2,
        "inconclusive": 0,
        "error": 0,
        "skipped": 0,
        "decisive": 2,
        "passRate": 0,
        "strictPassRate": 0,
        "passAll": false,
        "flaky": false,
        "wilson95": {
          "low": 0,
          "high": 0.6576197724933469
        }
      },
      "scores": {
        "verdict.score": {
          "n": 2,
          "missing": 0,
          "mean": 0,
          "median": 0,
          "min": 0,
          "max": 0,
          "range": 0,
          "sd": 0,
          "se": 0,
          "mad": 0,
          "iqr": 0
        },
        "evaluator:tbench-reward.score": {
          "n": 2,
          "missing": 0,
          "mean": 0,
          "median": 0,
          "min": 0,
          "max": 0,
          "range": 0,
          "sd": 0,
          "se": 0,
          "mad": 0,
          "iqr": 0
        }
      },
      "resources": {
        "steps": {
          "n": 2,
          "missing": 0,
          "mean": 15,
          "median": 15,
          "min": 12,
          "max": 18,
          "range": 6,
          "sd": 4.242640687119285,
          "se": 2.9999999999999996,
          "mad": 4.4478,
          "iqr": 3
        },
        "modelCalls": {
          "n": 2,
          "missing": 0,
          "mean": 15,
          "median": 15,
          "min": 12,
          "max": 18,
          "range": 6,
          "sd": 4.242640687119285,
          "se": 2.9999999999999996,
          "mad": 4.4478,
          "iqr": 3
        },
        "toolCalls": {
          "n": 2,
          "missing": 0,
          "mean": 17.5,
          "median": 17.5,
          "min": 11,
          "max": 24,
          "range": 13,
          "sd": 9.192388155425117,
          "se": 6.499999999999999,
          "mad": 9.636899999999999,
          "iqr": 6.5
        },
        "toolErrors": {
          "n": 2,
          "missing": 0,
          "mean": 0,
          "median": 0,
          "min": 0,
          "max": 0,
          "range": 0,
          "sd": 0,
          "se": 0,
          "mad": 0,
          "iqr": 0
        },
        "durationMs": {
          "n": 2,
          "missing": 0,
          "mean": 307155.5,
          "median": 307155.5,
          "min": 198406,
          "max": 415905,
          "range": 217499,
          "sd": 153795.0178012929,
          "se": 108749.5,
          "mad": 161232.00869999998,
          "iqr": 108749.5
        },
        "usage.inputTokens": {
          "n": 2,
          "missing": 0,
          "mean": 14236,
          "median": 14236,
          "min": 12902,
          "max": 15570,
          "range": 2668,
          "sd": 1886.5608922057088,
          "se": 1334,
          "mad": 1977.7884,
          "iqr": 1334
        },
        "usage.cacheReadTokens": {
          "n": 2,
          "missing": 0,
          "mean": 597184,
          "median": 597184,
          "min": 227840,
          "max": 966528,
          "range": 738688,
          "sd": 522331.29398112843,
          "se": 369344,
          "mad": 547589.4144,
          "iqr": 369344
        },
        "usage.cacheWriteTokens": {
          "n": 0,
          "missing": 2,
          "mean": null,
          "median": null,
          "min": null,
          "max": null,
          "range": null,
          "sd": null,
          "se": null,
          "mad": null,
          "iqr": null
        },
        "usage.outputTokens": {
          "n": 2,
          "missing": 0,
          "mean": 44468.5,
          "median": 44468.5,
          "min": 20066,
          "max": 68871,
          "range": 48805,
          "sd": 34510.34645580945,
          "se": 24402.499999999996,
          "mad": 36179.146499999995,
          "iqr": 24402.5
        },
        "usage.reasoningTokens": {
          "n": 0,
          "missing": 2,
          "mean": null,
          "median": null,
          "min": null,
          "max": null,
          "range": null,
          "sd": null,
          "se": null,
          "mad": null,
          "iqr": null
        }
      },
      "perTask": [
        {
          "taskId": "bun-sourcemap-leak",
          "repeatCount": 1,
          "binary": {
            "total": 1,
            "pass": 0,
            "fail": 1,
            "inconclusive": 0,
            "error": 0,
            "skipped": 0,
            "decisive": 1,
            "passRate": 0,
            "strictPassRate": 0,
            "passAll": false,
            "flaky": false,
            "wilson95": {
              "low": 0,
              "high": 0.7934506856227626
            }
          },
          "taskOutcome": "fail",
          "failedEvaluators": [
            "tbench-reward"
          ],
          "runs": [
            {
              "resultId": "tb41-arm-78359de5-fed7-4c76-8907-a38b8e6702f7",
              "name": "candidate-a-repro-first",
              "repeat": 1,
              "status": "fail",
              "score": 0,
              "failedEvaluators": [
                "tbench-reward"
              ]
            }
          ],
          "scores": {
            "verdict.score": {
              "n": 1,
              "missing": 0,
              "mean": 0,
              "median": 0,
              "min": 0,
              "max": 0,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "evaluator:tbench-reward.score": {
              "n": 1,
              "missing": 0,
              "mean": 0,
              "median": 0,
              "min": 0,
              "max": 0,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            }
          },
          "resources": {
            "steps": {
              "n": 1,
              "missing": 0,
              "mean": 12,
              "median": 12,
              "min": 12,
              "max": 12,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "modelCalls": {
              "n": 1,
              "missing": 0,
              "mean": 12,
              "median": 12,
              "min": 12,
              "max": 12,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "toolCalls": {
              "n": 1,
              "missing": 0,
              "mean": 11,
              "median": 11,
              "min": 11,
              "max": 11,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "toolErrors": {
              "n": 1,
              "missing": 0,
              "mean": 0,
              "median": 0,
              "min": 0,
              "max": 0,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "durationMs": {
              "n": 1,
              "missing": 0,
              "mean": 198406,
              "median": 198406,
              "min": 198406,
              "max": 198406,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "usage.inputTokens": {
              "n": 1,
              "missing": 0,
              "mean": 12902,
              "median": 12902,
              "min": 12902,
              "max": 12902,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "usage.cacheReadTokens": {
              "n": 1,
              "missing": 0,
              "mean": 227840,
              "median": 227840,
              "min": 227840,
              "max": 227840,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "usage.cacheWriteTokens": {
              "n": 0,
              "missing": 1,
              "mean": null,
              "median": null,
              "min": null,
              "max": null,
              "range": null,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "usage.outputTokens": {
              "n": 1,
              "missing": 0,
              "mean": 20066,
              "median": 20066,
              "min": 20066,
              "max": 20066,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "usage.reasoningTokens": {
              "n": 0,
              "missing": 1,
              "mean": null,
              "median": null,
              "min": null,
              "max": null,
              "range": null,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            }
          }
        },
        {
          "taskId": "session-window-debug",
          "repeatCount": 1,
          "binary": {
            "total": 1,
            "pass": 0,
            "fail": 1,
            "inconclusive": 0,
            "error": 0,
            "skipped": 0,
            "decisive": 1,
            "passRate": 0,
            "strictPassRate": 0,
            "passAll": false,
            "flaky": false,
            "wilson95": {
              "low": 0,
              "high": 0.7934506856227626
            }
          },
          "taskOutcome": "fail",
          "failedEvaluators": [
            "tbench-reward"
          ],
          "runs": [
            {
              "resultId": "tb41-arm-0d7391a3-a414-4b93-8739-317522c9b080",
              "name": "candidate-a-repro-first",
              "repeat": 1,
              "status": "fail",
              "score": 0,
              "failedEvaluators": [
                "tbench-reward"
              ]
            }
          ],
          "scores": {
            "verdict.score": {
              "n": 1,
              "missing": 0,
              "mean": 0,
              "median": 0,
              "min": 0,
              "max": 0,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "evaluator:tbench-reward.score": {
              "n": 1,
              "missing": 0,
              "mean": 0,
              "median": 0,
              "min": 0,
              "max": 0,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            }
          },
          "resources": {
            "steps": {
              "n": 1,
              "missing": 0,
              "mean": 18,
              "median": 18,
              "min": 18,
              "max": 18,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "modelCalls": {
              "n": 1,
              "missing": 0,
              "mean": 18,
              "median": 18,
              "min": 18,
              "max": 18,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "toolCalls": {
              "n": 1,
              "missing": 0,
              "mean": 24,
              "median": 24,
              "min": 24,
              "max": 24,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "toolErrors": {
              "n": 1,
              "missing": 0,
              "mean": 0,
              "median": 0,
              "min": 0,
              "max": 0,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "durationMs": {
              "n": 1,
              "missing": 0,
              "mean": 415905,
              "median": 415905,
              "min": 415905,
              "max": 415905,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "usage.inputTokens": {
              "n": 1,
              "missing": 0,
              "mean": 15570,
              "median": 15570,
              "min": 15570,
              "max": 15570,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "usage.cacheReadTokens": {
              "n": 1,
              "missing": 0,
              "mean": 966528,
              "median": 966528,
              "min": 966528,
              "max": 966528,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "usage.cacheWriteTokens": {
              "n": 0,
              "missing": 1,
              "mean": null,
              "median": null,
              "min": null,
              "max": null,
              "range": null,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "usage.outputTokens": {
              "n": 1,
              "missing": 0,
              "mean": 68871,
              "median": 68871,
              "min": 68871,
              "max": 68871,
              "range": 0,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            },
            "usage.reasoningTokens": {
              "n": 0,
              "missing": 1,
              "mean": null,
              "median": null,
              "min": null,
              "max": null,
              "range": null,
              "sd": null,
              "se": null,
              "mad": null,
              "iqr": null
            }
          }
        }
      ]
    }
  },
  "comparisons": [
    {
      "name": "candidate-a-repro-first",
      "verdict": {
        "status": "pass",
        "score": null,
        "explain": "All 1 required gate passed."
      },
      "mcnemar": {
        "pairedTasks": 2,
        "excludedTasks": 0,
        "unpairedBaselineTasks": 0,
        "unpairedTreatmentTasks": 0,
        "bothPass": 0,
        "bothFail": 2,
        "b": 0,
        "c": 0,
        "discordant": 0,
        "pValue": 1,
        "alpha": 0.05,
        "minDiscordantForAlpha": 5,
        "underpowered": true,
        "significant": false,
        "status": "inconclusive"
      },
      "regression": {
        "pairedTasks": 2,
        "excludedTasks": 0,
        "unpairedBaselineTasks": 0,
        "unpairedTreatmentTasks": 0,
        "completePairs": true,
        "baselinePassCount": 0,
        "strictBaselinePassCount": 0,
        "regressedCount": 0,
        "nonPassFromPassCount": 0,
        "fixedCount": 0,
        "regressionRate": null,
        "strictRegressionRate": null,
        "regressedTaskIds": [],
        "nonPassFromPassTaskIds": [],
        "fixedTaskIds": []
      },
      "gates": [
        {
          "id": "mcnemar",
          "type": "mcnemar",
          "required": false,
          "verdict": {
            "status": "inconclusive",
            "score": null,
            "explain": "One-sided McNemar underpowered (b=0, c=0, discordant=0 < 5 needed for alpha=0.05, p=1.0000)."
          },
          "evidence": {
            "pairedTasks": 2,
            "excludedTasks": 0,
            "unpairedBaselineTasks": 0,
            "unpairedTreatmentTasks": 0,
            "bothPass": 0,
            "bothFail": 2,
            "b": 0,
            "c": 0,
            "discordant": 0,
            "pValue": 1,
            "alpha": 0.05,
            "minDiscordantForAlpha": 5,
            "underpowered": true,
            "significant": false,
            "status": "inconclusive"
          }
        },
        {
          "id": "regression_gate",
          "type": "regression_gate",
          "required": true,
          "verdict": {
            "status": "pass",
            "score": null,
            "explain": "Regression gate passed (regressed=0/0, strict=0/0)."
          },
          "evidence": {
            "pairedTasks": 2,
            "excludedTasks": 0,
            "unpairedBaselineTasks": 0,
            "unpairedTreatmentTasks": 0,
            "completePairs": true,
            "baselinePassCount": 0,
            "strictBaselinePassCount": 0,
            "regressedCount": 0,
            "nonPassFromPassCount": 0,
            "fixedCount": 0,
            "regressionRate": null,
            "strictRegressionRate": null,
            "regressedTaskIds": [],
            "nonPassFromPassTaskIds": [],
            "fixedTaskIds": []
          }
        }
      ]
    }
  ],
  "provenance": {
    "configHash": "68401ce3723063301f33a13c70cb29b17e7b5800bf608dc1422e61c0b601cdf1",
    "configPath": null,
    "durationMs": 5
  }
}
```

</details>
