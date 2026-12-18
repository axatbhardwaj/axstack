# Upgrading to Axstack 7.0.0

Axstack 7.0.0 is a major release because some commands now hold or fail on
input that 6.0.0 accepted. No command or flag was removed, and the
[v6 upgrade guide](upgrading-v6.md) still applies.

This guide follows two rules, so that it stays complete without listing every
odd input:
- **Real input**, meaning configs, records our own tools write, normal CLI use
  and real hosts, gets one runnable before and after case for each changed exit
  or output.
- **Malformed or hostile input**, meaning anything no shipped tool or real
  service produces, gets one class per input channel. Each class has one
  statement and one probe, and covers every member and every caller of the
  changed check on that channel.

Malformed or hostile inputs that 6.0.0 accepted now hold (exit 2), fail
(exit 1), or, for a working-directory `bunfig.toml`, no longer take effect.
A missing case is a finding only when a real producer lacks a case,
a probe fails, or a hostile input now passes.

| Real input | 6.0.0 | 7.0.0 | Fix |
|---|---|---|---|
| `forge-collect.js` live read of a renamed repository | 0 | 2 | Update the configured `--repo` to the current `owner/name` |
| Same, while a check is pending | 2, blocked on `checks` | 2, mismatch, every term blocked | Same |
| `forge-collect.js` live read on a GitHub Enterprise host | 0 | 2 | Save both reads and run `collect --input` |
| Same, while a check is pending | 2, blocked on `checks` | 2, mismatch, every term blocked | Same |
| `forge-collect.js` owner or number that GitHub refuses | 2 | 1 | Pass a real `owner/name` and a number of at most 15 digits |
| `hold-check.js` on a record with a `dependency.pr`, typed or `null` | 2 | 0 | None: 7.0.0 accepts the field `build` writes |
| `hold-check.js` on a record with a `dependency.pr` that still holds (paused, `explicit-pause`, or no `step.assumption`) | 2 | 2, new shape or `holdCode` | None |
| `--help` of `forge-collect.js`, `hold-check.js` and `wait-record.js` | 0 | 0, new text | None |
| `axstack host -h`, or `host` with other flags and `--help` | 0 | 1 | Run `axstack host --help` alone |
| `axstack host check --help` | 1 | 0 | None |
| `axstack host check -h` | 1 | 1, new message | Use `axstack host check --help` |
| `axstack host --help` and bare `axstack host` | 0 and 1 | same exits, new text | None |
| Workflow opt-in on a late load or a forward clock step | 1 | 0 | None |
| Workflow opt-in on a backward clock step past 15 seconds | 0 | 1 | Rerun the opt-in |
| npm `axstack` bin under an `env` without `-S` | 0 | 125 (GNU before 8.30) or 1 (BusyBox) | Use GNU coreutils 8.30 or later, or run `bun <package>/bin/axstack.js` |

Each section shows the 6.0.0 input, what 7.0.0 reports, and the fix.
`tests/workflows/upgrading-v7.test.js` writes every file on this page and runs
every command against the real helpers. Each `case=` and `class=` block is
bound to that test's manifest, which also runs the probes that cannot sit on
this page. A test-owned `gh` answers each read from `github.json` by
`owner/name#number`, so that nothing reaches GitHub, and `$STATE` stands for a
private state directory holding the `state/` files. The `axstack` lines run
the package's npm bin.

## Renamed repositories

GitHub answers a read of a renamed or transferred repository under its new
name. 6.0.0 accepted that answer, while 7.0.0 fails both reads, because a
redirected answer must not pass as the requested pull request.

```json github.json
{
  "old-owner/app#7": {
    "data": {
      "repository": {
        "nameWithOwner": "new-owner/app",
        "pullRequest": {
          "number": 7,
          "url": "https://github.com/new-owner/app/pull/7",
          "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          "baseRefName": "main",
          "body": "Synthetic change.",
          "state": "OPEN",
          "isDraft": false,
          "mergeable": "MERGEABLE",
          "mergeStateStatus": "CLEAN",
          "reviewDecision": "APPROVED",
          "isMergeQueueEnabled": false,
          "autoMergeRequest": null,
          "mergeQueueEntry": null,
          "reviewRequests": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": []
          },
          "reviews": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": [
              {
                "id": "r1",
                "state": "APPROVED",
                "body": "ok",
                "submittedAt": "2026-01-01T00:00:00Z",
                "author": {
                  "login": "reviewer-one",
                  "__typename": "User"
                },
                "commit": {
                  "oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
                }
              }
            ]
          },
          "comments": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": []
          },
          "reviewThreads": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": [
              {
                "isResolved": true
              }
            ]
          },
          "commits": {
            "nodes": [
              {
                "commit": {
                  "oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                  "statusCheckRollup": {
                    "contexts": {
                      "pageInfo": {
                        "hasNextPage": false
                      },
                      "nodes": [
                        {
                          "__typename": "CheckRun",
                          "name": "ci",
                          "status": "COMPLETED",
                          "conclusion": "SUCCESS"
                        }
                      ]
                    }
                  }
                }
              }
            ]
          }
        }
      }
    }
  },
  "new-owner/app#7": {
    "data": {
      "repository": {
        "nameWithOwner": "new-owner/app",
        "pullRequest": {
          "number": 7,
          "url": "https://github.com/new-owner/app/pull/7",
          "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          "baseRefName": "main",
          "body": "Synthetic change.",
          "state": "OPEN",
          "isDraft": false,
          "mergeable": "MERGEABLE",
          "mergeStateStatus": "CLEAN",
          "reviewDecision": "APPROVED",
          "isMergeQueueEnabled": false,
          "autoMergeRequest": null,
          "mergeQueueEntry": null,
          "reviewRequests": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": []
          },
          "reviews": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": [
              {
                "id": "r1",
                "state": "APPROVED",
                "body": "ok",
                "submittedAt": "2026-01-01T00:00:00Z",
                "author": {
                  "login": "reviewer-one",
                  "__typename": "User"
                },
                "commit": {
                  "oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
                }
              }
            ]
          },
          "comments": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": []
          },
          "reviewThreads": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": [
              {
                "isResolved": true
              }
            ]
          },
          "commits": {
            "nodes": [
              {
                "commit": {
                  "oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                  "statusCheckRollup": {
                    "contexts": {
                      "pageInfo": {
                        "hasNextPage": false
                      },
                      "nodes": [
                        {
                          "__typename": "CheckRun",
                          "name": "ci",
                          "status": "COMPLETED",
                          "conclusion": "SUCCESS"
                        }
                      ]
                    }
                  }
                }
              }
            ]
          }
        }
      }
    }
  }
}
```

