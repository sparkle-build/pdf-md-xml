# Agent packages

The extension and the `xrechnung` skill are agent-neutral:
- `extension/` is a standard MCP server, packed as an MCP bundle (`.mcpb`);
- `skills/xrechnung/SKILL.md` is a standard Agent Skill.

Each folder here holds what one agent needs on top of those, and `scripts/pack-plugin.mjs <agent>` builds the
agent's plugin into `plugins/<agent>/`. That folder is generated, but committed to main so that agents can install
from the repository directly.

| Agent | Folder | Built plugin | How users install it |
|---|---|---|---|
| Claude (Claude Code, Cowork; in chat the skills only) | `claude/` (`plugin.json`) | `.claude-plugin/plugin.json`, `skills/` (xrechnung, uebersicht), `xrechnung-validator.mcpb` | `/plugin marketplace add sparkle-build/pdf-md-xml`, then `/plugin install xrechnung@xrechnung-tools` |

The marketplace file is `.claude-plugin/marketplace.json` at the repository root (where Claude Code looks for it).
Its plugin entry points at `./plugins/claude`. After a release, `npm run publish:plugin` rebuilds that folder;
commit and push it to main.

To add another agent (Codex, Cursor, Gemini, …): add `agents/<agent>/` with that agent's manifest, teach
`scripts/pack-plugin.mjs` to lay it out, and list it in the table above.
