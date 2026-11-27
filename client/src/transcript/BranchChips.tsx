import { useState } from "react";
import type { ChipGroup, ConversationId } from "../../../shared/branches.ts";

const MAX_VISIBLE_CHIPS = 5;

export function BranchChips({
  group,
  activeConversationId,
  limit = MAX_VISIBLE_CHIPS,
  onSelect,
}: {
  group: ChipGroup;
  activeConversationId: ConversationId;
  limit?: number;
  onSelect: (conversationId: ConversationId) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? group.variants : group.variants.slice(0, limit);
  const hidden = group.variants.length - shown.length;
  return (
    <div className="fork-chips" data-fork-chips={group.anchor}>
      {shown.map((variant) => {
        const selected = variant.conversationId === activeConversationId;
        return (
          <button
            key={variant.conversationId}
            type="button"
            className="chip"
            data-fork-chip={variant.conversationId}
            data-selected={selected ? "true" : "false"}
            aria-pressed={selected}
            onClick={() => onSelect(variant.conversationId)}
          >
            {variant.label}
          </button>
        );
      })}
      {hidden > 0 && (
        <button type="button" className="chip" data-fork-more={hidden} onClick={() => setExpanded(true)}>
          +{hidden}
        </button>
      )}
    </div>
  );
}