```sh exit=2 before=0 case=forge-renamed
bun skills/axstack/scripts/forge-collect.js collect --repo old-owner/app --pr 7 --json
```

```text
returned pull request mismatch: repository, url repository
```

While a check is still pending, 6.0.0 held with exit 2 and named only the
`checks` blocker. 7.0.0 still exits 2, but fails both reads, so that every term
is blocked and no `prFile` is produced.

```json github.json
{
  "old-owner/app#8": {
    "data": {
      "repository": {
        "nameWithOwner": "new-owner/app",
        "pullRequest": {
          "number": 8,
          "url": "https://github.com/new-owner/app/pull/8",
          "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          "baseRefName": "main",
          "body": "Synthetic change.",
          "state": "OPEN",
          "isDraft": false,
          "mergeable": "MERGEABLE",
          "mergeStateStatus": "CLEAN",
          "reviewDecision": "APPROVED",
          "isMergeQueueEnabled": false,
          "autoMergeRequest": null,
          "mergeQueueEntry": null,
          "reviewRequests": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": []
          },
          "reviews": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": [
              {
                "id": "r1",
                "state": "APPROVED",
                "body": "ok",
                "submittedAt": "2026-01-01T00:00:00Z",
                "author": {
                  "login": "reviewer-one",
                  "__typename": "User"
                },
                "commit": {
                  "oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
                }
              }
            ]
          },
          "comments": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": []
          },
          "reviewThreads": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": [
              {
                "isResolved": true
              }
            ]
          },
          "commits": {
            "nodes": [
              {
                "commit": {
                  "oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                  "statusCheckRollup": {
                    "contexts": {
                      "pageInfo": {
                        "hasNextPage": false
                      },
                      "nodes": [
                        {
                          "__typename": "CheckRun",
                          "name": "ci",
                          "status": "IN_PROGRESS",
                          "conclusion": null
                        }
                      ]
                    }
                  }
                }
              }
            ]
          }
        }
      }
    }
  },
  "new-owner/app#7": {
    "data": {
      "repository": {
        "nameWithOwner": "new-owner/app",
        "pullRequest": {
          "number": 7,
          "url": "https://github.com/new-owner/app/pull/7",
          "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          "baseRefName": "main",
          "body": "Synthetic change.",
          "state": "OPEN",
          "isDraft": false,
          "mergeable": "MERGEABLE",
          "mergeStateStatus": "CLEAN",
          "reviewDecision": "APPROVED",
          "isMergeQueueEnabled": false,
          "autoMergeRequest": null,
          "mergeQueueEntry": null,
          "reviewRequests": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": []
          },
          "reviews": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": [
              {
                "id": "r1",
                "state": "APPROVED",
                "body": "ok",
                "submittedAt": "2026-01-01T00:00:00Z",
                "author": {
                  "login": "reviewer-one",
                  "__typename": "User"
                },
                "commit": {
                  "oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
                }
              }
            ]
          },
          "comments": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": []
          },
          "reviewThreads": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": [
              {
                "isResolved": true
              }
            ]
          },
          "commits": {
            "nodes": [
              {
                "commit": {
                  "oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                  "statusCheckRollup": {
                    "contexts": {
                      "pageInfo": {
                        "hasNextPage": false
                      },
                      "nodes": [
                        {
                          "__typename": "CheckRun",
                          "name": "ci",
                          "status": "COMPLETED",
                          "startedAt": "2026-01-01T00:00:00Z",
                          "conclusion": "SUCCESS"
                        }
                      ]
                    }
                  }
                }
              }
            ]
          }
        }
      }
    }
  }
}
```

```sh exit=2 before=2 case=forge-renamed-pending
bun skills/axstack/scripts/forge-collect.js collect --repo old-owner/app --pr 8 --json
```

```text
returned pull request mismatch: repository, url repository
```

Update the configured `--repo` to the current `owner/name`.

```sh exit=0
bun skills/axstack/scripts/forge-collect.js collect --repo new-owner/app --pr 7 --json
```

## GitHub Enterprise hosts

7.0.0 accepts only `https://github.com/<owner>/<name>/pull/<n>` as a returned
pull request URL. A live read whose `gh` host is a GitHub Enterprise server
returns another host, so it fails.

```json github.json
{
  "corp/app#7": {
    "data": {
      "repository": {
        "nameWithOwner": "corp/app",
        "pullRequest": {
          "number": 7,
          "url": "https://ghe.example.com/corp/app/pull/7",
          "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          "baseRefName": "main",
          "body": "Synthetic change.",
          "state": "OPEN",
          "isDraft": false,
          "mergeable": "MERGEABLE",
          "mergeStateStatus": "CLEAN",
          "reviewDecision": "APPROVED",
          "isMergeQueueEnabled": false,
          "autoMergeRequest": null,
          "mergeQueueEntry": null,
          "reviewRequests": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": []
          },
          "reviews": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": [
              {
                "id": "r1",
                "state": "APPROVED",
                "body": "ok",
                "submittedAt": "2026-01-01T00:00:00Z",
                "author": {
                  "login": "reviewer-one",
                  "__typename": "User"
                },
                "commit": {
                  "oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
                }
              }
            ]
          },
          "comments": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": []
          },
          "reviewThreads": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": [
              {
                "isResolved": true
              }
            ]
          },
          "commits": {
            "nodes": [
              {
                "commit": {
                  "oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                  "statusCheckRollup": {
                    "contexts": {
                      "pageInfo": {
                        "hasNextPage": false
                      },
                      "nodes": [
                        {
                          "__typename": "CheckRun",
                          "name": "ci",
                          "status": "COMPLETED",
                          "conclusion": "SUCCESS"
                        }
                      ]
                    }
                  }
                }
              }
            ]
          }
        }
      }
    }
  }
}
```

```sh exit=2 before=0 case=forge-enterprise
bun skills/axstack/scripts/forge-collect.js collect --repo corp/app --pr 7 --json
```

```text
returned pull request mismatch: url
```

