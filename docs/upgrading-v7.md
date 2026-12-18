# Upgrading to Axstack 7.0.0

Axstack 7.0.0 is a major release because the forge reader, the Wait record
readers and the workflow probe check their input more strictly. Inputs that
passed on 6.0.0 can now hold or fail. No command or flag was removed, and the
[v6 upgrade guide](upgrading-v6.md) still applies. Every other change since
6.0.0 adds a command, mode or reference, or accepts input that 6.0.0 rejected.

| Check | 6.0.0 input on 7.0.0 | Fix |
|---|---|---|
| `forge-collect.js` live read of a renamed repository | exit 2 | Update the configured `--repo` to the current `owner/name` |
| `forge-collect.js` live read on a GitHub Enterprise host | exit 2 | Save both reads and run `collect --input` |
| `forge-collect.js` read returning another number or no identity | exit 2 | Read the pull request GitHub returns for the request |
| `forge-collect.js` read with invalid UTF-8 from `gh` | exit 2 | Fix the `gh` output, which GitHub never sends this way |
| `forge-collect.js` owner, name or number outside GitHub's grammar | exit 1 | Pass a real `owner/name` and a number of at most 15 digits |
| `forge-collect.js --input` with a malformed or changed page | exit 2 | Save the reads again from `gh` |
| Wait record readers on a record over 16 levels or 16,384 values | exit 2, or 1 for `hold-check.js` | Drop the unknown nested key, or write the record with `build` |
| Wait record readers on a `dependency.pr` that is not a valid typed pull request | exit 2 | Give `pr` as `{repo, number}` matching `id`, or drop it |
| `axstack host` with other flags and `--help` | exit 1 | Run `axstack host --help` alone |
| Workflow opt-in probe when the wall clock steps back | exit 1 | Rerun the opt-in |
| `axstack harness` on a malformed `config.toml` header under Bun 1.3.14 | exit 2 | Fix the header, which TOML 1.0 already rejects |
| npm `axstack` bin under an `env` without `-S` | exit 1 | Use GNU coreutils 8.30 or later, or run `bun bin/axstack.js` |

Each stricter check runs before the step that decided the 6.0.0 result, so
that its exit replaces the old one. A live `forge-collect.js` read now fails
when the returned repository, URL or number differs from the request, because
a redirected or hostile answer must not pass as the requested pull request.
Owner and name compare with an ASCII-only case fold.

Each section shows a 6.0.0 input, what 7.0.0 reports, and the fix.
`tests/workflows/upgrading-v7.test.js` writes every file on this page and runs
every command against the real helpers. A test-owned `gh` answers each read
from `github.json` by `owner/name#number`, so that nothing reaches GitHub.
`$STATE` stands for a private state directory holding the `state/` files and
`$HOSTNAME` for this host's short name. Inputs that cannot sit on this page
run as probes in that test, and each section names them.

## Renamed repositories

GitHub answers a read of a renamed or transferred repository under its new
name. 6.0.0 accepted that answer, while 7.0.0 fails both reads because the
returned repository is not the one requested.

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

```sh exit=2 before=0 check=forge-renamed
bun skills/axstack/scripts/forge-collect.js collect --repo old-owner/app --pr 7 --json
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

```sh exit=2 before=0 check=forge-host
bun skills/axstack/scripts/forge-collect.js collect --repo corp/app --pr 7 --json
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

## Returned pull request identity

