# angular-agentic-kit

Angular tooling for [Claude Code](https://code.claude.com). angular-agentic-kit is a Claude Code plugin for working in Angular projects. It is in early development: skills, commands, agents, hooks and MCP servers are added under `plugins/angular-kit/` as they are built.

## Install

In Claude Code, add this marketplace and install the plugin:

```
/plugin marketplace add OWNER/REPO
/plugin install angular-agentic-kit@angular-agentic-kit
```

## What's included

| Component | Location |
| --- | --- |
| Skills | `plugins/angular-kit/skills/` |
| Commands | `plugins/angular-kit/commands/` |
| Agents | `plugins/angular-kit/agents/` |
| Hooks | `plugins/angular-kit/hooks/hooks.json` |
| MCP servers | `plugins/angular-kit/.mcp.json` |
| LSP servers | `plugins/angular-kit/.lsp.json` |

## Requirements

- Claude Code
- An Angular project (the plugin uses your project's own Angular CLI)

## Repository layout

```
.claude-plugin/marketplace.json   marketplace listing
plugins/angular-kit/              the plugin (only this folder is installed)
```

Development files (sources, tests, `package.json`) live outside `plugins/angular-kit/` so they are not shipped with the plugin.

## Local development

Run `npm install` once after cloning. It sets up a Husky post-commit hook that bumps the plugin version when the commit subject starts with `major:`, `minor:` or `patch:`, then amends the commit with the new version and the prefix removed:

```
git commit -m "patch: fix button styles"   # 0.1.0 -> 0.1.1, subject becomes "fix button styles"
git commit -m "minor: add form skill"      # 0.1.1 -> 0.2.0, subject becomes "add form skill"
git commit -m "major: new API"             # 0.2.0 -> 1.0.0, subject becomes "new API"
git commit -m "fix typo"                   # no prefix, no bump
```

The version lives in `plugins/angular-kit/.claude-plugin/plugin.json`.

Load the plugin straight from this folder without installing it:

```
claude --plugin-dir ./plugins/angular-kit
```

Validate before publishing:

```
claude plugin validate .
claude plugin validate ./plugins/angular-kit --profile directory
```

## License

[MIT](LICENSE)