While a check is pending, 6.0.0 held with exit 2 on the `checks` blocker
alone, and 7.0.0 fails both reads the same way.

```json github.json
{
  "corp/app#8": {
    "data": {
      "repository": {
        "nameWithOwner": "corp/app",
        "pullRequest": {
          "number": 8,
          "url": "https://ghe.example.com/corp/app/pull/8",
          "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          "baseRefName": "main",
          "body": "Synthetic change.",
          "state": "OPEN",
          "isDraft": false,
          "mergeable": "MERGEABLE",
          "mergeStateStatus": "CLEAN",
          "reviewDecision": "APPROVED",
          "isMergeQueueEnabled": false,
          "autoMergeRequest": null,
          "mergeQueueEntry": null,
          "reviewRequests": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": []
          },
          "reviews": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": [
              {
                "id": "r1",
                "state": "APPROVED",
                "body": "ok",
                "submittedAt": "2026-01-01T00:00:00Z",
                "author": {
                  "login": "reviewer-one",
                  "__typename": "User"
                },
                "commit": {
                  "oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
                }
              }
            ]
          },
          "comments": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": []
          },
          "reviewThreads": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": [
              {
                "isResolved": true
              }
            ]
          },
          "commits": {
            "nodes": [
              {
                "commit": {
                  "oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                  "statusCheckRollup": {
                    "contexts": {
                      "pageInfo": {
                        "hasNextPage": false
                      },
                      "nodes": [
                        {
                          "__typename": "CheckRun",
                          "name": "ci",
                          "status": "IN_PROGRESS",
                          "conclusion": null
                        }
                      ]
                    }
                  }
                }
              }
            ]
          }
        }
      }
    }
  }
}
```

```sh exit=2 before=2 case=forge-enterprise-pending
bun skills/axstack/scripts/forge-collect.js collect --repo corp/app --pr 8 --json
```

```text
returned pull request mismatch: url
```

Offline mode has no request, so it does not check the host. Save both reads
from the Enterprise server and collect them with `--input`.

```json enterprise-reads.json
{
  "pullRequest": {
    "data": {
      "repository": {
        "nameWithOwner": "corp/app",
        "pullRequest": {
          "number": 7,
          "url": "https://ghe.example.com/corp/app/pull/7",
          "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          "baseRefName": "main",
          "body": "Synthetic change.",
          "state": "OPEN",
          "isDraft": false,
          "mergeable": "MERGEABLE",
          "mergeStateStatus": "CLEAN",
          "reviewDecision": "APPROVED",
          "isMergeQueueEnabled": false,
          "autoMergeRequest": null,
          "mergeQueueEntry": null,
          "reviewRequests": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": []
          },
          "reviews": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": [
              {
                "id": "r1",
                "state": "APPROVED",
                "body": "ok",
                "submittedAt": "2026-01-01T00:00:00Z",
                "author": {
                  "login": "reviewer-one",
                  "__typename": "User"
                },
                "commit": {
                  "oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
                }
              }
            ]
          },
          "comments": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": []
          },
          "reviewThreads": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": [
              {
                "isResolved": true
              }
            ]
          },
          "commits": {
            "nodes": [
              {
                "commit": {
                  "oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                  "statusCheckRollup": {
                    "contexts": {
                      "pageInfo": {
                        "hasNextPage": false
                      },
                      "nodes": [
                        {
                          "__typename": "CheckRun",
                          "name": "ci",
                          "status": "COMPLETED",
                          "startedAt": "2026-01-01T00:00:00Z",
                          "conclusion": "SUCCESS"
                        }
                      ]
                    }
                  }
                }
              }
            ]
          }
        }
      }
    }
  },
  "recheck": {
    "data": {
      "repository": {
        "nameWithOwner": "corp/app",
        "pullRequest": {
          "number": 7,
          "url": "https://ghe.example.com/corp/app/pull/7",
          "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          "baseRefName": "main",
          "body": "Synthetic change.",
          "state": "OPEN",
          "isDraft": false,
          "mergeable": "MERGEABLE",
          "mergeStateStatus": "CLEAN",
          "reviewDecision": "APPROVED",
          "isMergeQueueEnabled": false,
          "autoMergeRequest": null,
          "mergeQueueEntry": null,
          "reviewRequests": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": []
          },
          "reviews": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": [
              {
                "id": "r1",
                "state": "APPROVED",
                "body": "ok",
                "submittedAt": "2026-01-01T00:00:00Z",
                "author": {
                  "login": "reviewer-one",
                  "__typename": "User"
                },
                "commit": {
                  "oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
                }
              }
            ]
          },
          "comments": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": []
          },
          "reviewThreads": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": [
              {
                "isResolved": true
              }
            ]
          },
          "commits": {
            "nodes": [
              {
                "commit": {
                  "oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                  "statusCheckRollup": {
                    "contexts": {
                      "pageInfo": {
                        "hasNextPage": false
                      },
                      "nodes": [
                        {
                          "__typename": "CheckRun",
                          "name": "ci",
                          "status": "COMPLETED",
                          "startedAt": "2026-01-01T00:00:00Z",
                          "conclusion": "SUCCESS"
                        }
                      ]
                    }
                  }
                }
              }
            ]
          }
        }
      }
    }
  }
}
```

```sh exit=0
bun skills/axstack/scripts/forge-collect.js collect --input enterprise-reads.json --json
```

## Requests GitHub refuses

7.0.0 checks `--repo` against Axstack's owner and name grammar, which follows
GitHub's public rules, and `--pr` for 1 to 15 digits, before any `gh` call.
An owner outside that grammar exits 1 before any read. A typo such as `my-org-` (an
owner cannot end with a hyphen) or a 16-digit number reached GitHub on 6.0.0,
which could not find it, and exited 2. 7.0.0 exits 1 before asking.

