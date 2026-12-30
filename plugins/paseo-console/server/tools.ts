import { type AgentToolDefinition, defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import { listChildren } from "./facts";
import { renderBoard } from "./render";
import { OP_NAMES, type Store } from "./store";

// Changing a tool's name, description or input shape reopens live console sessions once
// (prompt-cache miss). Add features as new `op` or `view` values.

const OPS_HELP = `ops 每项 {op, id?, data?}：
- batch.start data{title, scope, goal, criteria?[验收标准文本], milestones?[{title, target?}], mission?(长期目标，跨批次保留), go?(true=跳过开局对齐), mode?(batch|stream，stream=流水模式，不需要 goal/criteria)}
- batch.go data{assumeOpen?, note?} （开局对齐结束，开始调度）
- batch.update data{title?, scope?, goal?, mission?, mode?(batch|stream)}
- batch.roll data{outcome?} （仅流水模式：提前结束当前周期，未结束的任务带入新周期）
- batch.finish data{outcome, acknowledgeWarnings?}
- criterion.upsert id?(省略=新建 C#) data{text?, met?(true/false), evidence?}
- milestone.upsert id?(省略=新建 M#) data{title?, target?, taskIds?[], status?(pending|reached|missed|dropped), note?}
- event.log data{text, kind?(note|risk|incident|release|decision|milestone), taskId?} （记录状态变更之外的重要过程）
- task.upsert id?(省略=新建) data{title, priority(P0|P1|P2), order?, kind?(evaluate|investigate|implement|release), stage?(investigate|plan|review|implement|verify|release), status?(queued|working|waiting_user|waiting_external|blocked|done), next?, blocker?, summary?(进展摘要，Markdown), refs?[]}（传 "" 清空字段）
- task.evidence id data{text, link?}
- task.move_out id data{to(console|later|drop), reason}
- task.reviewed id （看过子 agent 回报但暂不推进）
- decision.open data{taskId?, question, options[{key,label,consequence?}], recommend, blocking?} （要用户先答再做）
- review.add data{taskId?, question, chosen, reason, impact?, options?} （已自行决定、继续推进，待用户复核）
- decision.close id data{answer, note?}
- input.ack id ；input.reply id data{text}
- artifact.add id(任务) data{name, path}`;

export function consoleTools(store: Store): AgentToolDefinition[] {
  return [
    defineAgentTool({
      name: "console_read",
      title: "控制台看板：读取",
      description:
        "读取本控制台的批次看板：目标与验收标准、里程碑、近期关键事件、任务、未决问题、待处理的用户输入、子 agent 实况，以及看板与实际不一致之处。会话开始、上下文压缩后、收到看板消息时先调用。view: board(默认)/inputs/facts；taskIds 只看指定任务的完整详情。",
      input: z.object({
        view: z.string().optional().describe("board | inputs | facts"),
        taskIds: z.array(z.string()).optional(),
      }),
      async execute({ view, taskIds }, { agent, paseo }) {
        const board = await store.ensure(agent.id, agent.cwd);
        const children = await listChildren(paseo, agent.id).catch(() => []);
        const mode = view === "inputs" || view === "facts" ? view : "board";
        return { text: renderBoard(board, children, mode, taskIds) };
      },
    }),
    defineAgentTool({
      name: "console_mutate",
      title: "控制台看板：写入",
      description: `原子地写入看板，ops 要么全部生效要么都不生效。${OPS_HELP}`,
      input: z.object({
        ops: z
          .array(
            z.object({
              op: z.string().describe(OP_NAMES.join(" | ")),
              id: z.string().optional(),
              data: z.record(z.string(), z.unknown()).optional(),
            }),
          )
          .min(1),
        baseRevision: z.number().optional(),
      }),
      async execute({ ops, baseRevision }, { agent, paseo }) {
        await store.ensure(agent.id, agent.cwd);
        const children = await listChildren(paseo, agent.id).catch(() => []);
        const result = await store.mutate(agent.id, agent.id, ops, { baseRevision, children });
        if (!result.ok) {
          return { isError: true, text: `未写入任何内容。\n${result.errors.join("\n")}\n\n${OPS_HELP}` };
        }
        const created = result.created.length ? `，新建 ${result.created.join(", ")}` : "";
        const warnings = result.warnings.length ? `\n注意：\n${result.warnings.join("\n")}` : "";
        const board = result.board!;
        return { text: `已写入 ${ops.length} 项${created}。revision ${board.revision}。${warnings}` };
      },
    }),
  ];
}

export function workerTool(store: Store, consoleId: string, labelTaskId: string | null): AgentToolDefinition {
  return defineAgentTool({
    name: "console_report",
    title: "向控制台看板上报",
    description: `把进度或产物写到控制台看板上你负责的任务卡。${labelTaskId ? `你的任务是 ${labelTaskId}。` : "你的任务 ID 在任务书里。"}note：一句进度；artifact：方案、调查报告、脚本等产物（写到仓库外的批次目录，返回绝对路径）。`,
    input: z.object({
      taskId: z.string().optional().describe(labelTaskId ? `默认 ${labelTaskId}` : "任务 ID，例如 T03"),
      note: z.string().optional(),
      artifact: z.object({ name: z.string().describe("文件名，例如 plan.md"), content: z.string() }).optional(),
    }),
    async execute({ taskId, note, artifact }, { agent }) {
      const target = taskId ?? labelTaskId;
      if (!target) return { isError: true, text: "需要 taskId（任务书里的 T 编号）" };
      if (!note && !artifact) return { isError: true, text: "note 和 artifact 至少给一个" };
      const lines: string[] = [];
      if (artifact) {
        const path = await store.addArtifact(consoleId, target, agent.id, artifact.name, artifact.content);
        lines.push(`产物已保存：${path}`);
      }
      if (note) {
        await store.addReport(consoleId, target, agent.id, note);
        lines.push(`进度已记到 ${target}`);
      }
      return { text: lines.join("\n") };
    },
  });
}
