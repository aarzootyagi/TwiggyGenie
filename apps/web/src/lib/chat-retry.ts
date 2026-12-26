export interface RetryMessageLike {
  role?: unknown;
  content?: unknown;
  text?: unknown;
}

export function isRetryOfLastUserMessage(
  messages: readonly RetryMessageLike[],
  submittedText: string,
): boolean {
  const last = messages.at(-1);
  if (last === undefined || typeof last.role !== 'string' || last.role.toUpperCase() !== 'USER')
    return false;
  const text = typeof last.content === 'string' ? last.content : last.text;
  return text === submittedText;
}
