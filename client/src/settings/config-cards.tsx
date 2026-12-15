import { useConfig } from "../store.ts";
import { Card, SectionHead } from "../ui.tsx";
import { Err, useRpcError } from "./settings-helpers.tsx";
import { ConfigFieldRow, useConfigDescriptions } from "./AllSettingsDetails.tsx";
import { fieldsUnder } from "./all-settings.ts";

type ConfigCard = { prefix: string; title: string };

/** A Settings page of cards over `settings.json` keys: one card per prefix, rows from `config_describe` so the schema's own descriptions (and their defaults) show, written with the same config_set an agent makes. */
function ConfigCardsSection({ title, intro, cards, id }: { title: string; intro: string; cards: readonly ConfigCard[]; id: string }) {
  const settings = useConfig("settings");
  const { error, run } = useRpcError();
  const fields = useConfigDescriptions().find((desc) => desc.domain === "settings")?.fields ?? [];
  return (
    <>
      <SectionHead title={title}>{intro}</SectionHead>
      <div className="stack" data-config-cards={id} style={{ gap: 16 }}>
        {settings &&
          cards.map(({ prefix, title: cardTitle }) => {
            const rows = fieldsUnder(fields, prefix);
            return rows.length === 0 ? null : (
              <Card key={prefix} title={cardTitle} data-config-card={prefix}>
                {rows.map((field) => (
                  <ConfigFieldRow key={field.key} domain="settings" field={field} root={settings} run={run} />
                ))}
              </Card>
            );
          })}
        <Err text={error} />
      </div>
    </>
  );
}

const SAFETY: readonly ConfigCard[] = [
  { prefix: "team.paused", title: "Pause the team" },
  { prefix: "team.circuitBreaker", title: "Ping-pong limits" },
  { prefix: "team.andon", title: "Andon" },
];

export function SafetySection() {
  return (
    <ConfigCardsSection
      id="safety"
      title="Safety limits"
      intro="Stop a team that runs away: pause it, cap agent-to-agent chatter, and set when the andon (the stuck-seat watcher) trips."
      cards={SAFETY}
    />
  );
}

const DEPLOY: readonly ConfigCard[] = [{ prefix: "followMain", title: "Follow the main branch" }];

export function DeploySection() {
  return (
    <ConfigCardsSection
      id="deploy"
      title="Deploy"
      intro="How the factory picks up merged work: it fetches a branch and pulls it once it has stood still."
      cards={DEPLOY}
    />
  );
}