```json github.json
{
  "new-owner/app#7": {
    "data": {
      "repository": {
        "nameWithOwner": "new-owner/app",
        "pullRequest": {
          "number": 7,
          "url": "https://github.com/new-owner/app/pull/7",
          "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          "baseRefName": "main",
          "body": "Synthetic change.",
          "state": "OPEN",
          "isDraft": false,
          "mergeable": "MERGEABLE",
          "mergeStateStatus": "CLEAN",
          "reviewDecision": "APPROVED",
          "isMergeQueueEnabled": false,
          "autoMergeRequest": null,
          "mergeQueueEntry": null,
          "reviewRequests": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": []
          },
          "reviews": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": [
              {
                "id": "r1",
                "state": "APPROVED",
                "body": "ok",
                "submittedAt": "2026-01-01T00:00:00Z",
                "author": {
                  "login": "reviewer-one",
                  "__typename": "User"
                },
                "commit": {
                  "oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
                }
              }
            ]
          },
          "comments": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": []
          },
          "reviewThreads": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": [
              {
                "isResolved": true
              }
            ]
          },
          "commits": {
            "nodes": [
              {
                "commit": {
                  "oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                  "statusCheckRollup": {
                    "contexts": {
                      "pageInfo": {
                        "hasNextPage": false
                      },
                      "nodes": [
                        {
                          "__typename": "CheckRun",
                          "name": "ci",
                          "status": "COMPLETED",
                          "startedAt": "2026-01-01T00:00:00Z",
                          "conclusion": "SUCCESS"
                        }
                      ]
                    }
                  }
                }
              }
            ]
          }
        }
      }
    }
  }
}
```

```sh exit=1 before=2 case=forge-owner-refused
bun skills/axstack/scripts/forge-collect.js collect --repo my-org-/other --pr 7 --json
```

```text
expected --repo OWNER/NAME and --pr N
```

```sh exit=1 before=2 case=forge-number-refused
bun skills/axstack/scripts/forge-collect.js collect --repo new-owner/app --pr 9999999999999999 --json
```

```text
expected --repo OWNER/NAME and --pr N
```

```sh exit=0
bun skills/axstack/scripts/forge-collect.js collect --repo new-owner/app --pr 7 --json
```

## Typed pull requests in hold-check

A Wait record may now carry `dependency.pr`, which `wait-record.js build`
writes as `{repo, number}` naming the same pull request as a GitHub PR URL in
`dependency.id`. `dependency.pr` may be `null` only when the wait is not
`own-pr-ci-review` and `dependency.id` is not a GitHub PR URL. 6.0.0's
`hold-check.js` held any record carrying the key with exit 2, and 7.0.0
classifies it.

```json hold-pr.json
{
  "record": {
    "schemaVersion": 2,
    "recordType": "waiting-turn",
    "runId": "run-B",
    "recordedAt": "2026-12-11T10:00:00Z",
    "conditionId": "cond-1",
    "waitKind": "own-pr-ci-review",
    "diagnosis": "none",
    "pause": false,
    "dependency": {
      "kind": "pr",
      "id": "https://github.com/o/r/pull/1",
      "evidence": [
        "https://github.com/o/r/pull/1"
      ],
      "pr": {
        "repo": "o/r",
        "number": 1
      }
    },
    "owner": {
      "host": "io",
      "environmentId": "env-1",
      "threadId": "thr-1",
      "threadLink": "t3-thread://thr-1"
    },
    "lastMeaningfulProgress": {
      "at": "2026-12-11T09:00:00Z",
      "evidence": "commit-abc"
    },
    "authority": {
      "scope": "read-only",
      "evidence": "issue-864"
    },
    "nextAction": {
      "action": "Revalidate checks",
      "mode": "read-only",
      "evidence": "issue-864"
    },
    "wake": {
      "mechanism": "native-event",
      "id": "https://github.com/o/r/pull/1",
      "scope": "PR watch"
    },
    "nextEligibleCheck": null,
    "lifetime": {
      "scope": "run",
      "expiresAt": "2026-12-12T10:00:00Z"
    },
    "cleanupOwner": {
      "host": "io",
      "environmentId": "env-1",
      "threadId": "thr-1",
      "threadLink": "t3-thread://thr-1"
    }
  },
  "step": {
    "class": "read-only",
    "target": {
      "repo": "o/r",
      "pr": 1
    },
    "undo": [],
    "assumption": "the PR exists"
  },
  "grants": []
}
```

```sh exit=0 before=2 case=hold-pr-valid
bun skills/axstack/scripts/hold-check.js classify --input hold-pr.json --json
```

```text
"decision":"reversible-step"
```

Three records that carry such a `dependency.pr` still hold with exit 2, but
their output changed, because 7.0.0 no longer counts the key as unknown. A
record paused with `pause: true` now passes the shape check, so that the pause
is the only reason for the hold.

```json hold-pr-paused.json
{
  "record": {
    "schemaVersion": 2,
    "recordType": "waiting-turn",
    "runId": "run-B",
    "recordedAt": "2026-12-11T10:00:00Z",
    "conditionId": "cond-1",
    "waitKind": "active-worker",
    "diagnosis": "none",
    "pause": true,
    "dependency": {
      "kind": "delegated-tasks",
      "id": "node:delegated-task:task-1",
      "evidence": [
        "record.md"
      ],
      "pr": null
    },
    "owner": {
      "host": "io",
      "environmentId": "env-1",
      "threadId": "thr-1",
      "threadLink": "t3-thread://thr-1"
    },
    "lastMeaningfulProgress": {
      "at": "2026-12-11T09:00:00Z",
      "evidence": "commit-abc"
    },
    "authority": {
      "scope": "read-only",
      "evidence": "issue-864"
    },
    "nextAction": {
      "action": "Revalidate checks",
      "mode": "read-only",
      "evidence": "issue-864"
    },
    "wake": {
      "mechanism": "native-event",
      "id": null,
      "scope": "delegated task completion"
    },
    "nextEligibleCheck": null,
    "lifetime": {
      "scope": "run",
      "expiresAt": "2026-12-12T10:00:00Z"
    },
    "cleanupOwner": {
      "host": "io",
      "environmentId": "env-1",
      "threadId": "thr-1",
      "threadLink": "t3-thread://thr-1"
    }
  },
  "step": {
    "class": "read-only",
    "target": {
      "repo": "o/r",
      "path": "README.md"
    },
    "undo": [],
    "assumption": "the file exists"
  },
  "grants": []
}
```

```sh exit=2 before=2 case=hold-pr-paused
bun skills/axstack/scripts/hold-check.js classify --input hold-pr-paused.json --json
```

```text
"term":"shape","state":"pass"
```

A record with `waitKind: "explicit-pause"` still fails the shape check, now only
for its wait kind and no longer for the key.