7.0.0 also fails a read whose returned number differs from `--pr`, or whose
answer lacks `nameWithOwner` or the pull request `url`. GitHub returns both
for every read that selects them, so only a proxy, cache or fake answers
otherwise.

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
  "noid-owner/app#7": {
    "data": {
      "repository": {
        "pullRequest": {
          "number": 7,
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

```sh exit=2 before=0 check=forge-identity
bun skills/axstack/scripts/forge-collect.js collect --repo new-owner/app --pr 9 --json
bun skills/axstack/scripts/forge-collect.js collect --repo noid-owner/app --pr 7 --json
```

```text
returned pull request mismatch
```

Read the pull request GitHub returns for the request.

```sh exit=0
bun skills/axstack/scripts/forge-collect.js collect --repo new-owner/app --pr 7 --json
```

## Invalid UTF-8 from gh

7.0.0 reads `gh` output as strict UTF-8 without a byte order mark. A read
whose bytes are not valid UTF-8 fails as unavailable, where 6.0.0 decoded it
with replacement characters.

```json github.json
{
  "utf8-owner/app#7": {
    "rawBase64": "eyJkYXRhIjogeyJyZXBvc2l0b3J5IjogeyJuYW1lV2l0aE93bmVyIjogIm5ldy1vd25lci9hcHAiLCAicHVsbFJlcXVlc3QiOiB7Im51bWJlciI6IDcsICJ1cmwiOiAiaHR0cHM6Ly9naXRodWIuY29tL25ldy1vd25lci9hcHAvcHVsbC83IiwgImhlYWRSZWZPaWQiOiAiYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYSIsICJiYXNlUmVmT2lkIjogImJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmIiLCAiYmFzZVJlZk5hbWUiOiAibWFpbiIsICJib2R5IjogIlN5bnRoZXRpYyD/IGNoYW5nZS4iLCAic3RhdGUiOiAiT1BFTiIsICJpc0RyYWZ0IjogZmFsc2UsICJtZXJnZWFibGUiOiAiTUVSR0VBQkxFIiwgIm1lcmdlU3RhdGVTdGF0dXMiOiAiQ0xFQU4iLCAicmV2aWV3RGVjaXNpb24iOiAiQVBQUk9WRUQiLCAiaXNNZXJnZVF1ZXVlRW5hYmxlZCI6IGZhbHNlLCAiYXV0b01lcmdlUmVxdWVzdCI6IG51bGwsICJtZXJnZVF1ZXVlRW50cnkiOiBudWxsLCAicmV2aWV3UmVxdWVzdHMiOiB7InBhZ2VJbmZvIjogeyJoYXNOZXh0UGFnZSI6IGZhbHNlfSwgIm5vZGVzIjogW119LCAicmV2aWV3cyI6IHsicGFnZUluZm8iOiB7Imhhc05leHRQYWdlIjogZmFsc2V9LCAibm9kZXMiOiBbeyJpZCI6ICJyMSIsICJzdGF0ZSI6ICJBUFBST1ZFRCIsICJib2R5IjogIm9rIiwgInN1Ym1pdHRlZEF0IjogIjIwMjYtMDEtMDFUMDA6MDA6MDBaIiwgImF1dGhvciI6IHsibG9naW4iOiAicmV2aWV3ZXItb25lIiwgIl9fdHlwZW5hbWUiOiAiVXNlciJ9LCAiY29tbWl0IjogeyJvaWQiOiAiYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYSJ9fV19LCAiY29tbWVudHMiOiB7InBhZ2VJbmZvIjogeyJoYXNOZXh0UGFnZSI6IGZhbHNlfSwgIm5vZGVzIjogW119LCAicmV2aWV3VGhyZWFkcyI6IHsicGFnZUluZm8iOiB7Imhhc05leHRQYWdlIjogZmFsc2V9LCAibm9kZXMiOiBbeyJpc1Jlc29sdmVkIjogdHJ1ZX1dfSwgImNvbW1pdHMiOiB7Im5vZGVzIjogW3siY29tbWl0IjogeyJvaWQiOiAiYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYSIsICJzdGF0dXNDaGVja1JvbGx1cCI6IHsiY29udGV4dHMiOiB7InBhZ2VJbmZvIjogeyJoYXNOZXh0UGFnZSI6IGZhbHNlfSwgIm5vZGVzIjogW3siX190eXBlbmFtZSI6ICJDaGVja1J1biIsICJuYW1lIjogImNpIiwgInN0YXR1cyI6ICJDT01QTEVURUQiLCAiY29uY2x1c2lvbiI6ICJTVUNDRVNTIn1dfX19fV19fX19fQ=="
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

```sh exit=2 before=0 check=forge-utf8
bun skills/axstack/scripts/forge-collect.js collect --repo utf8-owner/app --pr 7 --json
```

```text
gh output is not valid UTF-8
```

```sh exit=0
bun skills/axstack/scripts/forge-collect.js collect --repo new-owner/app --pr 7 --json
```

## Requests outside GitHub names

7.0.0 checks `--repo` against GitHub's owner and name rules, and `--pr` for 1
to 15 digits, before any `gh` call. `my_org` has an underscore, which GitHub
owner names cannot contain. 6.0.0 sent such a request to `gh` and exited 2
when GitHub could not find it, or 0 when something answered.

```json github.json
{
  "my_org/app#7": {
    "data": {
      "repository": {
        "nameWithOwner": "my_org/app",
        "pullRequest": {
          "number": 7,
          "url": "https://github.com/my_org/app/pull/7",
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
  "new-owner/app#1234567890123456": {
    "data": {
      "repository": {
        "nameWithOwner": "new-owner/app",
        "pullRequest": {
          "number": 1234567890123456,
          "url": "https://github.com/new-owner/app/pull/1234567890123456",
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

```sh exit=1 before=0 check=forge-owner
bun skills/axstack/scripts/forge-collect.js collect --repo my_org/app --pr 7 --json
```

```text
expected --repo OWNER/NAME and --pr N
```

```sh exit=1 before=2 check=forge-owner
bun skills/axstack/scripts/forge-collect.js collect --repo my_org/other --pr 7 --json
```

```text
expected --repo OWNER/NAME and --pr N
```

```sh exit=1 before=0 check=forge-number
bun skills/axstack/scripts/forge-collect.js collect --repo new-owner/app --pr 1234567890123456 --json
```

```text
expected --repo OWNER/NAME and --pr N
```

```sh exit=1 before=2 check=forge-number
bun skills/axstack/scripts/forge-collect.js collect --repo new-owner/app --pr 9999999999999999 --json
```

```text
expected --repo OWNER/NAME and --pr N
```

```sh exit=0
bun skills/axstack/scripts/forge-collect.js collect --repo new-owner/app --pr 7 --json
```

## Malformed saved reads

A saved read whose `commits.nodes` is an object or a number, or whose failure
marker (`httpStatus` or `unavailable`) is an object, crashed 6.0.0 with exit 1.
7.0.0 holds with exit 2. A `commits.nodes` of `null` or a string already held
with exit 2 and still does.

```json nodes-object.json
{"pullRequest": {"data": {"repository": {"nameWithOwner": "new-owner/app", "pullRequest": {"number": 7, "url": "https://github.com/new-owner/app/pull/7", "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "baseRefName": "main", "body": "Synthetic change.", "state": "OPEN", "isDraft": false, "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN", "reviewDecision": "APPROVED", "isMergeQueueEnabled": false, "autoMergeRequest": null, "mergeQueueEntry": null, "reviewRequests": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviews": {"pageInfo": {"hasNextPage": false}, "nodes": [{"id": "r1", "state": "APPROVED", "body": "ok", "submittedAt": "2026-01-01T00:00:00Z", "author": {"login": "reviewer-one", "__typename": "User"}, "commit": {"oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}]}, "comments": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviewThreads": {"pageInfo": {"hasNextPage": false}, "nodes": [{"isResolved": true}]}, "commits": {"nodes": {"x": 1}}}}}}, "recheck": {"data": {"repository": {"nameWithOwner": "new-owner/app", "pullRequest": {"number": 7, "url": "https://github.com/new-owner/app/pull/7", "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "baseRefName": "main", "body": "Synthetic change.", "state": "OPEN", "isDraft": false, "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN", "reviewDecision": "APPROVED", "isMergeQueueEnabled": false, "autoMergeRequest": null, "mergeQueueEntry": null, "reviewRequests": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviews": {"pageInfo": {"hasNextPage": false}, "nodes": [{"id": "r1", "state": "APPROVED", "body": "ok", "submittedAt": "2026-01-01T00:00:00Z", "author": {"login": "reviewer-one", "__typename": "User"}, "commit": {"oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}]}, "comments": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviewThreads": {"pageInfo": {"hasNextPage": false}, "nodes": [{"isResolved": true}]}, "commits": {"nodes": {"x": 1}}}}}}}
```

```json nodes-number.json
{"pullRequest": {"data": {"repository": {"nameWithOwner": "new-owner/app", "pullRequest": {"number": 7, "url": "https://github.com/new-owner/app/pull/7", "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "baseRefName": "main", "body": "Synthetic change.", "state": "OPEN", "isDraft": false, "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN", "reviewDecision": "APPROVED", "isMergeQueueEnabled": false, "autoMergeRequest": null, "mergeQueueEntry": null, "reviewRequests": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviews": {"pageInfo": {"hasNextPage": false}, "nodes": [{"id": "r1", "state": "APPROVED", "body": "ok", "submittedAt": "2026-01-01T00:00:00Z", "author": {"login": "reviewer-one", "__typename": "User"}, "commit": {"oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}]}, "comments": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviewThreads": {"pageInfo": {"hasNextPage": false}, "nodes": [{"isResolved": true}]}, "commits": {"nodes": 5}}}}}, "recheck": {"data": {"repository": {"nameWithOwner": "new-owner/app", "pullRequest": {"number": 7, "url": "https://github.com/new-owner/app/pull/7", "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "baseRefName": "main", "body": "Synthetic change.", "state": "OPEN", "isDraft": false, "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN", "reviewDecision": "APPROVED", "isMergeQueueEnabled": false, "autoMergeRequest": null, "mergeQueueEntry": null, "reviewRequests": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviews": {"pageInfo": {"hasNextPage": false}, "nodes": [{"id": "r1", "state": "APPROVED", "body": "ok", "submittedAt": "2026-01-01T00:00:00Z", "author": {"login": "reviewer-one", "__typename": "User"}, "commit": {"oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}]}, "comments": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviewThreads": {"pageInfo": {"hasNextPage": false}, "nodes": [{"isResolved": true}]}, "commits": {"nodes": 5}}}}}}
```

```sh exit=2 before=1 check=forge-nodes
bun skills/axstack/scripts/forge-collect.js collect --input nodes-object.json --json
bun skills/axstack/scripts/forge-collect.js collect --input nodes-number.json --json
```

```text
"malformed":["commits.nodes"]
```

```json marker-status.json
{"pullRequest": {"httpStatus": {"toString": 1}}, "recheck": {"data": {"repository": {"nameWithOwner": "new-owner/app", "pullRequest": {"number": 7, "url": "https://github.com/new-owner/app/pull/7", "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "baseRefName": "main", "body": "Synthetic change.", "state": "OPEN", "isDraft": false, "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN", "reviewDecision": "APPROVED", "isMergeQueueEnabled": false, "autoMergeRequest": null, "mergeQueueEntry": null, "reviewRequests": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviews": {"pageInfo": {"hasNextPage": false}, "nodes": [{"id": "r1", "state": "APPROVED", "body": "ok", "submittedAt": "2026-01-01T00:00:00Z", "author": {"login": "reviewer-one", "__typename": "User"}, "commit": {"oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}]}, "comments": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviewThreads": {"pageInfo": {"hasNextPage": false}, "nodes": [{"isResolved": true}]}, "commits": {"nodes": [{"commit": {"oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "statusCheckRollup": {"contexts": {"pageInfo": {"hasNextPage": false}, "nodes": [{"__typename": "CheckRun", "name": "ci", "status": "COMPLETED", "conclusion": "SUCCESS"}]}}}}]}}}}}}
```

```json marker-unavailable.json
{"pullRequest": {"unavailable": {"toString": 1}}, "recheck": {"data": {"repository": {"nameWithOwner": "new-owner/app", "pullRequest": {"number": 7, "url": "https://github.com/new-owner/app/pull/7", "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "baseRefName": "main", "body": "Synthetic change.", "state": "OPEN", "isDraft": false, "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN", "reviewDecision": "APPROVED", "isMergeQueueEnabled": false, "autoMergeRequest": null, "mergeQueueEntry": null, "reviewRequests": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviews": {"pageInfo": {"hasNextPage": false}, "nodes": [{"id": "r1", "state": "APPROVED", "body": "ok", "submittedAt": "2026-01-01T00:00:00Z", "author": {"login": "reviewer-one", "__typename": "User"}, "commit": {"oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}]}, "comments": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviewThreads": {"pageInfo": {"hasNextPage": false}, "nodes": [{"isResolved": true}]}, "commits": {"nodes": [{"commit": {"oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "statusCheckRollup": {"contexts": {"pageInfo": {"hasNextPage": false}, "nodes": [{"__typename": "CheckRun", "name": "ci", "status": "COMPLETED", "conclusion": "SUCCESS"}]}}}}]}}}}}}
```

```sh exit=2 before=1 check=forge-markers
bun skills/axstack/scripts/forge-collect.js collect --input marker-status.json --json
bun skills/axstack/scripts/forge-collect.js collect --input marker-unavailable.json --json
```

```text
malformed value
```

```json nodes-null.json
{"pullRequest": {"data": {"repository": {"nameWithOwner": "new-owner/app", "pullRequest": {"number": 7, "url": "https://github.com/new-owner/app/pull/7", "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "baseRefName": "main", "body": "Synthetic change.", "state": "OPEN", "isDraft": false, "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN", "reviewDecision": "APPROVED", "isMergeQueueEnabled": false, "autoMergeRequest": null, "mergeQueueEntry": null, "reviewRequests": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviews": {"pageInfo": {"hasNextPage": false}, "nodes": [{"id": "r1", "state": "APPROVED", "body": "ok", "submittedAt": "2026-01-01T00:00:00Z", "author": {"login": "reviewer-one", "__typename": "User"}, "commit": {"oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}]}, "comments": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviewThreads": {"pageInfo": {"hasNextPage": false}, "nodes": [{"isResolved": true}]}, "commits": {"nodes": null}}}}}, "recheck": {"data": {"repository": {"nameWithOwner": "new-owner/app", "pullRequest": {"number": 7, "url": "https://github.com/new-owner/app/pull/7", "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "baseRefName": "main", "body": "Synthetic change.", "state": "OPEN", "isDraft": false, "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN", "reviewDecision": "APPROVED", "isMergeQueueEnabled": false, "autoMergeRequest": null, "mergeQueueEntry": null, "reviewRequests": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviews": {"pageInfo": {"hasNextPage": false}, "nodes": [{"id": "r1", "state": "APPROVED", "body": "ok", "submittedAt": "2026-01-01T00:00:00Z", "author": {"login": "reviewer-one", "__typename": "User"}, "commit": {"oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}]}, "comments": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviewThreads": {"pageInfo": {"hasNextPage": false}, "nodes": [{"isResolved": true}]}, "commits": {"nodes": null}}}}}}
```

```json nodes-string.json
{"pullRequest": {"data": {"repository": {"nameWithOwner": "new-owner/app", "pullRequest": {"number": 7, "url": "https://github.com/new-owner/app/pull/7", "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "baseRefName": "main", "body": "Synthetic change.", "state": "OPEN", "isDraft": false, "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN", "reviewDecision": "APPROVED", "isMergeQueueEnabled": false, "autoMergeRequest": null, "mergeQueueEntry": null, "reviewRequests": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviews": {"pageInfo": {"hasNextPage": false}, "nodes": [{"id": "r1", "state": "APPROVED", "body": "ok", "submittedAt": "2026-01-01T00:00:00Z", "author": {"login": "reviewer-one", "__typename": "User"}, "commit": {"oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}]}, "comments": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviewThreads": {"pageInfo": {"hasNextPage": false}, "nodes": [{"isResolved": true}]}, "commits": {"nodes": "x"}}}}}, "recheck": {"data": {"repository": {"nameWithOwner": "new-owner/app", "pullRequest": {"number": 7, "url": "https://github.com/new-owner/app/pull/7", "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "baseRefName": "main", "body": "Synthetic change.", "state": "OPEN", "isDraft": false, "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN", "reviewDecision": "APPROVED", "isMergeQueueEnabled": false, "autoMergeRequest": null, "mergeQueueEntry": null, "reviewRequests": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviews": {"pageInfo": {"hasNextPage": false}, "nodes": [{"id": "r1", "state": "APPROVED", "body": "ok", "submittedAt": "2026-01-01T00:00:00Z", "author": {"login": "reviewer-one", "__typename": "User"}, "commit": {"oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}]}, "comments": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviewThreads": {"pageInfo": {"hasNextPage": false}, "nodes": [{"isResolved": true}]}, "commits": {"nodes": "x"}}}}}}
```

```sh exit=2 before=2
bun skills/axstack/scripts/forge-collect.js collect --input nodes-null.json --json
bun skills/axstack/scripts/forge-collect.js collect --input nodes-string.json --json
```

```text
"malformed":["commits.nodes"]
```

7.0.0 also compares the two reads by own keys, so a key that only one read
has, even `__proto__`, is a change during collection.

```json proto-once.json
{"pullRequest": {"data": {"repository": {"nameWithOwner": "new-owner/app", "pullRequest": {"__proto__": {}, "number": 7, "url": "https://github.com/new-owner/app/pull/7", "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "baseRefName": "main", "body": "Synthetic change.", "state": "OPEN", "isDraft": false, "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN", "reviewDecision": "APPROVED", "isMergeQueueEnabled": false, "autoMergeRequest": null, "mergeQueueEntry": null, "reviewRequests": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviews": {"pageInfo": {"hasNextPage": false}, "nodes": [{"id": "r1", "state": "APPROVED", "body": "ok", "submittedAt": "2026-01-01T00:00:00Z", "author": {"login": "reviewer-one", "__typename": "User"}, "commit": {"oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}]}, "comments": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviewThreads": {"pageInfo": {"hasNextPage": false}, "nodes": [{"isResolved": true}]}, "commits": {"nodes": [{"commit": {"oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "statusCheckRollup": {"contexts": {"pageInfo": {"hasNextPage": false}, "nodes": [{"__typename": "CheckRun", "name": "ci", "status": "COMPLETED", "conclusion": "SUCCESS"}]}}}}]}}}}}, "recheck": {"data": {"repository": {"nameWithOwner": "new-owner/app", "pullRequest": {"number": 7, "url": "https://github.com/new-owner/app/pull/7", "headRefOid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "baseRefOid": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "baseRefName": "main", "body": "Synthetic change.", "state": "OPEN", "isDraft": false, "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN", "reviewDecision": "APPROVED", "isMergeQueueEnabled": false, "autoMergeRequest": null, "mergeQueueEntry": null, "reviewRequests": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviews": {"pageInfo": {"hasNextPage": false}, "nodes": [{"id": "r1", "state": "APPROVED", "body": "ok", "submittedAt": "2026-01-01T00:00:00Z", "author": {"login": "reviewer-one", "__typename": "User"}, "commit": {"oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}]}, "comments": {"pageInfo": {"hasNextPage": false}, "nodes": []}, "reviewThreads": {"pageInfo": {"hasNextPage": false}, "nodes": [{"isResolved": true}]}, "commits": {"nodes": [{"commit": {"oid": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "statusCheckRollup": {"contexts": {"pageInfo": {"hasNextPage": false}, "nodes": [{"__typename": "CheckRun", "name": "ci", "status": "COMPLETED", "conclusion": "SUCCESS"}]}}}}]}}}}}}
```

```sh exit=2 before=0 check=forge-proto
bun skills/axstack/scripts/forge-collect.js collect --input proto-once.json --json
```

```text
pull request changed during collection: __proto__
```

Save the reads again from `gh`, so that each page keeps its shape.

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
bun skills/axstack/scripts/forge-collect.js collect --input reads.json --json
```

## Deeply nested wait records

7.0.0 reads a Wait record only up to 16 levels deep and 16,384 values, so that
no record makes a reader walk an unbounded value. Every reader shares this
check: `wait-record.js read`, `status-screen.js render` and `changed`,
`hold-check.js classify` and VOA readback. This record keeps an unknown `notes`
key 17 levels deep, which 6.0.0 ignored.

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

```sh exit=2 before=0 check=wait-depth
bun skills/axstack/scripts/wait-record.js read --thread thr-1 --run run-B --state-dir $STATE --host-for-test io
```

```text
nesting depth
```

```json status-deep.json
{
  "statusLine": "axstack-status/1 spec=s@1 state=done prs=https://github.com/o/r/pull/1@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:ok wait=https://github.com/o/r/pull/1 hold=- next=report back",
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
  },
  "work": "Release",
  "host": "io",
  "link": "t3-thread://thr-1"
}
```

```sh exit=2 before=0 check=status-depth
bun skills/axstack/scripts/status-screen.js render --input status-deep.json --now 2026-12-11T10:00:00Z
bun skills/axstack/scripts/status-screen.js changed --input status-deep.json --now 2026-12-11T10:00:00Z --previous -
```

```text
invalid: nesting depth
```

`hold-check.js` held that record with exit 2 for its unknown key, and now
rejects it as malformed input with exit 1.

```json hold-deep.json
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

```sh exit=1 before=2 check=hold-depth
bun skills/axstack/scripts/hold-check.js classify --input hold-deep.json --json
```

```text
record is not a valid Wait v2 record: nesting depth
```

`status-screen.js` has no 16 KiB cap, so its probes also cover size: a record
of 16,400 values passed 6.0.0 and now fails, and 30,000 nested arrays crashed
6.0.0 with exit 1 and now fail with exit 2.

Drop the unknown nested key. `wait-record.js build` writes only the record's
own keys, so a record it prints stays within both limits.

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

```json status.json
{
  "statusLine": "axstack-status/1 spec=s@1 state=done prs=https://github.com/o/r/pull/1@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:ok wait=https://github.com/o/r/pull/1 hold=- next=report back",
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
  "work": "Release",
  "host": "io",
  "link": "t3-thread://thr-1"
}
```

```json hold.json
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

```sh exit=0
bun skills/axstack/scripts/wait-record.js read --thread thr-1 --run run-B --state-dir $STATE --host-for-test io
bun skills/axstack/scripts/status-screen.js render --input status.json --now 2026-12-11T10:00:00Z
bun skills/axstack/scripts/status-screen.js changed --input status.json --now 2026-12-11T10:00:00Z --previous -
bun skills/axstack/scripts/hold-check.js classify --input hold.json --json
```

## Typed pull request dependencies

A Wait record's `dependency.pr` is now typed: when present and not `null`, it
must be `{repo, number}` naming the same pull request as a GitHub PR URL in
`dependency.id`. A `dependency` of kind `pr` needs it. 6.0.0 ignored the key,
so this record with `pr: null` passed and now fails.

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
    "kind": "pr",
    "id": "https://github.com/o/r/pull/1",
    "evidence": [
      "https://github.com/o/r/pull/1"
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

```sh exit=2 before=0 check=wait-pr
bun skills/axstack/scripts/wait-record.js read --thread thr-1 --run run-B --state-dir $STATE --host-for-test io
```

```text
invalid: dependency.pr
```

`hold-check.js` held any record carrying `dependency.pr` with exit 2 as an
unknown key. It now accepts a valid typed `pr`, and rejects an invalid one as
malformed input with exit 1.

```json hold-pr-good.json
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

```sh exit=0 before=2 check=hold-pr
bun skills/axstack/scripts/hold-check.js classify --input hold-pr-good.json --json
```

```json hold-pr-bad.json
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
        "number": 2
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

```sh exit=1 before=2 check=hold-pr
bun skills/axstack/scripts/hold-check.js classify --input hold-pr-bad.json --json
```

```text
record is not a valid Wait v2 record: dependency.pr
```

Give `pr` as `{repo, number}` matching `id`, as `wait-record.js build` writes
it, or drop the key.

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
}
```
````

```sh exit=0
bun skills/axstack/scripts/wait-record.js read --thread thr-1 --run run-B --state-dir $STATE --host-for-test io
```

## VOA readback of a nested record

VOA readback runs `wait-record.js read` for the owner's run and keeps the
record only when the read passes. A nested record now reads back unknown,
with no record.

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
    "host": "$HOSTNAME",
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
    "host": "$HOSTNAME",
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

```json voa.json
{
  "mode": "readback",
  "owner": {
    "host": "$HOSTNAME",
    "environmentId": "env-1",
    "threadId": "thr-1",
    "threadLink": "t3-thread://thr-1",
    "latestRunId": "run-B"
  },
  "deadlineAt": "2099-01-01T00:00:00Z",
  "local": true,
  "stateDir": "$STATE"
}
```

```sh exit=2 before=0 check=voa-depth
bun skills/voa/scripts/voa.js --mode readback --input voa.json
```

```text
"waitRecord": null
```

An untyped `dependency.pr` reads back unknown the same way.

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
    "kind": "pr",
    "id": "https://github.com/o/r/pull/1",
    "evidence": [
      "https://github.com/o/r/pull/1"
    ],
    "pr": null
  },
  "owner": {
    "host": "$HOSTNAME",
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
    "host": "$HOSTNAME",
    "environmentId": "env-1",
    "threadId": "thr-1",
    "threadLink": "t3-thread://thr-1"
  }
}
```
````

```sh exit=2 before=0 check=voa-pr
bun skills/voa/scripts/voa.js --mode readback --input voa.json
```

```text
"waitRecord": null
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
    "host": "$HOSTNAME",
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
    "host": "$HOSTNAME",
    "environmentId": "env-1",
    "threadId": "thr-1",
    "threadLink": "t3-thread://thr-1"
  }
}
```
````

```sh exit=0
bun skills/voa/scripts/voa.js --mode readback --input voa.json
```

## The host subcommand

`axstack host` was an unknown command on 6.0.0, whose setup parser printed the
general help whenever `--help` appeared, so `axstack host --yes --help`
exited 0. 7.0.0 routes `host` to its own parser, which takes `--help` alone or
`check`. `axstack host check --help` failed on 6.0.0 and now prints the check
help.

```sh exit=1 before=0 check=host-help
axstack host --yes --help
```

```text
host: expected check or --help
```

```sh exit=0 before=1 check=host-check-help
axstack host check --help
```

```sh exit=0
axstack host --help
```

## Workflow probe timing

`axstack workflow` opt-in starts a probe run and waits for it. 7.0.0 changes
two things, both covered by probes against a test-owned `t3`:
- When T3 loads the workflow file late, `start` answers "This server defines
  no workflows yet". 6.0.0 failed at once with exit 1, and 7.0.0 retries for up
  to 5 seconds and passes.
- The 15 second completion deadline now uses a monotonic clock. A wall clock
  step 20 seconds forward ended the 6.0.0 wait early with exit 1, and 7.0.0
  passes. A step 5 seconds back gave 6.0.0 extra time for a run that
  finished after 15.8 seconds, and 7.0.0 stops at 15 seconds with exit 1.

Rerun the opt-in when a slow run misses the deadline.

## Codex config headers on Bun 1.3.14

`axstack harness install` and `doctor` parse `~/.codex/config.toml` when the
Codex status line is managed. 7.0.0 checks every table header before parsing,
so that a header Bun 1.3.14 would misread holds instead. Under Bun 1.3.14,
headers such as `[a] x = 1`, `[a]]`, a header ending in a lone carriage return
or an unquoted non-ASCII key passed on 6.0.0 and now hold with exit 2. Later
Bun releases reject them on both versions. Each is invalid TOML 1.0, so Codex
already rejects such a file. A probe runs `harness doctor` on `[a] x = 1` and
on a valid control. Fix the header, for example `[profiles."équipe"]` for a
non-ASCII key.

## The npm bin entry

The npm `axstack` bin is now `bin/axstack-entry.js`, whose shebang is
`#!/usr/bin/env -S bun --config=/dev/null`, so that a `bunfig.toml` in the
working directory no longer preloads code into `axstack`. An `env` without `-S`
support, such as BusyBox or GNU coreutils before 8.30 (Alpine without
coreutils, Ubuntu 18.04, CentOS 7), rejects that line, so every npm-bin command
exits 1 before Bun starts. A probe runs both versions' shebang under such an
`env` and under GNU `env`. Install GNU coreutils 8.30 or later, or run
`bun <package>/bin/axstack.js` directly. A `bunfig.toml` preload in the working
directory no longer runs, which is also why a missing preload there no longer
fails the command.

## New commands

These are new in 7.0.0, so no 6.0.0 input changes:
- `wait-record.js build` prints a Wait v2 record from typed facts.
- `handoff-check.js` checks a child's handoff against its Wait record. It reads
  the forge only through the record's typed `dependency.pr`, rejects the older
  `forge` input with exit 1, and reports a `dependency.id` outside its five
  allowed forms as unknown.
- `ready-idle.js`, `handoff-check-consent.js`, `axstack host`, the shared
  `lib/strict-input.js` and the `wait-v2.md` reference.
