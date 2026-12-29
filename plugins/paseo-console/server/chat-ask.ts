/**
 * Spot a question to the user at the end of the console's chat reply. The prompt tells the console
 * to put questions on the board with decision.ask; when it asks only in chat, the board would say
 * "顺利" while the console actually waits for the user.
 */

const CUE = /你|您|请|确认|决定|选哪|要不要|是否|可以吗|行吗/;
const MAX = 240;

export function chatQuestion(reply: string): string | null {
  // Ignore code blocks and quoted lines; look at the last two paragraphs only.
  const prose = reply
    .replace(/```[\s\S]*?```/g, "")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith(">"))
    .join("\n")
    .trim();
  const paragraphs = prose.split(/\n\s*\n/).filter((p) => p.trim());
  const tail = paragraphs.slice(-2).join("\n");
  const sentences = tail.match(/[^。！？!?\n]+[。！？!?]?/g) ?? [];
  const questions = sentences.map((s) => s.trim().replace(/^[-*\d.、\s]+/, "")).filter((s) => /[？?]$/.test(s));
  if (!questions.length || !CUE.test(tail)) return null;
  const text = questions.slice(-3).join("");
  return text.length > MAX ? `${text.slice(0, MAX - 1)}…` : text;
}