```json hold-pr-explicit-pause.json
{
  "record": {
    "schemaVersion": 2,
    "recordType": "waiting-turn",
    "runId": "run-B",
    "recordedAt": "2026-12-11T10:00:00Z",
    "conditionId": "cond-1",
    "waitKind": "explicit-pause",
    "diagnosis": "none",
    "pause": false,
    "dependency": {
      "kind": "delegated-tasks",
      "id": "node:delegated-task:task-1",
      "evidence": [
        "record.md"
      ],
      "pr": null
    },
    "owner": {
      "host": "io",
      "environmentId": "env-1",
      "threadId": "thr-1",
      "threadLink": "t3-thread://thr-1"
    },
    "lastMeaningfulProgress": {
      "at": "2026-12-11T09:00:00Z",
      "evidence": "commit-abc"
    },
    "authority": {
      "scope": "read-only",
      "evidence": "issue-864"
    },
    "nextAction": {
      "action": "Revalidate checks",
      "mode": "read-only",
      "evidence": "issue-864"
    },
    "wake": {
      "mechanism": "native-event",
      "id": null,
      "scope": "delegated task completion"
    },
    "nextEligibleCheck": null,
    "lifetime": {
      "scope": "run",
      "expiresAt": "2026-12-12T10:00:00Z"
    },
    "cleanupOwner": {
      "host": "io",
      "environmentId": "env-1",
      "threadId": "thr-1",
      "threadLink": "t3-thread://thr-1"
    }
  },
  "step": {
    "class": "read-only",
    "target": {
      "repo": "o/r",
      "path": "README.md"
    },
    "undo": [],
    "assumption": "the file exists"
  },
  "grants": []
}
```

```sh exit=2 before=2 case=hold-pr-explicit-pause
bun skills/axstack/scripts/hold-check.js classify --input hold-pr-explicit-pause.json --json
```

```text
"evidence":"record.waitKind is outside its closed set"}
```

A step without the optional `assumption` held on 6.0.0 with `holdCode`
`"consent"`, from the failed shape. 7.0.0 holds it with `holdCode` `null`,
because only the missing assumption keeps it from proceeding.

```json hold-pr-no-assumption.json
{
  "record": {
    "schemaVersion": 2,
    "recordType": "waiting-turn",
    "runId": "run-B",
    "recordedAt": "2026-12-11T10:00:00Z",
    "conditionId": "cond-1",
    "waitKind": "active-worker",
    "diagnosis": "none",
    "pause": false,
    "dependency": {
      "kind": "delegated-tasks",
      "id": "node:delegated-task:task-1",
      "evidence": [
        "record.md"
      ],
      "pr": null
    },
    "owner": {
      "host": "io",
      "environmentId": "env-1",
      "threadId": "thr-1",
      "threadLink": "t3-thread://thr-1"
    },
    "lastMeaningfulProgress": {
      "at": "2026-12-11T09:00:00Z",
      "evidence": "commit-abc"
    },
    "authority": {
      "scope": "read-only",
      "evidence": "issue-864"
    },
    "nextAction": {
      "action": "Revalidate checks",
      "mode": "read-only",
      "evidence": "issue-864"
    },
    "wake": {
      "mechanism": "native-event",
      "id": null,
      "scope": "delegated task completion"
    },
    "nextEligibleCheck": null,
    "lifetime": {
      "scope": "run",
      "expiresAt": "2026-12-12T10:00:00Z"
    },
    "cleanupOwner": {
      "host": "io",
      "environmentId": "env-1",
      "threadId": "thr-1",
      "threadLink": "t3-thread://thr-1"
    }
  },
  "step": {
    "class": "read-only",
    "target": {
      "repo": "o/r",
      "path": "README.md"
    },
    "undo": []
  },
  "grants": []
}
```

```sh exit=2 before=2 case=hold-pr-no-assumption
bun skills/axstack/scripts/hold-check.js classify --input hold-pr-no-assumption.json --json
```

```text
"holdCode":null
```

`build` writes `dependency.pr: null` for a wait on something other than a pull
request. 6.0.0 held that record too, and 7.0.0 classifies it.

```json hold-pr-null.json
{
  "record": {
    "schemaVersion": 2,
    "recordType": "waiting-turn",
    "runId": "run-B",
    "recordedAt": "2026-12-11T10:00:00Z",
    "conditionId": "cond-1",
    "waitKind": "active-worker",
    "diagnosis": "none",
    "pause": false,
    "dependency": {
      "kind": "delegated-tasks",
      "id": "node:delegated-task:task-1",
      "evidence": [
        "record.md"
      ],
      "pr": null
    },
    "owner": {
      "host": "io",
      "environmentId": "env-1",
      "threadId": "thr-1",
      "threadLink": "t3-thread://thr-1"
    },
    "lastMeaningfulProgress": {
      "at": "2026-12-11T09:00:00Z",
      "evidence": "commit-abc"
    },
    "authority": {
      "scope": "read-only",
      "evidence": "issue-864"
    },
    "nextAction": {
      "action": "Revalidate checks",
      "mode": "read-only",
      "evidence": "issue-864"
    },
    "wake": {
      "mechanism": "native-event",
      "id": null,
      "scope": "delegated task completion"
    },
    "nextEligibleCheck": null,
    "lifetime": {
      "scope": "run",
      "expiresAt": "2026-12-12T10:00:00Z"
    },
    "cleanupOwner": {
      "host": "io",
      "environmentId": "env-1",
      "threadId": "thr-1",
      "threadLink": "t3-thread://thr-1"
    }
  },
  "step": {
    "class": "read-only",
    "target": {
      "repo": "o/r",
      "path": "README.md"
    },
    "undo": [],
    "assumption": "the file exists"
  },
  "grants": []
}
```

```sh exit=0 before=2 case=hold-pr-null
bun skills/axstack/scripts/hold-check.js classify --input hold-pr-null.json --json
```

```text
"decision":"reversible-step"
```

## Changed help

These still exit 0, and their help now describes the 7.0.0 checks.

```sh exit=0 before=0 case=forge-help
bun skills/axstack/scripts/forge-collect.js --help
```

```text
repository nameWithOwner and repository.pullRequest(number)
```

```sh exit=0 before=0 case=hold-help
bun skills/axstack/scripts/hold-check.js --help
```

```text
dependency.pr may be absent on legacy records
```

```sh exit=0 before=0 case=wait-help
bun skills/axstack/scripts/wait-record.js --help
```

