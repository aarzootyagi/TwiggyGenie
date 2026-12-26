import { describe, expect, it } from 'vitest';
import { isRetryOfLastUserMessage } from './chat-retry.js';

describe('chat retry deduplication', () => {
  it('recognizes an unanswered identical user turn in persisted conversation history', () => {
    expect(
      isRetryOfLastUserMessage(
        [
          { role: 'ASSISTANT', content: 'Searching…' },
          { role: 'USER', content: 'Find vegetarian restaurants in Delhi.' },
        ],
        'Find vegetarian restaurants in Delhi.',
      ),
    ).toBe(true);
  });

  it('does not suppress an intentional repeat after an assistant response', () => {
    expect(
      isRetryOfLastUserMessage(
        [
          { role: 'USER', content: 'Find vegetarian restaurants in Delhi.' },
          { role: 'ASSISTANT', content: 'I found 18 options.' },
        ],
        'Find vegetarian restaurants in Delhi.',
      ),
    ).toBe(false);
  });
});
