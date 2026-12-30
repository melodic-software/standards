# GitHub API rate limits

Every command, script, agent session and app that uses a person's sign-in draws on that person's hourly limits. When a limit is used up, that person's own work on GitHub stops too. GitHub publishes the current figures for the [REST API](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) and the [GraphQL API](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api).

## Spend less

- **Know which limit a command uses.** REST, GraphQL and search have separate limits. Most `gh pr` and `gh issue` commands use GraphQL; `gh run`, `gh workflow`, `gh release` and `gh api <path>` use REST. To check a command, run it with `GH_DEBUG=api` and read the `X-Ratelimit-Resource` header.
- **Read files from a clone.** `git fetch origin` and `git show origin/HEAD:<path>` make no API request. Read files through the API only when there is no clone.
- **Make repeated REST reads conditional.** Send the saved `etag` in `If-None-Match`: an unchanged answer [does not count](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api#use-conditional-requests) against the primary limit. `gh api --cache` makes no conditional request; it repeats a stored answer until that expires.
- **Know whose limit a call uses.** It follows from the token, not from the tool. A person's own token uses that person's limit, and so does a token with which a GitHub App acts for a person. An [installation token](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#primary-rate-limit-for-github-app-installations) of a GitHub App has its own limit, and so has [`GITHUB_TOKEN`](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#primary-rate-limit-for-github_token-in-github-actions) in a workflow. Give unattended automation one of these two.

## Wait for events

- **Do not poll with `gh`.** Write no loop around it, and do not use `gh run watch` or `gh pr checks --watch`. Wait for a pull request or a workflow run with [`github-wait`](https://github.com/melodic-software/tools/blob/main/servers/github-wait/README.md), in the background when it can take long.
- **Without that tool,** wait for a pull request with `gh event listen`, where GitHub has enabled [Event Streams](https://docs.github.com/en/integrations/how-tos/using-github-event-streams) (a preview) for the account. Read the pull request once after `Listening for events.` appears, because earlier changes are not reported.
- **Delete subscriptions that are no longer needed.** They outlive `gh event listen`, and at `Subscription limit exceeded` no new one can be made. Use `gh event subscription list` and `gh event subscription delete <id>`.
- **When nothing sends an event,** poll on a fixed schedule with conditional requests, and no faster than the `x-poll-interval` header allows.
- **Read the log of a finished job while its run continues** from a file: `gh api --allow-escape-sequences repos/<owner>/<repo>/actions/jobs/<job_id>/logs > job.log`, then `cat -v job.log`. Never print the raw log to a terminal: others can write text into it, and its escape sequences can change what the terminal shows. Without the flag, `gh` refuses such a log even when it writes to a file. `gh run view --log-failed` refuses until the whole run is complete.

## Write one at a time

- **Send writes one after another, at least one second apart** ([GitHub's advice](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api#pause-between-mutative-requests)). Creating content, such as comments and pull requests, has lower limits of its own, and what the person does on the website counts too.

## At a rate-limit error

A limit stops the limited calls, not the task.

1. Stop those calls and report the limit. Do not retry early or test whether it is over: GitHub may ban an integration that keeps sending requests. GraphQL can report a limit with status `200` and an error message.
2. Wait as long as the response headers say: `retry-after` seconds if it is present, else until `x-ratelimit-reset` if `x-ratelimit-remaining` is `0`, else at least one minute. If a secondary limit stops the next call too, double the wait each time, and give up after a few tries.
3. Meanwhile, continue with other work. After a primary limit, the other API still has its own, and local git needs none. A secondary limit can cover both APIs, so choose work that needs no GitHub request.
4. When only GitHub work is left, save the state, schedule a wake-up for the end of the wait, and continue then.

Rely on the response headers. `gh api rate_limit` does not show secondary limits and can count against them.