```text
16 levels deep and 16,384 values
```

## The host subcommand

`axstack host` was an unknown command on 6.0.0, whose setup parser printed the
general help when `-h` or `--help` came alone or with its own setup flags,
such as `--yes`. 7.0.0 routes `host` to its own
parser, which takes `--help` alone or `check`.

```sh exit=1 before=0 case=host-short-help
axstack host -h
```

```text
host: expected check or --help
```

```sh exit=1 before=0 case=host-mixed-help
axstack host --yes --help
```

```text
host: expected check or --help
```

`axstack host check --help` failed on 6.0.0 and now prints the check help.

```sh exit=0 before=1 case=host-check-help
axstack host check --help
```

```text
axstack host check [--require <tool>]
```

`axstack host check -h` failed on both versions, now with the host parser's
message. Use `--help`.

```sh exit=1 before=1 case=host-check-short-help
axstack host check -h
```

```text
host: unexpected argument: -h
```

`axstack host --help` still exits 0 but prints the host help instead of the
general help, and bare `axstack host` still exits 1 with a new message.

```sh exit=0 before=0 case=host-help-text
axstack host --help
```

```text
axstack host check [--require <tool>]
```

```sh exit=1 before=1 case=host-bare
axstack host
```

```text
host: expected check or --help
```

Run `axstack host --help` alone, or `axstack host check`.

```sh exit=0
axstack host --help
```

## Workflow probe timing

`axstack workflow` opt-in starts a probe run and waits for it. 7.0.0 changes
two things, and test-owned probes against a fake `t3` show both:
- When T3 loads the workflow file late, `start` answers "This server defines
  no workflows yet". 6.0.0 failed at once with exit 1, and 7.0.0 retries for up
  to 5 seconds and passes (probe `workflow-late`).
- The 15 second polling deadline now uses a monotonic clock. A wall clock step
  20 seconds forward ended the 6.0.0 wait early and cancelled the run with
  exit 1, and 7.0.0 passes (`workflow-clock-forward`). A step 5 seconds back gave
  6.0.0 extra polls for a run that finished after 15.8 seconds, and 7.0.0 stops
  polling at 15 seconds, cancels the run and exits 1 (`workflow-clock-back`).

Rerun the opt-in when a slow run misses the deadline.

## The npm bin entry

The npm `axstack` bin is now `bin/axstack-entry.js`, whose shebang is
`#!/usr/bin/env -S bun --config=/dev/null`. An `env` without `-S` support,
such as GNU coreutils before 8.30 (Ubuntu 18.04, CentOS 7) or BusyBox (Alpine
without coreutils), rejects that line before Bun starts. GNU exits 125 and
BusyBox exits 1. The probes `bin-gnu-old-env` and `bin-busybox-env` run both
versions' shebang line under a simulated `env` that rejects `-S` with that
exit code, matching real GNU coreutils 8.29 and BusyBox 1.37.0, and a control
runs it under the host's GNU `env`. Install GNU coreutils 8.30 or
later, or run `bun <package>/bin/axstack.js` directly.

## Malformed and hostile input

Malformed or hostile inputs that 6.0.0 accepted now hold (exit 2), fail
(exit 1), or, for a working-directory `bunfig.toml`, no longer take effect.
Each class covers every input on its channel and every caller of the changed
check, so that another member of a class needs no new case.

| Class | Channel | What 7.0.0 does | Probe |
|---|---|---|---|
| `github-answer` | A live `gh` answer GitHub never sends: another repository, number or host, no `nameWithOwner` or `url`, bytes that are not strict UTF-8, or an answer to an owner, name or number outside GitHub's grammar | Each read fails and the collect holds with exit 2, and an ungrammatical request exits 1 before `gh` | `class=github-answer` below |
| `saved-read` | A hand-edited saved read for `collect --input`: a `commits.nodes` that is not a list, an object failure marker, or an own key such as `__proto__` in only one read | Holds with exit 2, where 6.0.0 passed or crashed with exit 1 | `class=saved-read` below |
| `wait-record` | A Wait record outside the schema. Over 16 levels or 16,384 values fails `wait-record.js read`, `status-screen.js` render and changed, and VOA readback, which runs `read`. A `dependency.pr` that is not a valid typed pull request fails those readers and also VOA recovery and send-check on saved records, which check `dependency.pr` but not depth or size | Readers fail the record (exit 2, or VOA reads back unknown), and `hold-check.js` rejects it as malformed input with exit 1 | `class=wait-record` below |
| `toml` | Broken TOML table headers in `~/.codex/config.toml` or the Codex status-line template, under Bun 1.3.14 | `axstack harness install` and `doctor` hold with exit 2 | probe `toml` in the test |
| `proc-environ` | A host that refuses `/proc/self/environ` to the npm bin | `axstack host` exits 2, because it cannot isolate its environment | probe `proc-environ` in the test |
| `cwd-bunfig` | A `bunfig.toml` in the working directory, such as an injected preload | The npm bin no longer loads it | probe `cwd-bunfig` in the test |

