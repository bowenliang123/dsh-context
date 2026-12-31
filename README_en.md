![Social preview](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/social-preview.png)

# dsh-context

[简体中文](https://github.com/bowenliang123/dsh-context/blob/main/README.md) · [English](https://github.com/bowenliang123/dsh-context/blob/main/README_en.md) · [日本語](https://github.com/bowenliang123/dsh-context/blob/main/README_ja.md) · [Español](https://github.com/bowenliang123/dsh-context/blob/main/README_es.md) · [Français](https://github.com/bowenliang123/dsh-context/blob/main/README_fr.md) · [Deutsch](https://github.com/bowenliang123/dsh-context/blob/main/README_de.md) · [Русский](https://github.com/bowenliang123/dsh-context/blob/main/README_ru.md) · [Português](https://github.com/bowenliang123/dsh-context/blob/main/README_pt.md)

[![NPM Downloads](https://img.shields.io/npm/d18m/dsh-context?logo=npm&logoColor=red&label=npm%20downloads)](https://www.npmjs.com/package/dsh-context)
[![GitHub stars](https://img.shields.io/github/stars/bowenliang123/dsh-context?style=social)](https://github.com/bowenliang123/dsh-context)
[![dshfind](https://dshfind.com/api/badge/bowenliang123/dsh-context)](https://dshfind.com/en/plugins/bowenliang123/dsh-context?ref=badge)

**The best [DeepSeek Harness plugin](https://www.deepseek.com/harness/) for Agent's context insights and management.**

> **Officially recommended by DeepSeek Harness** — see the WeChat article [DeepSeek Harness: Growing Together with Our Plugin Community](https://mp.weixin.qq.com/s/xqyrRaiBpIcf0jeJzP7W0g) (in Chinese) and the [post on X](https://x.com/DeepSeekHarness/status/2119431663642153128).

> Recommended and starred by DeepSeek Harness staff [@tianyicui](https://github.com/tianyicui) and [@turtle1999](https://github.com/turtle1999) — see [this post on X](https://x.com/tianyi/status/2105256532657267119).

[`dsh-context`](https://www.npmjs.com/package/dsh-context) provides full context lifecycle management features.

- **Context Insights page** — the cross-session overview as a first-level sidebar panel (beside Plugins and Automation tasks): KPI band with a 7-day token/cost usage chart, activity heatmap, aggregate composition ring, and filterable session cards that jump straight into any session.
- **Context tab** — a UI context dashboard for DeepSeek Harness's context stats, composition, timeline, events, messages, and commands.
- **Fleet tab** — the agent family's own page: context growth and usage, plus the current agent, its parents, and every subagent as one live card each.
- **Context panel** — the same dashboard as a right-sidebar tab: pick **Context** on the sidebar's guide page and the panel opens beside the chat, agent network included.
- **`/context` command** — the slash command shows the context model for current context composition and recent context evolution.

▶️ **4-minute video walkthrough** — [watch on Bilibili](https://www.bilibili.com/video/BV1bn4K6TEEV/) (in Chinese).

[![dsh-context and DeepSeek Harness: context composition, evolution, and multi-agent teams](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/video-cover.jpg)](https://www.bilibili.com/video/BV1bn4K6TEEV/)

## ❤️ Sponsors

> [Want to appear here?](mailto:liang.bowen.123@qq.com)

<details open>
<summary>Click to collapse</summary>

Thanks to these sponsors for supporting dsh-context's ongoing development:

| Sponsor                                                                                                                                                                                                                                                                  | About                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [<img src="https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/sponsors/zilliz-cloud.png" alt="Zilliz Cloud" width="96" height="96">](https://dsh-context.dev/c/zilliz-cloud)                                                                                | **Zilliz Cloud**<br>Fully managed vector database from the creators of Milvus, for knowledge bases, semantic search, and agent memory. **[Try it free →](https://dsh-context.dev/c/zilliz-cloud)**                                                                                                                                                               |
| [<img src="https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/sponsors/fastai.png" alt="FastAI" width="96" height="96">](https://dsh-context.dev/c/fastai)                                                                                                  | **FastAI**<br>Enterprise LLM APIs through Alibaba Cloud and Tencent Cloud partner channels, with corporate payments and invoicing; a million free tokens and DeepSeek at 30% off on signup. **[Sign up →](https://dsh-context.dev/c/fastai)**                                                                                                                    |
| [<img src="https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/sponsors/modelgo.png" alt="ModelGo" width="96" height="96">](https://modelgo.ai/?utm_source=dsh-context&utm_medium=sponsorship&utm_content=readme&campaign_id=dsh-context&ad_group_id=readme) | **ModelGo**<br>Enterprise-grade AI model API with one key for Claude, GPT, Gemini, DeepSeek, and other popular models plus image, speech, and video; 40% off DeepSeek V4.1 Flash and up to $25 on first top-up. **[Sign up →](https://modelgo.ai/?utm_source=dsh-context&utm_medium=sponsorship&utm_content=readme&campaign_id=dsh-context&ad_group_id=readme)** |
| [<img src="https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/sponsors/modelflare.png" alt="Modelflare" width="96" height="96">](https://dsh-context.dev/c/modelflare)                                                                                      | **Modelflare**<br>All GPT models from 1.5% of official pricing ($20 top-up to unlock), Claude promo group at 0.1× ($50 top-up), and 200+ full-performance models with up to 65% off Chinese models; $0.25 signup bonus, 24h refunds, invoices available. **[Sign up →](https://dsh-context.dev/c/modelflare)**                                                   |
| [<img src="https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/sponsors/88api.png" alt="88API" width="96" height="96">](https://dsh-context.dev/c/88api)                                                                                                     | **88API**<br>One key for Claude, GPT, Gemini, and other leading models; pay-as-you-go with invoices available. **[Sign up →](https://dsh-context.dev/c/88api)**                                                                                                                                                                                                  |
| [<img src="https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/sponsors/subrouter.png" alt="SubRouter" width="96" height="96">](https://dsh-context.dev/c/subrouter)                                                                                         | **SubRouter**<br>One key for hundreds of models including Claude, GPT, Gemini, and DeepSeek, below official prices, with 1M tokens free on signup. **[Sign up →](https://dsh-context.dev/c/subrouter)**                                                                                                                                                          |
| [<img src="https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/sponsors/cheso.png" alt="Cheso AI" width="96" height="96">](https://dsh-context.dev/c/cheso)                                                                                                  | **Cheso AI**<br>Tencent's AI creative platform pairing agents with an interactive canvas for presentations, posters, 3D creations, and motion videos; 2,000+ free AI credits on signup. **[Sign up →](https://dsh-context.dev/c/cheso)**                                                                                                                         |

</details>

## Install / Update

### Install on DeepSeek Harness web or desktop

Fill `dsh-context` in the **Add plugin** wizard's search box, and click **Install**:

![Add_plugin_wizard](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/add-plugin-wizard.png)

### Install with `dsh` cli

Install [`dsh-context`](https://www.npmjs.com/package/dsh-context) plugin from [DeepSeek Harness](https://www.npmjs.com/package/@deepseek-ai/dsh):

```sh
dsh plugin --profile web add dsh-context
```

Or update the `dsh-context` plugin:

```sh
dsh plugin --profile web update dsh-context@latest
```

Then start the web UI with `dsh web`. No build step, no restart.

## Use it

Five surfaces, one story — what your agent is carrying, how it got there, and what it did with it:

| Where                     | What you get                                                                                                                                                          |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Context Insights page** | Every session at a glance: usage, cost, cache hit, daily activity, and per-session context profiles — filtered by range, day, group, or search, one click to jump in. |
| **Context tab**           | The full dashboard: stats, composition, per-request context timeline, events, file activity, and command executions — in every session.                               |
| **Fleet tab**             | Context added and token usage, the agent network, cross-agent collaboration, tasks, and events.                                                                       |
| **`/context` command**    | A centered modal with the same composition and context browser, without leaving the chat.                                                                             |
| **Preferences card**      | Per-user defaults: the panel entry, Insights range, timeline and sort defaults, and the system prompt prefix/suffix joined around every session.                      |

## 🗂️ The Context Insights page

Click **Context Insights / 上下文洞察** in the sidebar's panel list — the same row level as **Plugins** and **Automation tasks** — and the page opens as a full center-column panel:

![The Context Insights page](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/context-dashboard.png)

| Section                 | The question it answers                                                                                                                                                                                                                                                                       |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **KPI band**            | How much am I using — sessions active in the picked range (today / 7d / 30d), with billed tokens, estimated cost, cache-hit rate and turns folded by the day each step started; tool runs and active time cover those sessions and their subagents' whole lifetime, matching the timing card. |
| **7-day usage chart**   | When did I spend what — each of the last 7 days' billed tokens and estimated cost as a bar pair, aggregated by each request's start day in its session (not the session's last-active day).                                                                                                   |
| **Activity heatmap**    | When do I actually work — the last 8 weeks of daily billed tokens; click a day to filter the sessions and scope the three tally cards to that day.                                                                                                                                            |
| **Skill loads**         | Which skills I loaded, how often, and how recently — the range's loads per skill; click one to filter the sessions that loaded it.                                                                                                                                                            |
| **Tool calls**          | Which tools ran, how often, and how recently — the range's runs per tool from the daily ledger; click one to filter the sessions that ran it.                                                                                                                                                 |
| **Command executions**  | Which programs ran, how often, and how recently — the range's command runs per program, counted on dispatch; click one to filter the sessions that ran it.                                                                                                                                    |
| **Settings entry**      | The chip in the page head — the same guarded jump to this plugin's preferences as the Context tab's Plugin Info card.                                                                                                                                                                         |
| **Context Composition** | Where the picked range's billed tokens went, split by the Token card's billed categories (Tool Calls, Reasoning, Answers, …).                                                                                                                                                                 |
| **Session cards**       | Each session's profile under the four cards: composition ring, billed tokens, turns, cost, and its workspace-group / project breadcrumb — sorted by recency, tokens, or context size, searchable, grouped by workspace. A card click opens the session.                                       |

## 📊 The Context tab

Open any session and click the **Context / 上下文** tab:

![Context panel overview](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/context-overview.png)

| Card                   | The question it answers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Context Stats**      | Turns, steps, human inputs, live tool calls — plus a cost estimated from the models.dev list prices (hover the `?` for per-1M rates; only DeepSeek splits peak/off-peak: its listed rates are the off-peak tier, and peak windows bill at 2×).                                                                                                                                                                                                                                                                                                                     |
| **Token Stats**        | Where the billed tokens went — the same total as the chat stats line under the composer, split into System Prompt, Tool Schemas, User Messages, Injected Context, Skill Injections, Tool Calls, Reasoning, and Answers. Tool Calls folds the tool-call names and arguments (replayed in the prompt plus generated in the output) together with the results those tools returned; Answers splits the model's reply prose out of the same assistant content and output; Reasoning splits its thinking the same way; the session's cache-hit rate sits in the corner. |
| **Timing Stats**       | How active time split across model calls, tool runs, and overhead.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **Current Context**    | What's in the window _right now_.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **Context Timeline**   | Every request's size — and its story.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **Context Browser**    | What any request was _actually_ assembled from.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Context Events**     | When and why the window changed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| **File Activity**      | What the agent _did_ to your files.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Command Executions** | What the agent ran, how each run ended, and which programs it leaned on.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

The cost estimate follows one documented rule set: [How model pricing is mapped](docs/model-pricing-mapping.md).

The headline occupancy and composition read the **same official token-meter projections as the chat composer's context ring** (`contextPressure` / `contextBreakdown`), so the figures always match what the ring tells you — the card's percentage is that same occupancy, printed with one decimal.

The **Context Stats** card's Agent Network cell (the billed tokens and estimated cost of the whole family) jumps to the **Fleet** tab. Its Input / Output pills are jump links too: **Human Inputs** opens the **Context Browser** on your messages, and **Read / Written / Searched / Images** land on the **File Activity** card with that kind picked.

### Context Stats

#### Token Stats and Timing Stats

![Token_Stats_and_Timing_Stats](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/token-stats-and-timing-stats.png)

#### Context Stats

![Context_Stats](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/context-stats.png)

### 🧱 Current Context — what's in the context window now

![Current Context card](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/current-context.png)

A six-color stacked bar against the model's full window (the two hatched masks at the end = auto-compaction's reserve: its headroom, then the request's reserved output window): system prompt, tool schemas, user messages, injected context, assistant replies, tool results — each with its ≈token figure and share. When a conversation starts degrading, this is where you see _which part_ is responsible.

### 📈 Context Timeline — how the context grew and evolved by turn or steps

![Context Timeline with the step brief](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/context-timeline.png)

One stacked bar per model request — finer than per-message — so you watch the window grow turn by turn:

- **✨ Step brief** — three plain-language rows under the chart: **User** recalls the message that opened the turn, **In** lists what newly entered (usually the previous tool results), **Response** shows the reply and/or tools called. Click a row to open that exact message in the Context browser.
- **Event flags** — compaction, pruning, skill injection, subagent creation, agent interaction and model switches, goal and team-task create/complete, todo add/done, user questions, computer use, plus the longest step and the biggest context jump, each get their own icon flag on the step they belong to; a dashed pole reaches the baseline, hover for the reading, click to open the step. Overview folds nearby events into one aggregate flag that jumps straight back to its step.
- **Read it your way** — **Step / Turn** granularity, **Total** (cumulative makeup) or **Delta** (each request's signed change), and sideways scrolling through the whole session. In Delta mode, growth piles up above the baseline and a compaction dives below it:

![Context Timeline in Delta mode](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/history-delta.png)

- **Overview** — one toggle squashes the whole session (steps or turns) into the pane's width as a continuous stacked ribbon: every compaction drop and composition shift at a glance, nothing extra to load. Wheel to zoom horizontally around the pointer, Shift+wheel or a horizontal gesture to pan, and the ×N chip to fit it back. Flags mark the quartiles and the full span; hover to scrub, hover a band to light that category across the whole ribbon; click pins the step and opens that band's category in the browser (exclusive with DNA mode and Adaptive).
- **Hover & pin** — scrub for an instant tooltip; click to pin the full breakdown, with provider-reported **Actual Prompt / Output / Cache** next to the estimates.
- **Live linkage** — hovering a bar previews that step's assembled context in the Context browser beside the chart; leaving the chart returns to your own pick.

### 🧭 Context Browser — open the box of any request

Pick **Live** or any retained step, and browse what that request was assembled from: seven collapsible categories expand into one row per element with its token price, and every element expands again into its **actual content** — the system prompt, each tool's JSON schema, message text, reasoning, tool arguments, and tool outputs. Skill content (the available-skills catalog, `/skill` invocations, and `skill`-tool loads) has its own **Skill Injections** category, so a stealthy skill's context footprint can't hide inside the injected-context and tool-result buckets.

- **Chunked system prompt view** — expand the System Prompt category to read the full prompt in force as a document: every block carries an ordinal badge at its top-right, bodies render as Markdown, and updated blocks show a per-line blame rail on the left (old − and new + lines adjacent, unchanged lines in place). Raw and Markdown share the same rails, and copy matches exactly what you see:

![Chunked system prompt with per-block ordinals and inline line blame](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/context-browser-system-prompt.png)

- **Who provides each tool** — every tool-schema row carries a best-effort source chip: `tool-*` first-party packages, `dsh-*` capability packages, `mcp:<server>` proxies, or the exact plugin watched live from `tools.register()`. Sort by **size / name**, and filter every category by its own searchable fields:

![Tool schemas with source chips, filter, and sort](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/context-browser-tools.png)

- **Filter assistant replies by kind** — the assistant category's search box carries **Thinking / Tools / Answer** chips, each counting the replies of that kind in the current search results (one reply can carry several); click one to keep only the matching replies, click again to clear:

![Assistant replies with kind filter chips](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/context-browser-assistant-kinds.png)

- **Tool results open into the full call** — the tool name and arguments with its **OK/error** status, the result body with line count and a **Raw / Markdown** toggle:

![A tool result expanded with Raw/Markdown toggle](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/context-browser-tool-result.png)

- **Attachments render as ordered cards** — a message's `image` and `file` blocks sit together in the order the message carries them, one card each: images with a thumbnail plus their dimensions, stored size, and the official DeepSeek image-token estimate; other files with their type glyph, extension, and stored size. One click opens the attachment in dsh's own preview column (markdown, code, PDF, office, and image viewers), under the file's real name:

![Image attachment cards with their dimensions, stored size, and token estimate](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/context-browser-images.png)

- **Diff against the previous turn** — signed delta badges per category (`+N` items, `±Nk` tokens) tell you what a turn added or reclaimed at one glance. Steps older than a compaction are reconstructed from the removed-message archive — and the card says so when a step's makeup is only approximate.

- **DNA mode lays the whole context out flat** — the bar draws one band per item in the model's reading order, and below it the same items become one flat list with the newest message on top (the model reads oldest-first, so the list runs that order bottom-up): every row carries its prompt position (`#12`), category, introducing step, and token price, and expands into the same full content; the tool schemas and the system prompt close the list as two group rows. The card ends flush with the composition + timeline cards beside it — a fully flattened session scrolls inside instead of flooding the page.

### ⚡ Context Events — when and why the window changed

![Context Events with a compaction](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/context-events.png)

Every injection, compaction, prune, model switch, and plan-mode toggle — labeled with its producer (instruction file, plugin id, skill name), its net token delta (compactions show what they reclaimed), turn/step, and time. The **All / Inject / Compact / Prune / Model Switching** chips narrow the log to one kind at a time, each carrying its whole-session event tally.

### 📁 File Activity — what the agent did to your files

![File Activity](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/file-activity.png)

One row per touched file — read, written, or searched — aggregated up to whichever step you pick on the timeline chart:

- **Per-purpose counts** with header chips doubling as filters (**Read / Written / Searched / Images**) and a path search box.
- **Line deltas** — every `edit`/`write` contributes its estimated `+added / −removed` footprint, per file and summed.
- **Every mode counts** — native tools, the Minimal preset's `str_replace_editor`, and the nested calls inside PTC `run_code` programs are all folded into per-tool rows.
- **Searches land on real files** — matched files get their own ops rows with hit counts.
- **Click a row** to expand its full operation log — every op jumps straight to the exact tool result in the Context browser.
- **Click a file name** to open its preview in the right Sidebar, exactly as the built-in Files sidebar does — the same viewer, the same tab-per-file behavior. On a harness without that column the name opens on your system as before.

### 🖥️ Command Executions — what the agent ran

![Command Executions](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/command-executions.png)

Every shell and code run with its status, wall time, and step stamp, plus a session summary, attention shortcuts, and a program ranking. The attention facts and the ranking stay session-wide while the search and status chips narrow the list. Every rail click writes its lens into the search box — a program click fills in and highlights the program, and clicking it again clears both — so the box always shows what is filtering the list.

## 🚢 The Fleet tab

Open any session and click the **Fleet** tab (right of **Context**) — the agent family on a page of its own: a summary band, the **Fleet Timeline** card, the **Agent Network** and **Cross-Agent Collaboration** cards, then **Teamwork Tasks** and **Event Inspection**.

![The Fleet page for a six-agent team: fleet summary, Fleet Timeline, Agent Network, Cross-Agent Collaboration, Teamwork Tasks, and Event Inspection](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/fleet-overview.png)

The summary band counts agents, running agents, work items, and messages. Picking an agent in the graph or a lane narrows the collaboration view to that agent, so the page answers for one member at a time.

### 📈 Fleet Timeline — growth and spend in one place

![Fleet Timeline: the left chart shows current-agent and stacked other-agent context additions, and the right ledger shows total token usage by agent](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/fleet-context-increment.png)

The top card pairs how the family's context grew with how many tokens each agent used:

- **Added context, not billed usage** — the left chart plots how much each request's prompt context grew since the previous request (the first request counts in full; compaction drops are ignored). The current agent sits on the upper track and other agents stack below; the labels total each side's additions and steps, plus the peak of a single time bucket.
- **Shared active time** — the x-axis follows the union of every agent's active step intervals, counting concurrent time once and removing stretches when the whole family is idle; long spans merge minutes into larger buckets.
- **Usage ledger by default** — the right ledger lists each agent's total token usage on the same basis as the Agent Network cards (context re-counted on every request, output and cache included). Hovering a time bucket switches the ledger to that bucket's added context; click to pin it, click again to return.
- **Linked events and selection** — delegation and report flags on the timeline open their matching event; wave chips focus the agents of a delegation wave. Clicking a ledger row or a stacked band selects that agent across the Fleet page. A failed refresh keeps the last data and offers Retry; with only the current agent, the other-agent tracks fold away.

### 🕸 Agent Network — the family portrait

The current agent, its parents, and every subagent — one card per agent: its title, live context size and window occupancy, a composition bar, and how long it has run for and how many steps it has taken. Edges fan out from each parent in the lineage's color — hover a card to light its whole chain and read the full breakdown in the detail strip; click a node to highlight it. Running agents breathe with a green pulse on their incoming edge and turn over the harness's own rolling spinner beside their title, which settles into the same green dot the header's subagent list uses once the work is done; narrow panes fold the family into tidy rows — never a horizontal scrollbar.

### 🛰 Cross-Agent Collaboration — the family on one timeline

Each agent gets a lane on one timeline: inter-agent messages, team-task markers, and delegation records, with quiet lanes folded behind a toggle. Team-task numbers identify a task across lanes — repeated numbers are the same task — and hovering links the records that belong together. **Earliest / Latest** flips the order, the search box narrows the lanes, and clicking a task filters the timeline and reveals it.

### ✅ Teamwork Tasks — who is doing what

The **Teamwork Tasks** board puts team tasks and subagent delegations in one place — owner groups, status filters (All / In progress / Pending / Done), and blocked-by links that light the whole prerequisite chain when you focus a task. Each card carries its owner, brief, write scopes, and final reply; click a task to open its full description in place, raw or rendered.

### 📡 Event Inspection — who said what to whom

The **Event Inspection** card reads the family's session logs automatically — no scan step. Messages, reports, and delegation records filter into one stream: select a timeline node or a stream record to see the full record — the session log it came from and its sequence, a notice when the runtime wrote the settlement rather than the child, the complete closing report (with its structured result or diagnostic), and participant cards that open that agent's chat in the sidebar or the whole view. Filter by kind or text, and the shared agent pick narrows the whole hub.

The right Sidebar's **Context** panel keeps the same family card inline, so the family stays one click away while you read the chat. Don't want the tab at all? Turn **Fleet tab** off in the preferences card — the card then lives on in that panel, and the Context tab's family cell opens it there whenever a Sidebar is served.

## ⌨️ `/context` command

Type `/context` (or pick it from the `/` menu) and press Enter:

![Slash menu with the context command](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/context-command-entry.png)

A centered dialog opens with the **Current Composition** card and the **Context browser** — the same composition bar, per-step picker, and `vs previous turn` diff badges as the tab:

![The /context modal](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/context-command.png)

## ⚙️ Settings

The **Context** preferences card holds this plugin's per-user settings — the **Context panel entry** (the **Context** conversation tab, the right Sidebar panel, both, or Hide for neither — the reply-row jump goes with it), the **Fleet** tab's own Show/Hide switch (the panel entry never gates it), the Session panel's own **Context card** Show/Hide switch (off, the panel carries no context card at all; the reply-row jump, the tab and `/context` are unchanged), the **Context Insights** default range (Today / Last 7 days / Last 30 days, Last 30 days unless changed; picking a preset on the page writes it back), timeline granularity (Step/Turn), timeline mode (Total/Delta), the timeline metric default (Duration / Output Speed / Cache hit rate / blank, Duration unless changed), the timeline auto-overview step threshold, the Context Browser diff baseline, tool and File Activity sort, and the Context Insights Show/Hide switch. It lives on the **Plugins** page: the sidebar **Plugins** entry → the **dsh-context** bundle's page → its **Configuration** section (the card is served by the entry's live Config form). The **Balance source** setting picks whether the pill shows the **DeepSeek account balance** or the **DeepSeek API balance** (the account by default); a source that cannot be read is not shown. The **Fleet · Default Agent Network Filter** setting picks whether the Fleet tab’s Agent Network filter starts on **All** or **Running** (All by default).

The **System Prompt · Prefix / Suffix** rows hold free text joined at the very start / end of every session's system prompt, for all agents (subagents included) — a per-deployment persona or behavioral rule that rides the harness's own prompt assembly. Edits apply from the next turn; leave a row empty to disable it.

The Context Insights preset buttons write the pick back as the stored default; every other in-chart and in-card toggle stays per-view and never overwrites the stored preference.

![The Context settings card](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/settings.png)

## Good to know

- **Cache footprint** — the plugin checkpoints only a compact per-session summary (composition, counts, cost/timing, model info) into dsh's projection cache; the heavy per-event details (surface text, request breakdowns, file ops, command programs, spans) are refolded from the durable log when a panel needs them, so the cache stays small even on long sessions. Detail views page the complete request, turn, event, surface-node, archive, file-op, command and span history from the durable log, loading each collection on demand when its card opens.
- **Estimates vs actuals** — category figures use dsh's own fixed-density heuristic (the same one as its built-in token meter); the pinned timeline details show provider-reported actuals next to them, and the Token card pairs its ≈-estimated composition shares with the provider-exact billed total.
- **Compatibility** — works on `@deepseek-ai/dsh` from **0.2.0-rc.2** (the `0.2.0` and `0.2.1` lines verified on their rc.2 releases, the `0.2.2` line on its rc.1 release, the `0.3.0` line on `0.3.0-rc.5`, and the `0.4.0` line on `0.4.0-rc.1`), the V4 session-log generation, from one shape-driven code path. The per-release matrix and how it is verified: [docs/compatibility.md](docs/compatibility.md).
- **I18n** — UI in 简体中文, English, 日本語, Español, Français, Deutsch, Русский, and Português (switching languages needs dsh 0.2.2+; earlier supported lines offer Chinese and English only).

## Like it?

If `dsh-context` helped you understand what your agent is carrying around, a ⭐ on [GitHub](https://github.com/bowenliang123/dsh-context) is much appreciated — and issues/PRs are welcome!

## License

[Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0)
