import { ProtocolError, ProtocolErrorCode, type McpServer } from "@modelcontextprotocol/server";
import { skillEntry, SkillsExtension, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import { logProblem } from "./observe";
import { getPlaybook, isEmpty, type Playbook } from "./playbook";
import playbookTemplate from "./skills/company-playbook/SKILL.md?raw";
import reviewSkill from "./skills/monthly-sales-review/SKILL.md?raw";
import reviewTemplate from "./skills/monthly-sales-review/references/summary-template.md?raw";
import type { TenantContext } from "./tenant";

// Skills: playbooks the model loads when a task needs them. The SDK's SkillsExtension answers
// skills/list, skills/get and resources/read, checks every entry and declares the extension.
// What it can't know is decided here: which skills this caller may see, and how long and for
// whom an answer may be cached.

type Files = Record<string, string>;

// Git on Windows may turn line endings into CRLF. Always serve LF, so the same skill has the same
// fingerprint wherever it was deployed from.
const lf = (text: string) => text.replaceAll("\r\n", "\n");

// The same for every company, and it holds no company's data.
const REVIEW: Files = { "SKILL.md": lf(reviewSkill), "references/summary-template.md": lf(reviewTemplate) };

// The template's instructions are ours. The admin's text goes only into the JSON block at its
// marked place: inside JSON it is a quoted value on one line, so it can't end the block or add a
// heading. The function form of replace keeps "$&" and the like in the text from being expanded.
export function renderPlaybook(playbook: Playbook): string {
  return lf(playbookTemplate).replace("{{PLAYBOOK_JSON}}", () => JSON.stringify(playbook, null, 2));
}

async function playbookFiles(ctx: TenantContext): Promise<Files | undefined> {
  const playbook = await getPlaybook(ctx).catch((error: unknown) => {
    // The SDK would pass the error's message on to the app, and a Postgres message can quote a row.
    logProblem("Reading the playbook failed", error);
    throw new ProtocolError(ProtocolErrorCode.InternalError, "The company playbook could not be read just now. Try again in a few seconds.");
  });
  return isEmpty(playbook) ? undefined : { "SKILL.md": renderPlaybook(playbook) };
}

// The company comes from ctx, which was worked out from the verified token. No address contains
// a company: every company's playbook has the same one, and each caller gets their own.
function skillsFor(ctx: TenantContext): SkillSource {
  const skills: Record<string, () => Promise<Files | undefined>> = {
    "company-playbook": () => playbookFiles(ctx),
    "monthly-sales-review": async () => REVIEW,
  };
  // skill://monthly-sales-review/references/x.md is the file references/x.md of that skill.
  const find = async (uri: string) => {
    const [, name = "", path = ""] = /^skill:\/\/([a-z0-9-]+)\/(.+)$/.exec(uri) ?? [];
    const files = Object.hasOwn(skills, name) ? await skills[name]!() : undefined;
    return files && Object.hasOwn(files, path) ? { name, path, files } : undefined;
  };
  return {
    // skillEntry works out each file's size and SHA-256 fingerprint from the text we would serve
    // now. The extension has no version field: a new fingerprint is what tells an app that a skill
    // changed and needs approving again.
    async list() {
      const entries = await Promise.all(
        Object.entries(skills).map(async ([name, load]) => {
          // With the database down, the shared skill is still worth listing. The cause is logged.
          const files = await load().catch(() => undefined);
          return files ? [await skillEntry(name, files)] : [];
        }),
      );
      return { skills: entries.flat() };
    },
    async get(uri) {
      const found = await find(uri);
      return found?.path === "SKILL.md" ? skillEntry(found.name, found.files) : undefined;
    },
    async read(uri) {
      const found = await find(uri);
      return found && { text: found.files[found.path]!, mimeType: "text/markdown" };
    },
  };
}

export function registerSkills(server: McpServer, ctx: TenantContext): void {
  new SkillsExtension({
    source: skillsFor(ctx),
    // private: an answer depends on who asks, so no shared cache may hand it to someone else.
    // 0: ask again each time, so a playbook change is seen at once.
    cacheHint: { ttlMs: 0, cacheScope: "private" },
    // A broken skill is an error we notice, not a warning that quietly drops it from the list.
    strict: true,
  }).attach(server);
}