```json github.json
{
  "new-owner/app#9": {
    "data": {
      "repository": {
        "nameWithOwner": "new-owner/app",
        "pullRequest": {
          "number": 7,
          "url": "https://github.com/new-owner/app/pull/7",
          "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          "baseRefName": "main",
          "body": "Synthetic change.",
          "state": "OPEN",
          "isDraft": false,
          "mergeable": "MERGEABLE",
          "mergeStateStatus": "CLEAN",
          "reviewDecision": "APPROVED",
          "isMergeQueueEnabled": false,
          "autoMergeRequest": null,
          "mergeQueueEntry": null,
          "reviewRequests": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": []
          },
          "reviews": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": [
              {
                "id": "r1",
                "state": "APPROVED",
                "body": "ok",
                "submittedAt": "2026-01-01T00:00:00Z",
                "author": {
                  "login": "reviewer-one",
                  "__typename": "User"
                },
                "commit": {
                  "oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
                }
              }
            ]
          },
          "comments": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": []
          },
          "reviewThreads": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": [
              {
                "isResolved": true
              }
            ]
          },
          "commits": {
            "nodes": [
              {
                "commit": {
                  "oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                  "statusCheckRollup": {
                    "contexts": {
                      "pageInfo": {
                        "hasNextPage": false
                      },
                      "nodes": [
                        {
                          "__typename": "CheckRun",
                          "name": "ci",
                          "status": "COMPLETED",
                          "conclusion": "SUCCESS"
                        }
                      ]
                    }
                  }
                }
              }
            ]
          }
        }
      }
    }
  },
  "new-owner/app#7": {
    "data": {
      "repository": {
        "nameWithOwner": "new-owner/app",
        "pullRequest": {
          "number": 7,
          "url": "https://github.com/new-owner/app/pull/7",
          "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          "baseRefName": "main",
          "body": "Synthetic change.",
          "state": "OPEN",
          "isDraft": false,
          "mergeable": "MERGEABLE",
          "mergeStateStatus": "CLEAN",
          "reviewDecision": "APPROVED",
          "isMergeQueueEnabled": false,
          "autoMergeRequest": null,
          "mergeQueueEntry": null,
          "reviewRequests": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": []
          },
          "reviews": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": [
              {
                "id": "r1",
                "state": "APPROVED",
                "body": "ok",
                "submittedAt": "2026-01-01T00:00:00Z",
                "author": {
                  "login": "reviewer-one",
                  "__typename": "User"
                },
                "commit": {
                  "oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
                }
              }
            ]
          },
          "comments": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": []
          },
          "reviewThreads": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": [
              {
                "isResolved": true
              }
            ]
          },
          "commits": {
            "nodes": [
              {
                "commit": {
                  "oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                  "statusCheckRollup": {
                    "contexts": {
                      "pageInfo": {
                        "hasNextPage": false
                      },
                      "nodes": [
                        {
                          "__typename": "CheckRun",
                          "name": "ci",
                          "status": "COMPLETED",
                          "startedAt": "2026-01-01T00:00:00Z",
                          "conclusion": "SUCCESS"
                        }
                      ]
                    }
                  }
                }
              }
            ]
          }
        }
      }
    }
  }
}
```

```sh exit=2 before=0 class=github-answer
bun skills/axstack/scripts/forge-collect.js collect --repo new-owner/app --pr 9 --json
```

```text
returned pull request mismatch: number
```

```json proto-once.json
{"pullRequest": {"data": {"repository": {"nameWithOwner": "new-owner/app", "pullRequest": {"__proto__": {}, "number": 7, "url": "https://github.com/new-owner/app/pull/7", "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "baseRefName": "main", "body": "Synthetic change.", "state": "OPEN", "isDraft": false, "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN", "reviewDecision": "APPROVED", "isMergeQueueEnabled": false, "autoMergeRequest": null, "mergeQueueEntry": null, "reviewRequests": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviews": {"pageInfo": {"hasNextPage": false}, "nodes": [{"id": "r1", "state": "APPROVED", "body": "ok", "submittedAt": "2026-01-01T00:00:00Z", "author": {"login": "reviewer-one", "__typename": "User"}, "commit": {"oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}]}, "comments": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviewThreads": {"pageInfo": {"hasNextPage": false}, "nodes": [{"isResolved": true}]}, "commits": {"nodes": [{"commit": {"oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "statusCheckRollup": {"contexts": {"pageInfo": {"hasNextPage": false}, "nodes": [{"__typename": "CheckRun", "name": "ci", "status": "COMPLETED", "conclusion": "SUCCESS"}]}}}}]}}}}}, "recheck": {"data": {"repository": {"nameWithOwner": "new-owner/app", "pullRequest": {"number": 7, "url": "https://github.com/new-owner/app/pull/7", "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "baseRefName": "main", "body": "Synthetic change.", "state": "OPEN", "isDraft": false, "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN", "reviewDecision": "APPROVED", "isMergeQueueEnabled": false, "autoMergeRequest": null, "mergeQueueEntry": null, "reviewRequests": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviews": {"pageInfo": {"hasNextPage": false}, "nodes": [{"id": "r1", "state": "APPROVED", "body": "ok", "submittedAt": "2026-01-01T00:00:00Z", "author": {"login": "reviewer-one", "__typename": "User"}, "commit": {"oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}]}, "comments": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviewThreads": {"pageInfo": {"hasNextPage": false}, "nodes": [{"isResolved": true}]}, "commits": {"nodes": [{"commit": {"oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "statusCheckRollup": {"contexts": {"pageInfo": {"hasNextPage": false}, "nodes": [{"__typename": "CheckRun", "name": "ci", "status": "COMPLETED", "conclusion": "SUCCESS"}]}}}}]}}}}}}
```

```sh exit=2 before=0 class=saved-read
bun skills/axstack/scripts/forge-collect.js collect --input proto-once.json --json
```

```text
pull request changed during collection: __proto__
```

````markdown state/runs/20261211-wait/progress.md
# Run

Run: x
Driver: thr-1 (sole writer)
Status: Active

## Wait

```json
{
  "schemaVersion": 2,
  "recordType": "waiting-turn",
  "runId": "run-B",
  "recordedAt": "2026-12-11T10:00:00Z",
  "conditionId": "cond-1",
  "waitKind": "own-pr-ci-review",
  "diagnosis": "none",
  "pause": false,
  "dependency": {
    "kind": "check",
    "id": "https://github.com/o/r/pull/1",
    "evidence": [
      "https://github.com/o/r/pull/1"
    ]
  },
  "owner": {
    "host": "io",
    "environmentId": "env-1",
    "threadId": "thr-1",
    "threadLink": "t3-thread://thr-1"
  },
  "lastMeaningfulProgress": {
    "at": "2026-12-11T09:00:00Z",
    "evidence": "commit-abc"
  },
  "authority": {
    "scope": "PR-A",
    "evidence": "issue-864"
  },
  "nextAction": {
    "action": "Revalidate checks",
    "mode": "read-only",
    "evidence": "issue-864"
  },
  "wake": {
    "mechanism": "native-event",
    "id": "https://github.com/o/r/pull/1",
    "scope": "PR watch"
  },
  "nextEligibleCheck": null,
  "lifetime": {
    "scope": "run",
    "expiresAt": "2026-12-12T10:00:00Z"
  },
  "cleanupOwner": {
    "host": "io",
    "environmentId": "env-1",
    "threadId": "thr-1",
    "threadLink": "t3-thread://thr-1"
  },
  "notes": [
    [
      [
        [
          [
            [
              [
                [
                  [
                    [
                      [
                        [
                          [
                            [
                              [
                                [
                                  [
                                    "x"
                                  ]
                                ]
                              ]
                            ]
                          ]
                        ]
                      ]
                    ]
                  ]
                ]
              ]
            ]
          ]
        ]
      ]
    ]
  ]
}
```
````

