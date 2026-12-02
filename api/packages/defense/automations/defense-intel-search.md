# Defense: Intel search

## Why
Base44's My Dashboard had an Intel Feed: news on followed topics, competitors and tenders. The package's intel_topics object held the list, but nothing searched it. Built 2026-12-01.

## Triggers
No record, schedule or webhook trigger. It runs when called from My dashboard's Intel feed tab or Opportunity discovery's Intel topics tab (Search now, Search all) with runAutomation('defense-intel-search', input). callable.from_views is on for everyone; each run acts as the viewer. No schedule: a package automation can only name objects that exist before the install, so it cannot be given a scope to write intel_topics, and the view saves the findings.

## What it does
1. Reads the input: topic (name, topic_type, query). The search words are query, else name (300 characters).
2. No search words: returns ok false, "The topic needs a name or search words."
3. Step "Search the web": ai() with web search (at most 5 searches) and a JSON schema (summary, items of title, url, source, date, why), claude-sonnet-5-5 at effort low, max 3,000 tokens.
4. No answer: ok false, "Claude gave no findings". An AI error fails the run.
5. Drops items without an http or https address, keeps at most 8, cleans dates that are not YYYY-MM-DD, and returns ok true with findings (summary, items, searched_at).

## Reads and writes
- Reads: nothing in the CRM; the web through Claude's web search tool.
- Writes: nothing. The view saves findings (JSON) and last_searched on the intel topic record with the viewer's own access.
- Scopes: ai
- Connections and outside services: the default AI connection (it must be Anthropic: web search works with Claude only), api.anthropic.com and the sites Claude's search reads.

## Edge cases
- Each search is billed by Anthropic per search on top of tokens; Search all runs one call per topic, one after another.
- Claude may still return a wrong date or a page that has moved; items link to their source so people can check.
- With an OpenAI or Gemini default connection the call fails ("web_search works with Claude ... only").
- No retries (retries 0).

## Change log
- 2026-12-01: built for the Intel feed and added to the defense package (0.4.0).
