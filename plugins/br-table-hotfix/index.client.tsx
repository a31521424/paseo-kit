import type { PluginClientContext, PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Markdown } from "@getpaseo/plugin/client/ui";
import { z } from "zod";
import { fixTableBreaks } from "./client/fix-table-breaks";

const KIND = "table-message";
const schema = z.object({ text: z.string() });

function TableMessage({ item }: PluginTimelineItemProps<z.output<typeof schema>>) {
  return <Markdown>{item.data.text}</Markdown>;
}

export default function contribute(client: PluginClientContext) {
  client.addTimelineTransformer({
    id: "table-breaks",
    query: { itemType: "assistant_message" },
    transform({ item }) {
      const text = fixTableBreaks(item.text);
      if (text === item.text) return undefined;
      return { items: [{ type: "plugin", kind: KIND, version: 1, data: { text } }] };
    },
  });
  client.addTimelineRenderer({ kind: KIND, version: 1, schema, Component: TableMessage });
  return () => {};
}
