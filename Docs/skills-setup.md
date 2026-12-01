# Skills setup ? 17 November 2026

Project scope: `.agents/skills/`. Reviewed upstream README, selected SKILL.md, executable inventory and relevant script entry points before copying complete portable skill directories from pinned temporary checkouts. Licenses were preserved. No installer, hook, skill script, deployment integration or global tool was executed/enabled. Existing AGENTS.md, Kilo and OpenCode installations were preserved. These are upstream copies, not changes to application dependencies.

| Selected skill | Source | Commit | Reason / use |
|---|---|---|---|
| [ponytail](../.agents/skills/ponytail/SKILL.md) | https://github.com/DietrichGebert/ponytail | `96608e078b2d5ea607c5c3b8b5a54d1c1fba6846` | Minimal complete changes; same rule already in AGENTS.md. |
| [security-audit](../.agents/skills/security-audit/SKILL.md) | https://github.com/cloudflare/security-audit-skill | `c1c8a8c1471069fb0e188eeaff69b8e8db6564a8` | Source-review guidance only; no full audit or executable validation. |
| [unslop](../.agents/skills/unslop/SKILL.md) | https://github.com/heydamir/unslop | `620163eedb3529d9cd23a3994ed8d287d06f760d` | Available for later focused UI work; not applied to this backend fix. |
| [supabase-postgres-best-practices](../.agents/skills/supabase-postgres-best-practices/SKILL.md) | https://github.com/supabase/agent-skills | `c9be0e931b7930f7d02126d04774d904c381e7d7` | PostgreSQL constraints, transactions and RLS guidance; no Supabase migration. |
| [react-best-practices](../.agents/skills/react-best-practices/SKILL.md) | https://github.com/vercel-labs/agent-skills | `1a2c79d4e6c4a2283dc2c614b6538cbe1ed5ca62` | React frontend performance guidance; no deployment integration. |
| [web-design-guidelines](../.agents/skills/web-design-guidelines/SKILL.md) | https://github.com/vercel-labs/agent-skills | `1a2c79d4e6c4a2283dc2c614b6538cbe1ed5ca62` | Accessibility guidance for subsequent UI changes. |

## Compatibility and reuse

- Codex `0.169.0-alpha.11.1`; Node `25.2.0`; npm `11.6.2`; Java `21.0.12.1`. CLI help was inspected; no deprecated plugin commands were executed. Portable copying avoids installer runtime/dependency changes. Unslop upstream README explicitly supports project `.agents/skills/` copies.
- Existing `.kilo/skill/ponytail` and `.opencode/skills/unslop` are for other agents. Codex copies do not add an always-on workflow; existing root AGENTS.md already supplies Ponytail's rules. Only the core Ponytail skill was copied, no audit/review workflow layering. Upstream Ponytail plugin version is `5.3.3`; its SessionStart/SubagentStart/UserPromptSubmit hooks require host trust. They were inspected as declarations and NOT installed or enabled. No trust step is needed for these portable files.
- Playwright is already installed as `@playwright/test` (manifest `^1.65.0`) with `Frontend/playwright.config.js`, existing browser specs and `.kilo/skill/playwright-cli`. Reuse it; no second CLI/global browser integration was installed. Browser availability is checked using the existing runner.
- No .NET, Angular, cloud deployment, Impeccable, Superpowers or Token Optimizer installation: stack mismatch or no need for this milestone.
- Security-audit is installed for source guidance. No full multiagent audit was requested. This environment lacks its enforced no-network, allowlisted-environment, scratch-only, resource-limited audit sandbox. No security-audit execution or independently verified security findings are claimed. Routine app build/tests are development checks requested by the user, not audit validation.
- Unslop scripts include local browser snapshots and optional video serving/rendering; they remain unexecuted. CC-BY-4.0 license and attribution are preserved in its copied LICENSE and references; any later derived presentation must retain required credit.
- Downloaded skills are readable on disk; discovery/automatic activation by the client is not claimed for this active turn. They will be available for discovery on the next turn. No restart is required to continue the current implementation. Ponytail instructions were read and used; other UI skills were installed for matching future work, not used to redesign the app.

## Subsequent continuation

The project skills are now discoverable in the client skill catalog. Ponytail, supabase-postgres-best-practices (including RLS/least-privilege guidance), and vercel-react-best-practices were read and used for the isolated workflow/authorization milestone. No additional skills or executable hooks were installed. No full security-audit mode was invoked.

## CSRF and auto-map milestone

Reused Ponytail and React guidance; checked the installed Spring Security 7.1.1 library and current official Spring CSRF documentation. No skills, hooks or dependencies were added. The existing PostgreSQL integration harness/fixtures were reused without schema changes for this milestone.
