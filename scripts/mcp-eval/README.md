# MCP user-experience tests

Short requests a non-technical person would type ("make me a dashboard for my deals"), given to a fresh mid-tier chat that can use only the CRM's MCP tools. The point is to find out whether the MCP's instructions, guides and tool descriptions turn a simple request into something that works and looks good.

- `prompts.json`: the 20 prompts, the brief each chat gets, the persona that answers its questions, and the six scoring dimensions.
- `out/round-N/REPORT.md`: scores, findings with their causes, and what the runs left in the CRM.
- `out/round-N/notes.md`: the evidence for each run.

## How a round is run

There is no script: `/mcp` only takes OAuth tokens and the server keeps no log of tool calls, so a round is driven from a Claude Code session that has the CRM connector attached.

1. Note what the CRM has before (views, automations, landing pages, forms, booking pages, connections, the user's menu), for cleanup.
2. For each prompt, start a subagent on Sonnet at medium effort with the brief from `prompts.json` and the prompt, nothing else. Do not tell it that it is being tested. Three or four at a time.
3. When it asks something, answer as the persona through SendMessage. Never agree to publish a landing page or form or to turn an automation on, on a real CRM.
4. Send the follow-up prompts (`follows`) to the chat that ran the earlier one.
5. Inspect every result with a separate agent that only reads: the code, a render at desktop and phone size, the stored test runs. Ask it for scores with evidence and for patterns.
6. Score each run 0 to 3 on the six dimensions, trace every lost point to the text that caused it (file and line) or mark it as model error, and write the report.
7. Clean up what the runs created, after asking.

Changes to the guides reach a deployed CRM only after a release, so re-run a round after deploying, or against a local API.

## Limits

- Subagents carry Claude Code's system prompt, so they stand in for a claude.ai chat, they are not one.
- One run per prompt is one sample. Re-run the weak ones before drawing conclusions.
- Claude Code keeps only about the first 2,000 characters of an MCP server's instructions. `headInstructions` in `api/src/mcp.ts` exists for that reason; keep it under that length.
