# Ollama Queue — How It Works

We have one Ollama server shared by all tenants and all district officers. It can only analyse
about 2 posts at a time. Everything else has to wait in line.

Earlier that line was simple "first come, first served". This document explains what we changed
and why.

---

## The problem

Think of Ollama as one chef, and every post to analyse as an order ticket.

With a single line, if Hyderabad suddenly gets 500 posts, all 500 tickets go on the rail first.
Medak's 3 posts arrive a second later and sit behind all of them. Same for a completely different
state tenant. Everyone waits for the busiest one to finish.

Three specific problems:

1. **One busy district blocked everyone else** — including other states.
2. **A failing post froze the chef** — if a post failed, it kept its place at the station while it
   waited to retry, so nobody else got served during that time.
3. **Urgent work waited its turn** — an officer clicking "Investigate" and watching a loading
   spinner sat behind hundreds of routine background posts.

---

## What we changed

Instead of one queue, each district gets its own small queue, and we take turns between them.

**Before**

```VB.NET
HYD HYD HYD HYD HYD ... (500 of them) ... MEDAK MEDAK MEDAK
```

**After**

```VB.NET
HYD MEDAK VJA HYD MEDAK VJA HYD MEDAK VJA HYD VJA HYD ...
```

Hyderabad's 500 posts still take the same total time to finish. They just stop blocking everyone
else. Medak's 3 posts now finish in seconds instead of minutes.

Four changes in total:

### 1. Take turns between districts

Every tenant + district gets its own queue. We serve one item from each in rotation, so no district
can starve another — even within the same state.

### 2. Urgent work goes first

Three levels of priority:

- **Live** — an officer clicked something and is waiting on screen
- **Routine** — normal background monitoring (the default)
- **Bulk** — retry sweeps and catch-up work

Live always goes ahead of routine, and routine ahead of bulk. Within the same level, districts
still take turns.

### 3. Failed posts step aside

If a post fails, it now releases its place immediately and rejoins the queue for its next attempt,
instead of standing there holding the spot while it waits. One bad post no longer freezes the
queue for everyone.

### 4. A limit on how much can wait

If a huge burst comes in, the queue stops accepting beyond a limit instead of growing forever and
eating memory. Nothing is lost — those posts just get picked up by the retry sweep that already
runs every 5 minutes.

---

## Keeping the model loaded

A post takes about **2 seconds** if the model is already loaded in the GPU, but about **15 seconds**
if it isn't. That's the difference between fast and "why is this timing out".

The model can get pushed out of the GPU when something else loads a different model. So we added a
small background check: every couple of minutes it checks whether our model is still loaded, and if
it isn't (and nothing is currently running), it quietly loads it back. That way the slow reload
happens in an idle moment instead of while an officer is waiting.

---

## Where it lives

| File                                          | What it does                                         |
| --------------------------------------------- | ---------------------------------------------------- |
| `pipeline/ollamaQueue.js`                   | The queue itself — turns, priority, limit           |
| `pipeline/ollamaWarmKeeper.js`              | Keeps the model loaded in the GPU                    |
| `pipeline/ollamaSemaphore.js`               | Old file, now just points to the new queue           |
| `llmService.js`                             | Main analysis path                                   |
| `investigationAnalysisService.js`           | On-demand investigation (runs as "live")             |
| `analysisService.js`, `monitorService.js` | Pass the priority through; retry sweep marked "bulk" |

## Settings

| Setting                    | Default  | What it does                                  |
| -------------------------- | -------- | --------------------------------------------- |
| `OLLAMA_MAX_CONCURRENCY` | 2        | How many posts can be analysed at once        |
| `OLLAMA_QUEUE_MAX`       | 4000     | How many can wait in the queue                |
| `OLLAMA_MODEL`           | —       | Which model to use (must exist on the server) |
| `OLLAMA_KEEP_ALIVE`      | `-1`   | `-1` keeps the model loaded permanently     |
| `OLLAMA_WARM_KEEPER`     | `true` | Turns the model-loaded check on or off        |

---

## Worth knowing

The queue works within one running backend. If another application points at the same Ollama
server, that server is handling both at once — so the limits add up. For the same reason, anything
sharing the GPU should use the same model, otherwise they keep pushing each other out and both end
up slow.
