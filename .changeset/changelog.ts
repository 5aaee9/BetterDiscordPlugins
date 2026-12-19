// Renders release intents as plain `- <summary>` bullets.
import type { GetDependencyReleaseLine, GetReleaseLine } from "@changesets/types";

function renderReleaseLine({ summary }: { readonly summary: string }): string {
  const [firstLine = "", ...rest] = summary.split("\n").map((line) => line.trimEnd());
  const continuation = rest.map((line) => (line === "" ? line : `  ${line}`));
  return [`- ${firstLine}`, ...continuation].join("\n");
}

export const getReleaseLine: GetReleaseLine = renderReleaseLine;

export const getDependencyReleaseLine: GetDependencyReleaseLine = () => "";
