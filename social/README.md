# Ryu social agent (Threads)

A scheduled Claude Code session acts as the Ryu Productions social media manager. Each run it reads the playbook, checks how recent posts performed, writes one new post and publishes it to Threads.

| File | Purpose |
|---|---|
| `PLAYBOOK.md` | Brand voice, content pillars, format rules, cadence. Edit it to steer the agent. |
| `library.json` | The films the agent can post, with their video and cover URLs on ryuproductions.co. Add new work here. |
| `AGENT.md` | The step-by-step instructions each scheduled run follows. |
| `threads.py` | A small Threads API client (standard library only): `me`, `recent`, `stats`, `account`, `post`. |

## One-time setup
1. Switch the Threads account for Ryu to a **professional account** (Threads app → Settings → Account).
2. At developers.facebook.com, create an app with the **Access the Threads API** use case. Add the permissions `threads_basic`, `threads_content_publish` and `threads_manage_insights`.
3. Under the app's Roles, add the Ryu Threads account as a **Threads Tester**, then accept the invite in the Threads app (Settings → Account → Website permissions → Invites).
4. Generate a user access token for that account (the use case's Settings page has a token generator), then exchange it for a **long-lived token** (valid 60 days).
5. Save the token as this environment's network secret for host `graph.threads.net` (the agent asks for it with a secure form, so it never goes in chat or the repo).
6. Refresh the token before it expires (around day 50), then save the new one the same way.

## Try it by hand
```bash
python3 social/threads.py me
python3 social/threads.py post --dry-run --text "Hell Gate. Ep. 04." --video https://ryuproductions.co/assets/film-hell-gate.mp4 --topic "AI Film"
```

Note: GitHub Pages serves this repository, so these files are also readable at ryuproductions.co/social/. They hold nothing secret.