```sh exit=2 before=0 class=wait-record
bun skills/axstack/scripts/wait-record.js read --thread thr-1 --run run-B --state-dir $STATE --host-for-test io
```

```text
nesting depth
```

Read the request GitHub answers, save the reads again from `gh`, and write
Wait records with `wait-record.js build`, so that each input keeps its shape.

```json reads.json
{
  "pullRequest": {
    "data": {
      "repository": {
        "nameWithOwner": "new-owner/app",
        "pullRequest": {
          "number": 7,
          "url": "https://github.com/new-owner/app/pull/7",
          "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          "baseRefName": "main",
          "body": "Synthetic change.",
          "state": "OPEN",
          "isDraft": false,
          "mergeable": "MERGEABLE",
          "mergeStateStatus": "CLEAN",
          "reviewDecision": "APPROVED",
          "isMergeQueueEnabled": false,
          "autoMergeRequest": null,
          "mergeQueueEntry": null,
          "reviewRequests": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": []
          },
          "reviews": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": [
              {
                "id": "r1",
                "state": "APPROVED",
                "body": "ok",
                "submittedAt": "2026-01-01T00:00:00Z",
                "author": {
                  "login": "reviewer-one",
                  "__typename": "User"
                },
                "commit": {
                  "oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
                }
              }
            ]
          },
          "comments": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": []
          },
          "reviewThreads": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": [
              {
                "isResolved": true
              }
            ]
          },
          "commits": {
            "nodes": [
              {
                "commit": {
                  "oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                  "statusCheckRollup": {
                    "contexts": {
                      "pageInfo": {
                        "hasNextPage": false
                      },
                      "nodes": [
                        {
                          "__typename": "CheckRun",
                          "name": "ci",
                          "status": "COMPLETED",
                          "startedAt": "2026-01-01T00:00:00Z",
                          "conclusion": "SUCCESS"
                        }
                      ]
                    }
                  }
                }
              }
            ]
          }
        }
      }
    }
  },
  "recheck": {
    "data": {
      "repository": {
        "nameWithOwner": "new-owner/app",
        "pullRequest": {
          "number": 7,
          "url": "https://github.com/new-owner/app/pull/7",
          "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          "baseRefName": "main",
          "body": "Synthetic change.",
          "state": "OPEN",
          "isDraft": false,
          "mergeable": "MERGEABLE",
          "mergeStateStatus": "CLEAN",
          "reviewDecision": "APPROVED",
          "isMergeQueueEnabled": false,
          "autoMergeRequest": null,
          "mergeQueueEntry": null,
          "reviewRequests": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": []
          },
          "reviews": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": [
              {
                "id": "r1",
                "state": "APPROVED",
                "body": "ok",
                "submittedAt": "2026-01-01T00:00:00Z",
                "author": {
                  "login": "reviewer-one",
                  "__typename": "User"
                },
                "commit": {
                  "oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
                }
              }
            ]
          },
          "comments": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": []
          },
          "reviewThreads": {
            "pageInfo": {
              "hasNextPage": false
            },
            "nodes": [
              {
                "isResolved": true
              }
            ]
          },
          "commits": {
            "nodes": [
              {
                "commit": {
                  "oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                  "statusCheckRollup": {
                    "contexts": {
                      "pageInfo": {
                        "hasNextPage": false
                      },
                      "nodes": [
                        {
                          "__typename": "CheckRun",
                          "name": "ci",
                          "status": "COMPLETED",
                          "startedAt": "2026-01-01T00:00:00Z",
                          "conclusion": "SUCCESS"
                        }
                      ]
                    }
                  }
                }
              }
            ]
          }
        }
      }
    }
  }
}
```

````markdown state/runs/20261211-wait/progress.md
# Run

Run: x
Driver: thr-1 (sole writer)
Status: Active

## Wait

```json
{
  "schemaVersion": 2,
  "recordType": "waiting-turn",
  "runId": "run-B",
  "recordedAt": "2026-12-11T10:00:00Z",
  "conditionId": "cond-1",
  "waitKind": "own-pr-ci-review",
  "diagnosis": "none",
  "pause": false,
  "dependency": {
    "kind": "check",
    "id": "https://github.com/o/r/pull/1",
    "evidence": [
      "https://github.com/o/r/pull/1"
    ]
  },
  "owner": {
    "host": "io",
    "environmentId": "env-1",
    "threadId": "thr-1",
    "threadLink": "t3-thread://thr-1"
  },
  "lastMeaningfulProgress": {
    "at": "2026-12-11T09:00:00Z",
    "evidence": "commit-abc"
  },
  "authority": {
    "scope": "PR-A",
    "evidence": "issue-864"
  },
  "nextAction": {
    "action": "Revalidate checks",
    "mode": "read-only",
    "evidence": "issue-864"
  },
  "wake": {
    "mechanism": "native-event",
    "id": "https://github.com/o/r/pull/1",
    "scope": "PR watch"
  },
  "nextEligibleCheck": null,
  "lifetime": {
    "scope": "run",
    "expiresAt": "2026-12-12T10:00:00Z"
  },
  "cleanupOwner": {
    "host": "io",
    "environmentId": "env-1",
    "threadId": "thr-1",
    "threadLink": "t3-thread://thr-1"
  }
}
```
````

```sh exit=0
bun skills/axstack/scripts/forge-collect.js collect --repo new-owner/app --pr 7 --json
bun skills/axstack/scripts/forge-collect.js collect --input reads.json --json
bun skills/axstack/scripts/wait-record.js read --thread thr-1 --run run-B --state-dir $STATE --host-for-test io
```

## New commands

These are new in 7.0.0, so no 6.0.0 input changes:
- `wait-record.js build` prints a Wait v2 record from typed facts.
- `handoff-check.js` checks a child's handoff against its Wait record. It reads
  the forge only through the record's typed `dependency.pr`, rejects the older
  `forge` input with exit 1, and reports a `dependency.id` outside its five
  allowed forms as unknown.
- `ready-idle.js`, `handoff-check-consent.js`, `axstack host check`, the shared
  `lib/strict-input.js` and the `wait-v2.md` reference.
