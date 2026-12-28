/** Exclude opaque local plan/task links from prompts while retaining readable planning content. */
export function stripGoalPlanMetadata(markdown: string): string {
  return markdown.replace(/[ \t]*<!--[ \t]*goal-plan:v\d+:[^\r\n<>]*-->/gi, '');
}
