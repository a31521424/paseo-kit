import type { Board, Decision, UserInput } from "./model";

/**
 * Whose move it is, derived once and shared by the header, the composer pill, "needs you" and the
 * draft tray so their numbers always agree.
 */
export interface Attention {
  /** Open asks with nothing drafted or sent yet: the user has to choose. */
  asks: Decision[];
  /** Open reviews with no correction drafted or sent: the console already acted, the user may check. */
  reviews: Decision[];
  /** Decisions the user answered or corrected in a draft that is not sent yet. */
  drafted: { decision: Decision; input: UserInput }[];
  /** Decisions whose answer or correction was sent; waiting for the console to close them. */
  waiting: { decision: Decision; input: UserInput }[];
  /** Every unsent draft (answers, corrections, notes, explain requests, priority changes). */
  drafts: UserInput[];
  /** The console asked something in chat that is not on the board (only when no ask is open). */
  chat: { at: string; text: string } | null;
}

export function deriveAttention(board: Board): Attention {
  const open = board.decisions.filter((d) => d.status === "open");
  const latest = (decision: Decision) =>
    board.inputs.filter((i) => i.decisionId === decision.id && i.kind !== "note" && i.kind !== "explain").at(-1);
  const result: Attention = { asks: [], reviews: [], drafted: [], waiting: [], drafts: board.inputs.filter((i) => i.status === "draft"), chat: null };
  for (const decision of open) {
    const input = latest(decision);
    if (input?.status === "draft") result.drafted.push({ decision, input });
    else if (input) result.waiting.push({ decision, input });
    else if (decision.mode === "ask") result.asks.push(decision);
    else result.reviews.push(decision);
  }
  // Blocking first, then kickoff, then oldest.
  result.asks.sort(
    (a, b) =>
      Number(b.blocking) - Number(a.blocking) ||
      Number(b.phase === "kickoff") - Number(a.phase === "kickoff") ||
      a.createdAt.localeCompare(b.createdAt),
  );
  if (!result.asks.length && board.batch?.status !== "finished") result.chat = board.chatAsk ?? null;
  return result;
}
