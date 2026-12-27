export interface RestaurantResultCard {
  restaurant: { id: string };
}

export interface RestaurantStreamEvent extends Record<string, unknown> {
  type: string;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function validCardGroups<Card extends RestaurantResultCard>(value: unknown): Card[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const groups = value.filter((item): item is Card => {
    const group = object(item);
    return typeof object(group?.restaurant)?.id === 'string';
  });
  return groups.length > 0 ? groups : undefined;
}

function findCardPayload<Card extends RestaurantResultCard>(
  value: unknown,
  depth: number,
): { groups?: Card[]; limits?: unknown } | undefined {
  if (depth > 5) return undefined;
  const direct = validCardGroups<Card>(value);
  if (direct) return { groups: direct };
  const record = object(value);
  if (!record) return undefined;

  const groups = validCardGroups<Card>(record.options ?? record.groups);
  if (groups) return { groups, limits: record.limits };

  for (const key of ['cards', 'results', 'restaurants', 'data', 'payload']) {
    const nested = findCardPayload<Card>(record[key], depth + 1);
    if (nested?.groups) return { ...nested, limits: nested.limits ?? record.limits };
  }
  return undefined;
}

export function extractRestaurantCardPayload<Card extends RestaurantResultCard>(
  event: RestaurantStreamEvent,
): { groups: Card[]; limits?: unknown } | undefined {
  for (const value of [event.cards, event.results, event.data, event.payload]) {
    const payload = findCardPayload<Card>(value, 0);
    if (payload?.groups) return payload as { groups: Card[]; limits?: unknown };
  }
  return undefined;
}

export function restaurantResultsIntroduction(count: number): string {
  return `I found ${count} restaurant${count === 1 ? '' : 's'} matching your preferences. Explore their menus below.`;
}

export function applyRestaurantResults<
  Message extends { text: string; cards?: Card[] },
  Card extends RestaurantResultCard,
>(message: Message, groups: Card[]): Message {
  if (groups.length === 0) return message;
  return {
    ...message,
    text: restaurantResultsIntroduction(groups.length),
    cards: groups,
  };
}

function finalText(event: RestaurantStreamEvent): string | undefined {
  const nested = object(event.message);
  for (const candidate of [
    event.text,
    event.content,
    typeof event.message === 'string' ? event.message : undefined,
    nested?.text,
    nested?.content,
  ]) {
    if (typeof candidate === 'string') return candidate;
  }
  return undefined;
}

export function applyRestaurantStreamEvent<
  Message extends { text: string; cards?: Card[] },
  Card extends RestaurantResultCard,
>(message: Message, event: RestaurantStreamEvent): Message {
  if (event.type === 'results') {
    const payload = extractRestaurantCardPayload<Card>(event);
    if (payload?.groups) return applyRestaurantResults(message, payload.groups);
    return message;
  }

  if (event.type === 'delta' && typeof event.text === 'string') {
    if (message.cards?.length) return message;
    return { ...message, text: `${message.text}${event.text}` };
  }

  if (
    event.type === 'final' ||
    event.type === 'message' ||
    event.type === 'final_message' ||
    event.type === 'assistant_message'
  ) {
    const text = finalText(event);
    if (text === undefined || message.cards?.length) return message;
    return { ...message, text };
  }

  return message;
}
